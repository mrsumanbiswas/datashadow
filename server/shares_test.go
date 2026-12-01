package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

const (
	goodShare = `{"generalised":{"dob_band":"1990s","pin_prefix":"682","income_band":"75k-100k","totals":[{"m":"2026-10","spent":"50k-100k"},{"m":"2026-11","spent":"50k-100k"}]},"ciphertext":"abcdefghijklmnop","iv":"abcdefghijklmnopabcdefgh"}`
)

func getJSON(t *testing.T, url string) (int, map[string]any, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	var sb strings.Builder
	dec := json.NewDecoder(resp.Body)
	_ = dec.Decode(&m)
	b, _ := json.Marshal(m)
	sb.Write(b)
	return resp.StatusCode, m, sb.String()
}

func TestShareRoundTrip(t *testing.T) {
	srv, _ := newTestServer(t)
	code, out := post(t, srv.URL+"/v1/derived/share", sessionA, goodShare)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	var res struct{ ID string }
	if err := json.Unmarshal([]byte(strings.ReplaceAll(out, `"id"`, `"ID"`)), &res); err != nil || len(res.ID) != 32 || !lettersRe.MatchString(res.ID) {
		t.Fatalf("id = %q (%v)", res.ID, err)
	}
	status, got, _ := getJSON(t, srv.URL+"/v1/public/share/"+res.ID)
	if status != http.StatusOK {
		t.Fatalf("get status %d", status)
	}
	if got["ciphertext"] != "abcdefghijklmnop" || got["iv"] != "abcdefghijklmnopabcdefgh" {
		t.Fatalf("stored share = %v", got)
	}
	g := got["generalised"].(map[string]any)
	if g["dob_band"] != "1990s" || g["pin_prefix"] != "682" {
		t.Fatalf("generalised = %v", g)
	}
}

func TestShareValidation(t *testing.T) {
	srv, _ := newTestServer(t)
	for name, body := range map[string]string{
		"ciphertext with digits": `{"generalised":{},"ciphertext":"abc1","iv":"abcdefghijklmnopabcdefgh"}`,
		"ciphertext without iv":  `{"generalised":{},"ciphertext":"abcdefgh"}`,
		"short iv":               `{"generalised":{},"ciphertext":"abcdefgh","iv":"abcd"}`,
		"oversized ciphertext":   `{"generalised":{},"ciphertext":"` + strings.Repeat("a", maxCipher+2) + `","iv":"abcdefghijklmnopabcdefgh"}`,
		"bad dob band":           `{"generalised":{"dob_band":"nineties"}}`,
		"bad pin prefix":         `{"generalised":{"pin_prefix":"6820301"}}`,
		"bad month":              `{"generalised":{"totals":[{"m":"nov","spent":"1k-2k"}]}}`,
		"too many months":        `{"generalised":{"totals":[` + strings.Repeat(`{"m":"2026-10","spent":"1k-2k"},`, 13) + `{"m":"2026-10","spent":"1k-2k"}]}}`,
	} {
		if code, out := post(t, srv.URL+"/v1/derived/share", sessionA, body); code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400 (%s)", name, code, out)
		}
	}
}

func TestFirewallRefusesAPlaintextIdentifierInAShare(t *testing.T) {
	srv, rec := newTestServer(t)
	// A client that forgot to encrypt: a PAN and a phone number in the details.
	bad := `{"generalised":{"pin_prefix":"682"},"note":"PAN ABCPD1234E call 9876543210"}`
	code, out := post(t, srv.URL+"/v1/derived/share", sessionA, bad)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("status %d, want 422: %s", code, out)
	}
	if strings.Contains(out, "ABCPD1234E") || strings.Contains(out, "9876543210") {
		t.Fatalf("refusal echoed a value: %s", out)
	}
	if e := rec.Entries(sessionA); len(e) != 1 || e[0].Verdict != "REJECTED" {
		t.Fatalf("entry = %+v", e)
	}
}

func TestUnknownAndMalformedShareIDs(t *testing.T) {
	srv, _ := newTestServer(t)
	if status, _, _ := getJSON(t, srv.URL+"/v1/public/share/"+strings.Repeat("a", 32)); status != http.StatusNotFound {
		t.Fatalf("unknown id status %d, want 404", status)
	}
	for _, id := range []string{"short", strings.Repeat("A", 32), strings.Repeat("z", 32), "../../etc/passwd"} {
		if status, _, _ := getJSON(t, srv.URL+"/v1/public/share/"+id); status != http.StatusBadRequest && status != http.StatusNotFound {
			t.Errorf("id %q: status %d", id, status)
		}
	}
}

func TestSharesExpire(t *testing.T) {
	s := newShareStore()
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	id := s.put(derivedShare{})
	if _, ok := s.get(id); !ok {
		t.Fatal("a fresh share should be readable")
	}
	now = now.Add(shareTTL + time.Second)
	if _, ok := s.get(id); ok {
		t.Fatal("an expired share should be gone")
	}
}

func TestOldestShareIsEvictedPastTheCap(t *testing.T) {
	s := newShareStore()
	first := s.put(derivedShare{})
	for i := 0; i < maxShares; i++ {
		s.put(derivedShare{})
	}
	if _, ok := s.get(first); ok {
		t.Fatal("the oldest share should have been evicted")
	}
	if len(s.items) != maxShares {
		t.Fatalf("store holds %d, want %d", len(s.items), maxShares)
	}
}

func TestShareIDsAreUnique(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 500; i++ {
		id := newShareID()
		if seen[id] || len(id) != 32 {
			t.Fatalf("bad or repeated id %q", id)
		}
		seen[id] = true
	}
}

func TestReferenceIsPublicAndHoldsNoIdentifiers(t *testing.T) {
	srv, rec := newTestServer(t)
	resp, err := http.Get(srv.URL + "/v1/public/reference")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var ref struct {
		People int             `json:"people"`
		Tuples [][]interface{} `json:"tuples"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&ref); err != nil {
		t.Fatal(err)
	}
	if ref.People != 2000 || len(ref.Tuples) != 2000 || len(ref.Tuples[0]) != 3 {
		t.Fatalf("reference = %d people, %d tuples", ref.People, len(ref.Tuples))
	}
	if len(rec.bySess) != 0 {
		t.Fatal("a public download must not be recorded")
	}
	if got := firewallKinds(FindIdentifiers(string(referenceJSON))); len(got) != 0 {
		t.Fatalf("the reference sample must not trip the identifier firewall: %v", got)
	}
}

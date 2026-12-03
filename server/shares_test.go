package main

import (
	"encoding/json"
	"fmt"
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
		"too many months":        `{"generalised":{"totals":[` + strings.Repeat(`{"m":"2026-10","spent":"1k-2k"},`, maxMonths) + `{"m":"2026-10","spent":"1k-2k"}]}}`,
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

func fixedClock(s *shareStore) *time.Time {
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	return &now
}

func TestSharesExpireAfterTheLifetimeAskedFor(t *testing.T) {
	for name, ttl := range map[string]time.Duration{"an hour": time.Hour, "a day": 24 * time.Hour, "a week": 7 * 24 * time.Hour} {
		s := newShareStore()
		now := fixedClock(s)
		id, _, expires, err := s.put(derivedShare{}, ttl, "a")
		if err != nil {
			t.Fatal(err)
		}
		if !expires.Equal(now.Add(ttl)) {
			t.Fatalf("%s: expires %v", name, expires)
		}
		if _, _, ok := s.get(id); !ok {
			t.Fatalf("%s: a fresh share should be readable", name)
		}
		*now = now.Add(ttl - time.Second)
		if _, _, ok := s.get(id); !ok {
			t.Fatalf("%s: still readable just before it expires", name)
		}
		*now = now.Add(2 * time.Second)
		if _, _, ok := s.get(id); ok {
			t.Fatalf("%s: an expired share should be gone", name)
		}
	}
}

func TestOnlyTheSecretDeletesAShare(t *testing.T) {
	s := newShareStore()
	fixedClock(s)
	id, token, _, _ := s.put(derivedShare{}, time.Hour, "a")
	if s.remove(id, strings.Repeat("a", 64)) {
		t.Fatal("a wrong secret must not delete")
	}
	if _, _, ok := s.get(id); !ok {
		t.Fatal("the share should survive a wrong secret")
	}
	if !s.remove(id, token) {
		t.Fatal("the right secret should delete")
	}
	if _, _, ok := s.get(id); ok {
		t.Fatal("a deleted share should be gone")
	}
	if s.remove(id, token) {
		t.Fatal("deleting twice should report nothing to delete")
	}
}

func TestTheSecretIsStoredOnlyAsAHash(t *testing.T) {
	s := newShareStore()
	_, token, _, _ := s.put(derivedShare{}, time.Hour, "a")
	for _, it := range s.items {
		if strings.Contains(string(it.tokenSum[:]), token) {
			t.Fatal("the secret itself must not be stored")
		}
	}
}

func TestOneNetworkCannotFillTheStore(t *testing.T) {
	s := newShareStore()
	now := fixedClock(s)
	for i := 0; i < maxSharesPerOwner; i++ {
		if _, _, _, err := s.put(derivedShare{}, time.Hour, "noisy"); err != nil {
			t.Fatalf("share %d: %v", i, err)
		}
	}
	if _, _, _, err := s.put(derivedShare{}, time.Hour, "noisy"); err != errTooManyShares {
		t.Fatalf("err = %v, want the cap", err)
	}
	if _, _, _, err := s.put(derivedShare{}, time.Hour, "someone else"); err != nil {
		t.Fatalf("another network should be unaffected: %v", err)
	}
	*now = now.Add(2 * time.Hour)
	if _, _, _, err := s.put(derivedShare{}, time.Hour, "noisy"); err != nil {
		t.Fatalf("expired shares should free the cap: %v", err)
	}
}

func TestOldestShareIsEvictedPastTheCap(t *testing.T) {
	s := newShareStore()
	first, _, _, _ := s.put(derivedShare{}, time.Hour, "first")
	for i := 0; i < maxShares; i++ {
		if _, _, _, err := s.put(derivedShare{}, time.Hour, "owner-"+newShareID()); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, ok := s.get(first); ok {
		t.Fatal("the oldest share should have been evicted")
	}
	if len(s.items) != maxShares {
		t.Fatalf("store holds %d, want %d", len(s.items), maxShares)
	}
}

func TestShareLifetimeAndDeleteOverHTTP(t *testing.T) {
	srv, _ := newTestServer(t)
	body := strings.Replace(goodShare, `{"generalised"`, `{"ttl_seconds":3600,"generalised"`, 1)
	code, out := post(t, srv.URL+"/v1/derived/share", sessionA, body)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	var res struct {
		ID, DeleteToken, ExpiresAt string
	}
	if err := json.Unmarshal([]byte(strings.NewReplacer(`"id"`, `"ID"`, `"delete_token"`, `"DeleteToken"`, `"expires_at"`, `"ExpiresAt"`).Replace(out)), &res); err != nil {
		t.Fatal(err)
	}
	if !tokenRe.MatchString(res.DeleteToken) {
		t.Fatalf("token %q", res.DeleteToken)
	}
	expires, err := time.Parse(time.RFC3339, res.ExpiresAt)
	if err != nil || time.Until(expires) > time.Hour+time.Minute || time.Until(expires) < 59*time.Minute {
		t.Fatalf("expires_at %q (%v)", res.ExpiresAt, err)
	}
	_, got, _ := getJSON(t, srv.URL+"/v1/public/share/"+res.ID)
	if got["expires_at"] != res.ExpiresAt {
		t.Fatalf("recipient is told %v", got["expires_at"])
	}
	if _, leaked := got["delete_token"]; leaked {
		t.Fatal("the recipient must never see the delete secret")
	}

	del := func(token string) int {
		req, _ := http.NewRequest(http.MethodDelete, srv.URL+"/v1/derived/share/"+res.ID, nil)
		req.Header.Set("X-Delete-Token", token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if c := del(strings.Repeat("a", 64)); c != http.StatusNotFound {
		t.Fatalf("wrong secret: %d", c)
	}
	if c := del("short"); c != http.StatusBadRequest {
		t.Fatalf("malformed secret: %d", c)
	}
	if c := del(res.DeleteToken); c != http.StatusNoContent {
		t.Fatalf("right secret: %d", c)
	}
	if status, _, _ := getJSON(t, srv.URL+"/v1/public/share/"+res.ID); status != http.StatusNotFound {
		t.Fatalf("after delete: %d", status)
	}
}

func TestOnlyKnownLifetimesAreAccepted(t *testing.T) {
	srv, _ := newTestServer(t)
	for _, ttl := range []string{"1", "60", "99999999", "-5"} {
		body := strings.Replace(goodShare, `{"generalised"`, `{"ttl_seconds":`+ttl+`,"generalised"`, 1)
		if code, _ := post(t, srv.URL+"/v1/derived/share", sessionA, body); code != http.StatusBadRequest {
			t.Errorf("ttl %s: status %d", ttl, code)
		}
	}
	for _, ttl := range []string{"3600", "86400", "604800"} {
		body := strings.Replace(goodShare, `{"generalised"`, `{"ttl_seconds":`+ttl+`,"generalised"`, 1)
		if code, out := post(t, srv.URL+"/v1/derived/share", sessionA, body); code != http.StatusOK {
			t.Errorf("ttl %s: status %d %s", ttl, code, out)
		}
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

func TestTotalsMayBeInCroresAndCarryWhatWasReceived(t *testing.T) {
	srv, _ := newTestServer(t)
	good := `{"generalised":{"totals":[{"m":"2026-11","spent":"10Cr-25Cr","received":"100Cr+"},{"m":"2026-10","spent":"50k-1L"}]}}`
	code, out := post(t, srv.URL+"/v1/derived/share", sessionA, good)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	var res struct{ ID string }
	_ = json.Unmarshal([]byte(strings.ReplaceAll(out, `"id"`, `"ID"`)), &res)
	_, got, _ := getJSON(t, srv.URL+"/v1/public/share/"+res.ID)
	totals := got["generalised"].(map[string]any)["totals"].([]any)
	first := totals[0].(map[string]any)
	if first["received"] != "100Cr+" || first["spent"] != "10Cr-25Cr" {
		t.Fatalf("totals = %v", totals)
	}
	for name, body := range map[string]string{
		"a plain number as a band": `{"generalised":{"totals":[{"m":"2026-11","spent":"150634145"}]}}`,
		"words as a band":          `{"generalised":{"totals":[{"m":"2026-11","spent":"10Cr-25Cr","received":"about a lot"}]}}`,
		"a name hidden in a band":  `{"generalised":{"totals":[{"m":"2026-11","spent":"10Cr","received":"Suman Biswas"}]}}`,
		"too long a band":          `{"generalised":{"totals":[{"m":"2026-11","spent":"100Cr-100Cr-100Cr"}]}}`,
	} {
		if code, _ := post(t, srv.URL+"/v1/derived/share", sessionA, body); code != http.StatusBadRequest && code != http.StatusUnprocessableEntity {
			t.Errorf("%s: status %d", name, code)
		}
	}
}

func TestExactFiguresForYearsFitInTheEncryptedPart(t *testing.T) {
	srv, _ := newTestServer(t)
	body := `{"generalised":{},"ciphertext":"` + strings.Repeat("abcdefgh", 4000) + `","iv":"abcdefghijklmnopabcdefgh"}`
	if code, out := post(t, srv.URL+"/v1/derived/share", sessionA, body); code != http.StatusOK {
		t.Fatalf("32,000 letters of ciphertext: status %d: %s", code, out)
	}
}

func TestALongHistoryOfMonthsIsAccepted(t *testing.T) {
	srv, _ := newTestServer(t)
	var parts []string
	for i := 0; i < 120; i++ {
		parts = append(parts, fmt.Sprintf(`{"m":"%04d-%02d","spent":"10Cr-25Cr","received":"50k-1L"}`, 2016+i/12, i%12+1))
	}
	body := `{"ttl_seconds":3600,"generalised":{"totals":[` + strings.Join(parts, ",") + `]}}`
	code, out := post(t, srv.URL+"/v1/derived/share", sessionA, body)
	if code != http.StatusOK {
		t.Fatalf("ten years of months: status %d: %s", code, out)
	}
}

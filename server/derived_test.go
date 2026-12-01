package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestServer(t *testing.T) (*httptest.Server, *Recorder) {
	t.Helper()
	rec := NewRecorder()
	srv := httptest.NewServer(cors("*", newMux(rec)))
	t.Cleanup(srv.Close)
	return srv, rec
}

func post(t *testing.T, url, session, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if session != "" {
		req.Header.Set("X-Session", session)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func TestCohortLoads(t *testing.T) {
	c, err := loadCohort()
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Categories) != 10 || c.CohortSize == 0 {
		t.Fatalf("cohort = %+v", c.Categories)
	}
	for _, cat := range c.Categories {
		if len(c.Percentiles[cat]) != 101 || c.Clips[cat] <= 0 {
			t.Fatalf("%s: %d percentiles, clip %d", cat, len(c.Percentiles[cat]), c.Clips[cat])
		}
	}
}

func TestPercentileIsMonotoneAndBounded(t *testing.T) {
	c, _ := loadCohort()
	for _, cat := range c.Categories {
		prev := -1
		for _, v := range []float64{0, 100, 1000, 5000.5, 20000, 100000, 10_000_000} {
			p := c.percentile(cat, v)
			if p < prev || p < 0 || p > 100 {
				t.Fatalf("%s: percentile(%v) = %d after %d", cat, v, p, prev)
			}
			prev = p
		}
	}
}

func TestDerivedSummaryReturnsPlaceholdersNotAmounts(t *testing.T) {
	srv, _ := newTestServer(t)
	body := `{"month":"2026-11","category_rank":["Rent","Groceries"],"lines":[
		{"ref":"T1","text":"NEFT/LANDLORD [PERSON_1]/RENT NOV","band_index":8},
		{"ref":"T2","text":"[PERSON_2] CLINIC","band_index":4}]}`
	code, out := post(t, srv.URL+"/v1/derived/summary", sessionA, body)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	for _, want := range []string{"November 2026", "{{TOTAL}}", "{{COUNT}}", "Rent", "[PERSON_1]", "{{LARGEST_AMOUNT}}"} {
		if !strings.Contains(out, want) {
			t.Errorf("summary missing %q: %s", want, out)
		}
	}
	if strings.Contains(out, "[PERSON_2]") {
		t.Errorf("should describe the largest line only: %s", out)
	}
}

func TestDerivedSummaryValidation(t *testing.T) {
	srv, _ := newTestServer(t)
	for name, body := range map[string]string{
		"bad month":        `{"month":"nov","category_rank":["Rent"],"lines":[{"ref":"T1","text":"x","band_index":1}]}`,
		"no lines":         `{"month":"2026-11","category_rank":["Rent"],"lines":[]}`,
		"unknown category": `{"month":"2026-11","category_rank":["Crypto"],"lines":[{"ref":"T1","text":"x","band_index":1}]}`,
		"bad ref":          `{"month":"2026-11","category_rank":["Rent"],"lines":[{"ref":"abc","text":"x","band_index":1}]}`,
		"bad band":         `{"month":"2026-11","category_rank":["Rent"],"lines":[{"ref":"T1","text":"x","band_index":99}]}`,
	} {
		if code, out := post(t, srv.URL+"/v1/derived/summary", sessionA, body); code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400 (%s)", name, code, out)
		}
	}
}

func TestDerivedBenchmark(t *testing.T) {
	srv, _ := newTestServer(t)
	code, out := post(t, srv.URL+"/v1/derived/benchmark", sessionA, `{"month":"2026-11","epsilon":5,"categories":{"Groceries":5800,"Rent":0}}`)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	var res struct {
		Percentiles map[string]int `json:"percentiles"`
		CohortSize  int            `json:"cohort_size"`
	}
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatal(err)
	}
	if g := res.Percentiles["Groceries"]; g < 30 || g > 70 {
		t.Errorf("a median-ish grocery total should land near the middle, got %d", g)
	}
	if res.CohortSize == 0 {
		t.Error("cohort size missing")
	}
	for name, body := range map[string]string{
		"zero epsilon":     `{"month":"2026-11","epsilon":0,"categories":{"Rent":1}}`,
		"huge epsilon":     `{"month":"2026-11","epsilon":500,"categories":{"Rent":1}}`,
		"unknown category": `{"month":"2026-11","epsilon":5,"categories":{"Crypto":1}}`,
		"negative amount":  `{"month":"2026-11","epsilon":5,"categories":{"Rent":-1}}`,
		"empty":            `{"month":"2026-11","epsilon":5,"categories":{}}`,
	} {
		if code, _ := post(t, srv.URL+"/v1/derived/benchmark", sessionA, body); code != http.StatusBadRequest {
			t.Errorf("%s: status %d, want 400", name, code)
		}
	}
}

func TestFirewallRejectsRawDataAtADerivedEndpoint(t *testing.T) {
	srv, rec := newTestServer(t)
	// The kind of body the naive build sends: a real phone number and PAN inside a narration.
	raw := `{"month":"2026-11","category_rank":["Utilities"],"lines":[{"ref":"T1","text":"AIRTEL 9876543210 BILL PAN ABCPD1234E","band_index":2}]}`
	code, out := post(t, srv.URL+"/v1/derived/summary", sessionA, raw)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("status %d, want 422: %s", code, out)
	}
	for _, leaked := range []string{"9876543210", "ABCPD1234E"} {
		if strings.Contains(out, leaked) {
			t.Fatalf("the refusal echoed %s back: %s", leaked, out)
		}
	}
	if !strings.Contains(out, "PHONE") || !strings.Contains(out, "PAN") {
		t.Fatalf("the refusal should name the kinds found: %s", out)
	}
	entries := rec.Entries(sessionA)
	if len(entries) != 1 || entries[0].Verdict != "REJECTED" || len(entries[0].Findings) != 2 {
		t.Fatalf("debug entry should record the rejection: %+v", entries)
	}
}

func TestFirewallAppliesEvenWithoutASession(t *testing.T) {
	srv, rec := newTestServer(t)
	raw := `{"month":"2026-11","epsilon":5,"categories":{"Rent":1},"note":"call 9876543210"}`
	if code, _ := post(t, srv.URL+"/v1/derived/benchmark", "", raw); code != http.StatusUnprocessableEntity {
		t.Fatalf("status %d, want 422", code)
	}
	if len(rec.bySess) != 0 {
		t.Fatal("a request without a session must not be recorded")
	}
}

func TestFirewallAcceptsATransformedPayload(t *testing.T) {
	srv, rec := newTestServer(t)
	ok := `{"month":"2026-11","epsilon":5,"categories":{"Groceries":6120,"Rent":31400,"Utilities":900}}`
	if code, out := post(t, srv.URL+"/v1/derived/benchmark", sessionA, ok); code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	if e := rec.Entries(sessionA); len(e) != 1 || e[0].Verdict != "ACCEPTED" || len(e[0].Findings) != 0 {
		t.Fatalf("entry = %+v", e)
	}
}

func TestNaiveEndpointsHaveNoFirewall(t *testing.T) {
	srv, rec := newTestServer(t)
	body := `{"transactions":[{"id":"x","date":"2026-11-02","amount":-100,"category":"Utilities","narration":"AIRTEL 9876543210 BILL"}]}`
	if code, out := post(t, srv.URL+"/v1/naive/benchmark", sessionA, body); code != http.StatusOK {
		t.Fatalf("status %d: %s", code, out)
	}
	if e := rec.Entries(sessionA); len(e) != 1 || e[0].Verdict != "NO_FIREWALL" {
		t.Fatalf("entry = %+v", e)
	}
}

func TestNaiveBenchmarkMatchesTheDerivedOne(t *testing.T) {
	srv, _ := newTestServer(t)
	// Two transactions under the grocery clip, so the clipped total is exactly 3800.
	naive := `{"transactions":[
		{"date":"2026-11-02","amount":-2000,"category":"Groceries","narration":"x"},
		{"date":"2026-11-09","amount":-1800,"category":"Groceries","narration":"x"},
		{"date":"2026-10-02","amount":-100,"category":"Groceries","narration":"x"}]}`
	_, a := post(t, srv.URL+"/v1/naive/benchmark", sessionA, naive)
	_, b := post(t, srv.URL+"/v1/derived/benchmark", sessionB, `{"month":"2026-11","epsilon":5,"categories":{"Groceries":3800}}`)
	var na, nb struct {
		Percentiles map[string]int `json:"percentiles"`
	}
	if json.Unmarshal([]byte(a), &na) != nil || json.Unmarshal([]byte(b), &nb) != nil {
		t.Fatalf("bad json: %s %s", a, b)
	}
	if na.Percentiles["Groceries"] != nb.Percentiles["Groceries"] {
		t.Fatalf("naive %d vs derived %d for the same total", na.Percentiles["Groceries"], nb.Percentiles["Groceries"])
	}
}

func TestNaiveBenchmarkClipsEachTransaction(t *testing.T) {
	c, _ := loadCohort()
	got := c.clippedTotals([]Txn{
		{Date: "2026-11-02", Amount: -900000, Category: "Groceries"},
		{Date: "2026-11-03", Amount: -500, Category: "Groceries"},
	}, "2026-11")
	if want := float64(c.Clips["Groceries"] + 500); got["Groceries"] != want {
		t.Fatalf("clipped total = %v, want %v", got["Groceries"], want)
	}
}

func TestPublicCohortIsServedWithoutAnyUserData(t *testing.T) {
	srv, rec := newTestServer(t)
	resp, err := http.Get(srv.URL + "/v1/public/cohort")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Cache-Control"), "max-age") {
		t.Fatalf("status %d, cache %q", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
	var c Cohort
	if err := json.NewDecoder(resp.Body).Decode(&c); err != nil {
		t.Fatal(err)
	}
	if len(c.Categories) != 10 || len(c.Percentiles["Rent"]) != 101 {
		t.Fatalf("cohort = %d categories", len(c.Categories))
	}
	if len(rec.bySess) != 0 {
		t.Fatal("a public download carries no session and must not be recorded")
	}
}

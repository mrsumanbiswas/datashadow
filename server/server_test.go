package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var sample = []Txn{
	{ID: "a", Date: "2026-10-03", Amount: -500, Category: "Groceries", Narration: "BIGBASKET ORDER 1"},
	{ID: "b", Date: "2026-11-01", Amount: 78500, Category: "Income", Narration: "NEFT KESTREL LABS PVT LTD SALARY"},
	{ID: "c", Date: "2026-11-02", Amount: -38000, Category: "Rent", Narration: "NEFT/LANDLORD ARJUN/RENT NOV"},
	{ID: "d", Date: "2026-11-05", Amount: -1200.5, Category: "Health", Narration: "DR MEERA CLINIC"},
}

func TestComputeInsights(t *testing.T) {
	got := computeInsights(sample)
	if got.LatestMonth != "2026-11" {
		t.Fatalf("latest month = %q", got.LatestMonth)
	}
	if len(got.Months) != 2 || got.Months[1].Spent != 39200.5 || got.Months[1].Income != 78500 {
		t.Fatalf("months = %+v", got.Months)
	}
	if len(got.Categories) != 2 || got.Categories[0].Name != "Rent" {
		t.Fatalf("categories = %+v", got.Categories)
	}
}

func TestComputeInsightsEmpty(t *testing.T) {
	got := computeInsights(nil)
	if got.LatestMonth != "" || len(got.Months) != 0 || got.Months == nil {
		t.Fatalf("empty result = %+v", got)
	}
}

func TestSearch(t *testing.T) {
	m, total := searchTxns(sample, "meera", 10)
	if total != 1 || len(m) != 1 || m[0].ID != "d" {
		t.Fatalf("matches = %+v total = %d", m, total)
	}
	_, total = searchTxns(sample, "", 1)
	if total != len(sample) {
		t.Fatalf("empty query total = %d", total)
	}
}

func TestFormatINR(t *testing.T) {
	cases := map[float64]string{0: "0", 999: "999", 1000: "1,000", 142860: "1,42,860", 12345678: "1,23,45,678"}
	for in, want := range cases {
		if got := formatINR(in); got != want {
			t.Errorf("formatINR(%v) = %q, want %q", in, got, want)
		}
	}
}

func TestSummaryAndReport(t *testing.T) {
	s := summarize(sample)
	if !strings.Contains(s, "November 2026") || !strings.Contains(s, "Rent") {
		t.Fatalf("summary = %q", s)
	}
	r := buildShareReport(Profile{FullName: "Suman Biswas", PAN: "ABCPD1234E"}, sample)
	if r.TotalIncome != 78500 || !strings.HasPrefix(r.ReportID, "rpt_") {
		t.Fatalf("report = %+v", r)
	}
	if r2 := buildShareReport(Profile{FullName: "Suman Biswas", PAN: "ABCPD1234E"}, sample); r2.ReportID != r.ReportID {
		t.Fatal("report id should be deterministic")
	}
}

const sessionA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const sessionB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

func postJSON(t *testing.T, url, session, body string) {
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
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
}

func TestDebugStreamRecordsRawBody(t *testing.T) {
	rec := NewRecorder()
	srv := httptest.NewServer(cors("*", newMux(rec)))
	defer srv.Close()

	body := `{"transactions":[{"id":"x","date":"2026-11-02","amount":-100,"category":"Rent","narration":"UPI/ARJUN/arjun@okaxis/1"}]}`
	postJSON(t, srv.URL+"/v1/naive/insights", sessionA, body)

	entries := rec.Entries(sessionA)
	if len(entries) != 1 || entries[0].Path != "/v1/naive/insights" || entries[0].Bytes != len(body) {
		t.Fatalf("entries = %+v", entries)
	}
	if !strings.Contains(string(entries[0].Body), "arjun@okaxis") {
		t.Fatal("debug entry should hold the raw body exactly as received")
	}

	list, err := http.Get(srv.URL + "/v1/debug/entries?session=" + sessionA)
	if err != nil {
		t.Fatal(err)
	}
	defer list.Body.Close()
	var out []Entry
	if err := json.NewDecoder(list.Body).Decode(&out); err != nil || len(out) != 1 {
		t.Fatalf("entries endpoint: %v %+v", err, out)
	}
}

func TestSessionsAreIsolated(t *testing.T) {
	rec := NewRecorder()
	srv := httptest.NewServer(cors("*", newMux(rec)))
	defer srv.Close()

	postJSON(t, srv.URL+"/v1/naive/summary", sessionA, `{"transactions":[{"narration":"SECRET OF A"}]}`)
	postJSON(t, srv.URL+"/v1/naive/summary", sessionB, `{"transactions":[{"narration":"SECRET OF B"}]}`)

	for session, want := range map[string]string{sessionA: "SECRET OF A", sessionB: "SECRET OF B"} {
		resp, err := http.Get(srv.URL + "/v1/debug/entries?session=" + session)
		if err != nil {
			t.Fatal(err)
		}
		var got []Entry
		err = json.NewDecoder(resp.Body).Decode(&got)
		resp.Body.Close()
		if err != nil || len(got) != 1 {
			t.Fatalf("%s: %v %+v", session, err, got)
		}
		other := "SECRET OF B"
		if want == other {
			other = "SECRET OF A"
		}
		if !strings.Contains(string(got[0].Body), want) || strings.Contains(string(got[0].Body), other) {
			t.Fatalf("%s saw the wrong entry: %s", session, got[0].Body)
		}
	}
}

func TestDebugEndpointsNeedAValidSession(t *testing.T) {
	srv := httptest.NewServer(newMux(NewRecorder()))
	defer srv.Close()
	for _, path := range []string{"/v1/debug/entries", "/v1/debug/entries?session=short", "/v1/debug/stream", "/v1/debug/stream?session=bad%20id"} {
		resp, err := http.Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want 400", path, resp.StatusCode)
		}
	}
}

func TestRequestsWithoutASessionAreNotRecorded(t *testing.T) {
	rec := NewRecorder()
	srv := httptest.NewServer(newMux(rec))
	defer srv.Close()
	postJSON(t, srv.URL+"/v1/naive/summary", "", `{"transactions":[]}`)
	postJSON(t, srv.URL+"/v1/naive/summary", "not-a-valid-session!", `{"transactions":[]}`)
	if len(rec.bySess) != 0 {
		t.Fatalf("recorded %d sessions, want 0", len(rec.bySess))
	}
}

func TestOldestSessionIsEvicted(t *testing.T) {
	rec := NewRecorder()
	for i := 0; i < maxSessions+5; i++ {
		rec.add(fmt.Sprintf("session-%016d", i), Entry{Path: "/x"})
	}
	if len(rec.bySess) != maxSessions {
		t.Fatalf("sessions = %d, want %d", len(rec.bySess), maxSessions)
	}
	if len(rec.Entries("session-0000000000000000")) != 0 {
		t.Fatal("oldest session should have been evicted")
	}
}

func TestBadJSONRejected(t *testing.T) {
	srv := httptest.NewServer(newMux(NewRecorder()))
	defer srv.Close()
	resp, err := http.Post(srv.URL+"/v1/naive/search", "application/json", strings.NewReader("{nope"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}
}

func TestCORSPreflight(t *testing.T) {
	srv := httptest.NewServer(cors("*", newMux(NewRecorder())))
	defer srv.Close()
	req, _ := http.NewRequest(http.MethodOptions, srv.URL+"/v1/naive/insights", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("preflight = %d %v", resp.StatusCode, resp.Header)
	}
}

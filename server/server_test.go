package main

import (
	"encoding/json"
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

func TestDebugStreamRecordsRawBody(t *testing.T) {
	rec := NewRecorder()
	srv := httptest.NewServer(cors("*", newMux(rec)))
	defer srv.Close()

	body := `{"transactions":[{"id":"x","date":"2026-11-02","amount":-100,"category":"Rent","narration":"UPI/ARJUN/arjun@okaxis/1"}]}`
	resp, err := http.Post(srv.URL+"/v1/naive/insights", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}

	entries := rec.Entries()
	if len(entries) != 1 || entries[0].Path != "/v1/naive/insights" || entries[0].Bytes != len(body) {
		t.Fatalf("entries = %+v", entries)
	}
	var got map[string]any
	if err := json.Unmarshal(entries[0].Body, &got); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(entries[0].Body), "arjun@okaxis") {
		t.Fatal("debug entry should hold the raw body exactly as received")
	}

	list, err := http.Get(srv.URL + "/v1/debug/entries")
	if err != nil {
		t.Fatal(err)
	}
	defer list.Body.Close()
	var out []Entry
	if err := json.NewDecoder(list.Body).Decode(&out); err != nil || len(out) != 1 {
		t.Fatalf("entries endpoint: %v %+v", err, out)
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

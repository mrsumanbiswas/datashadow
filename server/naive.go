package main

import "net/http"

// The naive endpoints accept raw records and compute on them directly. They exist so
// every protected operation can be measured against a build that leaks by design.

type txnsRequest struct {
	Transactions []Txn `json:"transactions"`
}

type searchRequest struct {
	Transactions []Txn  `json:"transactions"`
	Query        string `json:"query"`
}

type shareRequest struct {
	Profile      Profile `json:"profile"`
	Transactions []Txn   `json:"transactions"`
}

func registerNaive(mux *http.ServeMux, c *Cohort) {
	mux.HandleFunc("POST /v1/naive/insights", func(w http.ResponseWriter, r *http.Request) {
		var req txnsRequest
		if !decode(w, r, &req) {
			return
		}
		writeJSON(w, http.StatusOK, computeInsights(req.Transactions))
	})
	mux.HandleFunc("POST /v1/naive/search", func(w http.ResponseWriter, r *http.Request) {
		var req searchRequest
		if !decode(w, r, &req) {
			return
		}
		matches, total := searchTxns(req.Transactions, req.Query, 50)
		writeJSON(w, http.StatusOK, map[string]any{"matches": matches, "total": total})
	})
	mux.HandleFunc("POST /v1/naive/summary", func(w http.ResponseWriter, r *http.Request) {
		var req txnsRequest
		if !decode(w, r, &req) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"text": summarize(req.Transactions)})
	})
	mux.HandleFunc("POST /v1/naive/share", func(w http.ResponseWriter, r *http.Request) {
		var req shareRequest
		if !decode(w, r, &req) {
			return
		}
		writeJSON(w, http.StatusOK, buildShareReport(req.Profile, req.Transactions))
	})
	mux.HandleFunc("POST /v1/naive/export", func(w http.ResponseWriter, r *http.Request) {
		var req txnsRequest
		if !decode(w, r, &req) {
			return
		}
		csv, err := buildCSV(req.Transactions)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not build file"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"csv": csv})
	})
	mux.HandleFunc("POST /v1/naive/benchmark", func(w http.ResponseWriter, r *http.Request) {
		var req txnsRequest
		if !decode(w, r, &req) {
			return
		}
		month := latestMonth(req.Transactions)
		totals := c.clippedTotals(req.Transactions, month)
		pct := map[string]int{}
		for cat, v := range totals {
			pct[cat] = c.percentile(cat, v)
		}
		writeJSON(w, http.StatusOK, map[string]any{"month": month, "cohort_size": c.CohortSize, "percentiles": pct})
	})
}

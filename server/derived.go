package main

import (
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Derived endpoints receive already-transformed data: category totals with noise,
// bands instead of amounts, and text with names and numbers replaced by placeholders.
// Every request has passed the privacy firewall by the time a handler runs.

var (
	monthRe = regexp.MustCompile(`^\d{4}-\d{2}$`)
	refRe   = regexp.MustCompile(`^T\d{1,2}$`)
)

const (
	maxLines    = 10
	maxLineText = 160
	maxAmount   = 10_000_000
)

type summaryLine struct {
	Ref       string `json:"ref"`
	Text      string `json:"text"`
	BandIndex int    `json:"band_index"`
}

type summaryRequest struct {
	Month        string        `json:"month"`
	CategoryRank []string      `json:"category_rank"`
	Lines        []summaryLine `json:"lines"`
}

type benchmarkRequest struct {
	Month      string           `json:"month"`
	Epsilon    float64          `json:"epsilon"`
	Categories map[string]int64 `json:"categories"`
}

func badRequest(w http.ResponseWriter, msg string) {
	writeJSON(w, http.StatusBadRequest, map[string]string{"error": msg})
}

// registerPublic serves data that describes the cohort and nothing about any user. It is
// a GET with no body, so a browser can fetch it and compare on the device instead of
// uploading its own totals.
func registerPublic(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/public/cohort", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		_, _ = w.Write(cohortJSON)
	})
}

func registerDerived(mux *http.ServeMux, c *Cohort) {
	mux.HandleFunc("POST /v1/derived/summary", func(w http.ResponseWriter, r *http.Request) {
		var req summaryRequest
		if !decode(w, r, &req) {
			return
		}
		if !monthRe.MatchString(req.Month) || len(req.Lines) == 0 || len(req.Lines) > maxLines || len(req.CategoryRank) == 0 {
			badRequest(w, "month, category_rank and between 1 and 10 lines are required")
			return
		}
		for _, cat := range req.CategoryRank {
			if !c.known(cat) {
				badRequest(w, "unknown category")
				return
			}
		}
		best := -1
		for i, l := range req.Lines {
			if !refRe.MatchString(l.Ref) || len(l.Text) > maxLineText || l.BandIndex < 0 || l.BandIndex > 50 {
				badRequest(w, "invalid line")
				return
			}
			if best < 0 || l.BandIndex > req.Lines[best].BandIndex {
				best = i
			}
		}
		month := req.Month
		if d, err := time.Parse("2006-01", month); err == nil {
			month = d.Format("January 2006")
		}
		// The server never sees exact amounts. It writes placeholders; the browser fills
		// them in from the real values it kept.
		text := fmt.Sprintf("In %s you spent {{TOTAL}} across {{COUNT}} payments. Biggest category: %s ({{TOP_CATEGORY_AMOUNT}}). Largest single payment: %s ({{LARGEST_AMOUNT}}).",
			month, req.CategoryRank[0], req.Lines[best].Text)
		writeJSON(w, http.StatusOK, map[string]any{"text": text, "largest_ref": req.Lines[best].Ref})
	})

	mux.HandleFunc("POST /v1/derived/benchmark", func(w http.ResponseWriter, r *http.Request) {
		var req benchmarkRequest
		if !decode(w, r, &req) {
			return
		}
		if !monthRe.MatchString(req.Month) || req.Epsilon <= 0 || req.Epsilon > 20 || len(req.Categories) == 0 {
			badRequest(w, "month, epsilon in (0, 20] and categories are required")
			return
		}
		out := map[string]int{}
		for cat, v := range req.Categories {
			if !c.known(cat) || v < 0 || v > maxAmount {
				badRequest(w, "invalid category or amount")
				return
			}
			out[cat] = c.percentile(cat, float64(v))
		}
		writeJSON(w, http.StatusOK, map[string]any{"month": req.Month, "cohort_size": c.CohortSize, "percentiles": out})
	})
}

// clippedTotals sums spending per category for a month, clipping each transaction to
// its category bound, exactly as the client does before adding noise.
func (c *Cohort) clippedTotals(txns []Txn, month string) map[string]float64 {
	out := map[string]float64{}
	for _, cat := range c.Categories {
		out[cat] = 0
	}
	for _, t := range txns {
		if t.Amount >= 0 || !strings.HasPrefix(t.Date, month) || !c.known(t.Category) {
			continue
		}
		v := -t.Amount
		if clip := float64(c.Clips[t.Category]); v > clip {
			v = clip
		}
		out[t.Category] += v
	}
	return out
}

func latestMonth(txns []Txn) string {
	months := []string{}
	for _, t := range txns {
		if len(t.Date) >= 7 {
			months = append(months, t.Date[:7])
		}
	}
	if len(months) == 0 {
		return ""
	}
	sort.Strings(months)
	return months[len(months)-1]
}

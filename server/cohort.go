package main

import (
	_ "embed"
	"encoding/json"
	"sort"
)

// cohort.json holds aggregate statistics only: per category, the distribution of
// monthly spending across a synthetic cohort, plus the per-transaction clip bounds the
// client uses. No individual record is in it.
//
//go:embed cohort.json
var cohortJSON []byte

type Cohort struct {
	Categories  []string           `json:"categories"`
	Clips       map[string]int64   `json:"clips"`
	CohortSize  int                `json:"cohort_size"`
	Percentiles map[string][]int64 `json:"percentiles"`
}

func loadCohort() (*Cohort, error) {
	var c Cohort
	if err := json.Unmarshal(cohortJSON, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

func (c *Cohort) known(category string) bool {
	_, ok := c.Percentiles[category]
	return ok
}

// percentile returns where value sits in the category's cohort distribution, 0 to 100.
// The value is exact (not rounded to whole rupees) so it agrees with the browser's
// shared/cohort.ts, which a test checks against this code on real data.
func (c *Cohort) percentile(category string, value float64) int {
	p := c.Percentiles[category]
	if len(p) == 0 {
		return 0
	}
	n := sort.Search(len(p), func(i int) bool { return float64(p[i]) > value })
	if n == 0 {
		return 0
	}
	if n > 100 {
		return 100
	}
	return n - 1
}

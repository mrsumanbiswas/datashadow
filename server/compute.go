package main

import (
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// computeInsights totals spending and income per month, and spending per category
// for the most recent month. Negative amounts are spending.
func computeInsights(txns []Txn) InsightsResult {
	byMonth := map[string]*MonthTotal{}
	for _, t := range txns {
		if len(t.Date) < 7 {
			continue
		}
		m := t.Date[:7]
		mt := byMonth[m]
		if mt == nil {
			mt = &MonthTotal{Month: m}
			byMonth[m] = mt
		}
		if t.Amount < 0 {
			mt.Spent += -t.Amount
		} else {
			mt.Income += t.Amount
		}
	}
	res := InsightsResult{Months: []MonthTotal{}, Categories: []CategoryTotal{}}
	for _, mt := range byMonth {
		mt.Spent, mt.Income = round2(mt.Spent), round2(mt.Income)
		res.Months = append(res.Months, *mt)
	}
	sort.Slice(res.Months, func(i, j int) bool { return res.Months[i].Month < res.Months[j].Month })
	if len(res.Months) == 0 {
		return res
	}
	res.LatestMonth = res.Months[len(res.Months)-1].Month
	cats := map[string]float64{}
	for _, t := range txns {
		if t.Amount < 0 && strings.HasPrefix(t.Date, res.LatestMonth) {
			cats[t.Category] += -t.Amount
		}
	}
	for name, spent := range cats {
		res.Categories = append(res.Categories, CategoryTotal{Name: name, Spent: round2(spent)})
	}
	sort.Slice(res.Categories, func(i, j int) bool {
		if res.Categories[i].Spent != res.Categories[j].Spent {
			return res.Categories[i].Spent > res.Categories[j].Spent
		}
		return res.Categories[i].Name < res.Categories[j].Name
	})
	return res
}

// searchTxns returns transactions whose narration or category contains the query.
func searchTxns(txns []Txn, query string, limit int) (matches []Txn, total int) {
	q := strings.ToLower(strings.TrimSpace(query))
	matches = []Txn{}
	for _, t := range txns {
		if q == "" || strings.Contains(strings.ToLower(t.Narration), q) || strings.Contains(strings.ToLower(t.Category), q) {
			total++
			if len(matches) < limit {
				matches = append(matches, t)
			}
		}
	}
	return matches, total
}

// summarize writes a short text summary of the latest month.
func summarize(txns []Txn) string {
	ins := computeInsights(txns)
	if ins.LatestMonth == "" {
		return "No transactions to summarise."
	}
	var count int
	var biggest *Txn
	for i := range txns {
		t := &txns[i]
		if !strings.HasPrefix(t.Date, ins.LatestMonth) || t.Amount >= 0 {
			continue
		}
		count++
		if biggest == nil || t.Amount < biggest.Amount {
			biggest = t
		}
	}
	month := ins.LatestMonth
	if d, err := time.Parse("2006-01", month); err == nil {
		month = d.Format("January 2006")
	}
	last := ins.Months[len(ins.Months)-1]
	text := fmt.Sprintf("In %s you spent ₹%s across %d payments.", month, formatINR(last.Spent), count)
	if len(ins.Categories) > 0 {
		text += fmt.Sprintf(" Biggest category: %s (₹%s).", ins.Categories[0].Name, formatINR(ins.Categories[0].Spent))
	}
	if biggest != nil {
		text += fmt.Sprintf(" Largest single payment: %s (₹%s).", biggest.Narration, formatINR(-biggest.Amount))
	}
	return text
}

type ShareReport struct {
	ReportID      string  `json:"report_id"`
	Name          string  `json:"name"`
	PAN           string  `json:"pan"`
	DOB           string  `json:"dob"`
	PIN           string  `json:"pin"`
	MonthlyIncome float64 `json:"monthly_income"`
	TotalSpent    float64 `json:"total_spent"`
	TotalIncome   float64 `json:"total_income"`
	Transactions  int     `json:"transactions"`
}

func buildShareReport(p Profile, txns []Txn) ShareReport {
	r := ShareReport{Name: p.FullName, PAN: p.PAN, DOB: p.DOB, PIN: p.PIN, MonthlyIncome: p.MonthlyIncome, Transactions: len(txns)}
	for _, m := range computeInsights(txns).Months {
		r.TotalSpent += m.Spent
		r.TotalIncome += m.Income
	}
	r.TotalSpent, r.TotalIncome = round2(r.TotalSpent), round2(r.TotalIncome)
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%d|%.2f", p.FullName, p.PAN, len(txns), r.TotalSpent)))
	r.ReportID = "rpt_" + hex.EncodeToString(sum[:])[:10]
	return r
}

func buildCSV(txns []Txn) (string, error) {
	var sb strings.Builder
	w := csv.NewWriter(&sb)
	if err := w.Write([]string{"date", "amount", "category", "channel", "narration"}); err != nil {
		return "", err
	}
	for _, t := range txns {
		if err := w.Write([]string{t.Date, fmt.Sprintf("%.2f", t.Amount), t.Category, t.Channel, t.Narration}); err != nil {
			return "", err
		}
	}
	w.Flush()
	return sb.String(), w.Error()
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

// formatINR formats a rupee amount with Indian digit grouping, no decimals: 142860 -> 1,42,860.
func formatINR(v float64) string {
	n := int64(math.Round(v))
	s := fmt.Sprintf("%d", n)
	if len(s) <= 3 {
		return s
	}
	head, tail := s[:len(s)-3], s[len(s)-3:]
	var parts []string
	for len(head) > 2 {
		parts = append([]string{head[len(head)-2:]}, parts...)
		head = head[:len(head)-2]
	}
	if head != "" {
		parts = append([]string{head}, parts...)
	}
	return strings.Join(parts, ",") + "," + tail
}

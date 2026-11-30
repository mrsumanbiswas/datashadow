package main

// Txn mirrors a transaction row as the web app holds it.
type Txn struct {
	ID        string  `json:"id"`
	PersonID  string  `json:"person_id"`
	Date      string  `json:"date"`
	Amount    float64 `json:"amount"`
	Category  string  `json:"category"`
	Channel   string  `json:"channel"`
	Narration string  `json:"narration"`
}

// Profile mirrors the account holder record.
type Profile struct {
	FullName      string  `json:"full_name"`
	DOB           string  `json:"dob"`
	Phone         string  `json:"phone"`
	Email         string  `json:"email"`
	Aadhaar       string  `json:"aadhaar"`
	PAN           string  `json:"pan"`
	UPI           string  `json:"upi"`
	Card          string  `json:"card"`
	City          string  `json:"city"`
	PIN           string  `json:"pin"`
	Employer      string  `json:"employer"`
	MonthlyIncome float64 `json:"monthly_income"`
}

type MonthTotal struct {
	Month  string  `json:"month"`
	Spent  float64 `json:"spent"`
	Income float64 `json:"income"`
}

type CategoryTotal struct {
	Name  string  `json:"name"`
	Spent float64 `json:"spent"`
}

type InsightsResult struct {
	Months      []MonthTotal    `json:"months"`
	LatestMonth string          `json:"latest_month"`
	Categories  []CategoryTotal `json:"categories"`
}

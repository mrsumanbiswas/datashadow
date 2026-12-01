package main

import (
	"regexp"
	"strings"
)

// The privacy firewall is defence in depth. Every derived endpoint passes through it,
// and a request whose body still contains something shaped like an identifier is
// rejected, even though the client is supposed to have transformed it already. It
// enforces the structured identifiers only: Aadhaar, cards, mobile numbers, PAN, email
// and UPI IDs. The rules mirror shared/detect.ts and are checked against the same
// vectors (shared/identifier-vectors.json).

// Finding is one identifier-shaped value. Only the kind is ever reported, never the value.
type Finding struct {
	Kind  string `json:"kind"`
	Start int    `json:"-"`
	End   int    `json:"-"`
}

var vD = [10][10]int{
	{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 2, 3, 4, 0, 6, 7, 8, 9, 5}, {2, 3, 4, 0, 1, 7, 8, 9, 5, 6},
	{3, 4, 0, 1, 2, 8, 9, 5, 6, 7}, {4, 0, 1, 2, 3, 9, 5, 6, 7, 8}, {5, 9, 8, 7, 6, 0, 4, 3, 2, 1},
	{6, 5, 9, 8, 7, 1, 0, 4, 3, 2}, {7, 6, 5, 9, 8, 2, 1, 0, 4, 3}, {8, 7, 6, 5, 9, 3, 2, 1, 0, 4},
	{9, 8, 7, 6, 5, 4, 3, 2, 1, 0},
}

var vP = [8][10]int{
	{0, 1, 2, 3, 4, 5, 6, 7, 8, 9}, {1, 5, 7, 6, 2, 8, 3, 0, 9, 4}, {5, 8, 0, 3, 7, 9, 6, 1, 4, 2},
	{8, 9, 1, 6, 0, 4, 3, 5, 2, 7}, {9, 4, 5, 3, 1, 2, 6, 8, 7, 0}, {4, 2, 8, 6, 5, 7, 3, 9, 0, 1},
	{2, 7, 9, 3, 8, 0, 6, 4, 1, 5}, {7, 0, 4, 6, 9, 1, 3, 2, 5, 8},
}

func verhoeffValid(digits string) bool {
	c := 0
	n := len(digits)
	for i := 0; i < n; i++ {
		d := int(digits[n-1-i] - '0')
		c = vD[c][vP[i%8][d]]
	}
	return c == 0
}

func luhnValid(digits string) bool {
	sum := 0
	n := len(digits)
	for i := 0; i < n; i++ {
		d := int(digits[n-1-i] - '0')
		if i%2 == 1 {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
	}
	return sum%10 == 0
}

func aadhaarValid(digits string) bool {
	return len(digits) == 12 && digits[0] >= '2' && digits[0] <= '9' && verhoeffValid(digits)
}

var (
	digitGroupRe = regexp.MustCompile(`[0-9]+`)
	panRe        = regexp.MustCompile(`[A-Za-z]{5}[0-9]{4}[A-Za-z]`)
	emailRe      = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+`)
	upiRe        = regexp.MustCompile(`[A-Za-z0-9._]{2,}@[A-Za-z]{2,}`)
	refContextRe = regexp.MustCompile(`(?i)(?:utr|ref(?:erence)?|rrn|imps|neft|rtgs|upi|txn|trf)[\s:#/-]*$`)
)

const panEntity = "ABCFGHLJPTK"

func isAlnum(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

func isSep(s string) bool {
	return len(s) == 1 && (s[0] == ' ' || s[0] == '.' || s[0] == '-')
}

func startsWith(d, prefix string, third string) bool {
	return len(d) >= 3 && strings.HasPrefix(d, prefix) && strings.ContainsRune(third, rune(d[2]))
}

// classifyDigits mirrors classify() in shared/detect.ts for a chain of digit groups.
func classifyDigits(text string, start, end int, digits string, lens []int) *Finding {
	n := len(digits)
	var before byte
	if start > 0 {
		before = text[start-1]
	}
	from := start - 14
	if from < 0 {
		from = 0
	}
	refContext := refContextRe.MatchString(text[from:start])
	even := len(lens) == 1
	if !even {
		even = true
		for _, l := range lens[:len(lens)-1] {
			if l != 4 {
				even = false
			}
		}
	}

	switch {
	case n == 10 && digits[0] >= '6' && digits[0] <= '9':
		return &Finding{"PHONE", start, end}
	case n == 11 && digits[0] == '0' && digits[1] >= '6' && digits[1] <= '9':
		return &Finding{"PHONE", start, end}
	case n == 12:
		if before == '+' && startsWith(digits, "91", "6789") {
			return &Finding{"PHONE", start, end}
		}
		if even && aadhaarValid(digits) {
			if refContext {
				return nil // a valid-looking number right after a transaction reference
			}
			return &Finding{"AADHAAR", start, end}
		}
		if startsWith(digits, "91", "6789") {
			return &Finding{"PHONE", start, end}
		}
	case n >= 13 && n <= 19 && even:
		if luhnValid(digits) {
			return &Finding{"CARD", start, end}
		}
		if n == 16 && !refContext {
			return &Finding{"CARD", start, end}
		}
	}
	return nil
}

func digitFindings(text string) []Finding {
	groups := digitGroupRe.FindAllStringIndex(text, -1)
	var out []Finding
	for i := range groups {
		digits := ""
		var lens []int
		for j := i; j < len(groups); j++ {
			if j > i && !isSep(text[groups[j-1][1]:groups[j][0]]) {
				break
			}
			g := text[groups[j][0]:groups[j][1]]
			digits += g
			lens = append(lens, len(g))
			if len(digits) > 19 {
				break
			}
			if f := classifyDigits(text, groups[i][0], groups[j][1], digits, lens); f != nil {
				out = append(out, *f)
			}
		}
	}
	return out
}

func patternFindings(text string) []Finding {
	var out []Finding
	for _, m := range panRe.FindAllStringIndex(text, -1) {
		if m[0] > 0 && isAlnum(text[m[0]-1]) || m[1] < len(text) && isAlnum(text[m[1]]) {
			continue
		}
		s := text[m[0]:m[1]]
		upper := s == strings.ToUpper(s)
		if upper || strings.ContainsRune(panEntity, rune(strings.ToUpper(s)[3])) {
			out = append(out, Finding{"PAN", m[0], m[1]})
		}
	}
	for _, m := range emailRe.FindAllStringIndex(text, -1) {
		if m[1] < len(text) && (isAlnum(text[m[1]]) || text[m[1]] == '-') {
			continue
		}
		out = append(out, Finding{"EMAIL", m[0], m[1]})
	}
	for _, m := range upiRe.FindAllStringIndex(text, -1) {
		if m[1] < len(text) {
			next := text[m[1]]
			if isAlnum(next) {
				continue
			}
			if next == '.' && m[1]+1 < len(text) && isAlnum(text[m[1]+1]) && (text[m[1]+1] < '0' || text[m[1]+1] > '9') {
				continue // an email's domain, reported as EMAIL instead
			}
		}
		out = append(out, Finding{"UPI_ID", m[0], m[1]})
	}
	return out
}

// FindIdentifiers returns every identifier-shaped value in text.
func FindIdentifiers(text string) []Finding {
	return append(digitFindings(text), patternFindings(text)...)
}

// firewallKinds returns the distinct kinds found, for logging. Values are never returned.
func firewallKinds(fs []Finding) []string {
	seen := map[string]bool{}
	var out []string
	for _, f := range fs {
		if !seen[f.Kind] {
			seen[f.Kind] = true
			out = append(out, f.Kind)
		}
	}
	return out
}

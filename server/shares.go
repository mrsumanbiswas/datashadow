package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"net/http"
	"regexp"
	"sync"
	"time"
)

// A share is relayed, not read. The browser encrypts any exact field for the recipient
// and keeps the key in the link's # fragment, which is never sent to a server. What the
// server stores is the generalised details plus ciphertext it cannot open.

const (
	maxShares = 1000
	// One network can hold only a few shares at once, so a single script cannot push everyone
	// else's out of the store.
	maxSharesPerOwner = 20
	defaultShareTTL   = 24 * time.Hour
	maxCipher         = 65536 // letters, two per byte: about 32 KB of encrypted text, enough for exact figures for twenty years of months
	// Twenty years of months. A share may carry as many as the sender chooses; each is only a band.
	maxMonths = 240
)

// The lifetimes a share may ask for, in seconds: an hour, a day, a week.
var allowedLifetimes = map[int]bool{3600: true, 86400: true, 604800: true}

var errTooManyShares = errors.New("too many active shares from this network")

var (
	lettersRe = regexp.MustCompile(`^[a-p]+$`)
	dobBandRe = regexp.MustCompile(`^\d{4}s?$`)
	pinRe     = regexp.MustCompile(`^\d{2,4}$`)
	// A band is a number with a unit and a second one or a plus: 50k-1L, 10Cr-25Cr, 100Cr+, 0-10k.
	// A bare number is not a band, so an exact amount cannot be sent in one.
	bandRe    = regexp.MustCompile(`^(?:0|\d{1,4}(?:k|L|Cr))(?:-\d{1,4}(?:k|L|Cr)|\+)$`)
	shareIDRe = regexp.MustCompile(`^[a-p]{32}$`)
	tokenRe   = regexp.MustCompile(`^[a-p]{64}$`)
)

type shareTotal struct {
	Month    string `json:"m"`
	Spent    string `json:"spent"`
	Received string `json:"received,omitempty"`
}

type shareGeneralised struct {
	DobBand    string       `json:"dob_band,omitempty"`
	PinPrefix  string       `json:"pin_prefix,omitempty"`
	IncomeBand string       `json:"income_band,omitempty"`
	Totals     []shareTotal `json:"totals,omitempty"`
}

type derivedShare struct {
	Generalised shareGeneralised `json:"generalised"`
	Ciphertext  string           `json:"ciphertext,omitempty"`
	IV          string           `json:"iv,omitempty"`
}

func (d *derivedShare) valid() bool {
	g := d.Generalised
	if g.DobBand != "" && !dobBandRe.MatchString(g.DobBand) {
		return false
	}
	if g.PinPrefix != "" && !pinRe.MatchString(g.PinPrefix) {
		return false
	}
	if g.IncomeBand != "" && !bandRe.MatchString(g.IncomeBand) {
		return false
	}
	if len(g.Totals) > maxMonths {
		return false
	}
	for _, t := range g.Totals {
		if !monthRe.MatchString(t.Month) || !bandRe.MatchString(t.Spent) || (t.Received != "" && !bandRe.MatchString(t.Received)) {
			return false
		}
	}
	if (d.Ciphertext == "") != (d.IV == "") {
		return false
	}
	if d.Ciphertext != "" {
		if len(d.Ciphertext) > maxCipher || !lettersRe.MatchString(d.Ciphertext) || len(d.IV) != 24 || !lettersRe.MatchString(d.IV) {
			return false
		}
	}
	return true
}

// derivedShareRequest is a share plus how long it should be kept. The lifetime is not part of what
// the recipient is shown.
type derivedShareRequest struct {
	derivedShare
	TTLSeconds int `json:"ttl_seconds,omitempty"`
}

func (r derivedShareRequest) lifetime() (time.Duration, bool) {
	if r.TTLSeconds == 0 {
		return defaultShareTTL, true
	}
	if !allowedLifetimes[r.TTLSeconds] {
		return 0, false
	}
	return time.Duration(r.TTLSeconds) * time.Second, true
}

type storedShare struct {
	derivedShare
	expires  time.Time
	owner    string
	tokenSum [sha256.Size]byte
}

type shareStore struct {
	mu    sync.Mutex
	now   func() time.Time
	items map[string]*storedShare
	order []string
}

func newShareStore() *shareStore {
	return &shareStore{now: time.Now, items: map[string]*storedShare{}}
}

// randomLetters returns n bytes of randomness written as letters a-p, two per byte.
func randomLetters(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	out := make([]byte, 2*n)
	for i, v := range b {
		out[2*i] = 'a' + v>>4
		out[2*i+1] = 'a' + v&15
	}
	return string(out)
}

func newShareID() string { return randomLetters(16) }

// dropExpired removes shares past their time. The caller holds the lock.
func (s *shareStore) dropExpired() {
	now := s.now()
	kept := s.order[:0]
	for _, id := range s.order {
		it, ok := s.items[id]
		if !ok {
			continue
		}
		if now.After(it.expires) {
			delete(s.items, id)
			continue
		}
		kept = append(kept, id)
	}
	s.order = kept
}

// put stores a share for ttl and returns its id, the secret that alone can delete it (only its
// hash is kept), and when it expires.
func (s *shareStore) put(d derivedShare, ttl time.Duration, owner string) (id, token string, expires time.Time, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dropExpired()
	held := 0
	for _, it := range s.items {
		if it.owner == owner {
			held++
		}
	}
	if held >= maxSharesPerOwner {
		return "", "", time.Time{}, errTooManyShares
	}
	id = newShareID()
	token = randomLetters(32)
	expires = s.now().Add(ttl)
	s.items[id] = &storedShare{derivedShare: d, expires: expires, owner: owner, tokenSum: sha256.Sum256([]byte(token))}
	s.order = append(s.order, id)
	if len(s.order) > maxShares {
		delete(s.items, s.order[0])
		s.order = s.order[1:]
	}
	return id, token, expires, nil
}

func (s *shareStore) get(id string) (*derivedShare, time.Time, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok {
		return nil, time.Time{}, false
	}
	if s.now().After(it.expires) {
		delete(s.items, id)
		return nil, time.Time{}, false
	}
	d := it.derivedShare
	return &d, it.expires, true
}

// remove deletes a share, but only for whoever holds its secret.
func (s *shareStore) remove(id, token string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok || s.now().After(it.expires) {
		return false
	}
	sum := sha256.Sum256([]byte(token))
	if subtle.ConstantTimeCompare(sum[:], it.tokenSum[:]) != 1 {
		return false
	}
	delete(s.items, id)
	return true
}

func registerShares(mux *http.ServeMux, store *shareStore) {
	mux.HandleFunc("POST /v1/derived/share", func(w http.ResponseWriter, r *http.Request) {
		var req derivedShareRequest
		if !decode(w, r, &req) {
			return
		}
		if !req.derivedShare.valid() {
			badRequest(w, "invalid share")
			return
		}
		ttl, ok := req.lifetime()
		if !ok {
			badRequest(w, "invalid lifetime")
			return
		}
		id, token, expires, err := store.put(req.derivedShare, ttl, clientIP(r))
		if err != nil {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "you already have the most shares this network may hold; stop one or wait for it to expire"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"id": id, "delete_token": token, "expires_at": expires.UTC().Format(time.RFC3339)})
	})
	mux.HandleFunc("GET /v1/public/share/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !shareIDRe.MatchString(id) {
			badRequest(w, "invalid id")
			return
		}
		d, expires, ok := store.get(id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found or expired"})
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, struct {
			*derivedShare
			ExpiresAt string `json:"expires_at"`
		}{d, expires.UTC().Format(time.RFC3339)})
	})
	mux.HandleFunc("DELETE /v1/derived/share/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, token := r.PathValue("id"), r.Header.Get("X-Delete-Token")
		if !shareIDRe.MatchString(id) || !tokenRe.MatchString(token) {
			badRequest(w, "invalid id or token")
			return
		}
		if !store.remove(id, token) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found or expired"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

package main

import (
	"crypto/rand"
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
	shareTTL  = 24 * time.Hour
	maxCipher = 4096
)

var (
	lettersRe = regexp.MustCompile(`^[a-p]+$`)
	dobBandRe = regexp.MustCompile(`^\d{4}s?$`)
	pinRe     = regexp.MustCompile(`^\d{2,4}$`)
	bandRe    = regexp.MustCompile(`^[0-9kL+-]{1,12}$`)
	shareIDRe = regexp.MustCompile(`^[a-p]{32}$`)
)

type shareTotal struct {
	Month string `json:"m"`
	Spent string `json:"spent"`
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
	if len(g.Totals) > 12 {
		return false
	}
	for _, t := range g.Totals {
		if !monthRe.MatchString(t.Month) || !bandRe.MatchString(t.Spent) {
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

type storedShare struct {
	derivedShare
	created time.Time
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

func newShareID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	out := make([]byte, 32)
	for i, v := range b {
		out[2*i] = 'a' + v>>4
		out[2*i+1] = 'a' + v&15
	}
	return string(out)
}

func (s *shareStore) put(d derivedShare) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := newShareID()
	s.items[id] = &storedShare{derivedShare: d, created: s.now()}
	s.order = append(s.order, id)
	if len(s.order) > maxShares {
		delete(s.items, s.order[0])
		s.order = s.order[1:]
	}
	return id
}

func (s *shareStore) get(id string) (*derivedShare, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.items[id]
	if !ok {
		return nil, false
	}
	if s.now().Sub(it.created) > shareTTL {
		delete(s.items, id)
		return nil, false
	}
	d := it.derivedShare
	return &d, true
}

func registerShares(mux *http.ServeMux, store *shareStore) {
	mux.HandleFunc("POST /v1/derived/share", func(w http.ResponseWriter, r *http.Request) {
		var req derivedShare
		if !decode(w, r, &req) {
			return
		}
		if !req.valid() {
			badRequest(w, "invalid share")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"id": store.put(req)})
	})
	mux.HandleFunc("GET /v1/public/share/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !shareIDRe.MatchString(id) {
			badRequest(w, "invalid id")
			return
		}
		d, ok := store.get(id)
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found or expired"})
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, d)
	})
}

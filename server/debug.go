package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	maxEntriesPerSession = 50
	maxSessions          = 1000
	maxBodyStore         = 1 << 20 // 1 MiB stored per entry
	sessionHeader        = "X-Session"
)

// A session id is a random value the browser generates. Knowing it is the only way
// to read that session's entries, so it acts as an unguessable capability.
var sessionRe = regexp.MustCompile(`^[A-Za-z0-9-]{16,64}$`)

// Entry is one request exactly as the server received it.
type Entry struct {
	ID        int       `json:"id"`
	Time      time.Time `json:"time"`
	Method    string    `json:"method"`
	Path      string    `json:"path"`
	Bytes     int       `json:"bytes"`
	Truncated bool      `json:"truncated"`
	// Verdict is the firewall's answer: ACCEPTED, REJECTED, or NO_FIREWALL for the
	// naive endpoints, which have none by design. Findings lists kinds, never values.
	Verdict  string          `json:"verdict"`
	Findings []string        `json:"findings,omitempty"`
	Body     json.RawMessage `json:"body"`
}

type subscriber struct {
	session string
	ch      chan Entry
}

// Recorder keeps the most recent requests of each session and fans them out to that
// session's live subscribers. The web app's Inspector reads it to show the
// server-received view. One visitor can never read another visitor's requests.
type Recorder struct {
	mu     sync.Mutex
	nextID int
	bySess map[string][]Entry
	order  []string // sessions, oldest first, for eviction
	subs   map[*subscriber]struct{}
}

func NewRecorder() *Recorder {
	return &Recorder{nextID: 1, bySess: map[string][]Entry{}, subs: map[*subscriber]struct{}{}}
}

func (r *Recorder) add(session string, e Entry) Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	e.ID = r.nextID
	r.nextID++
	if _, ok := r.bySess[session]; !ok {
		r.order = append(r.order, session)
		if len(r.order) > maxSessions {
			delete(r.bySess, r.order[0])
			r.order = r.order[1:]
		}
	}
	list := append(r.bySess[session], e)
	if len(list) > maxEntriesPerSession {
		list = list[len(list)-maxEntriesPerSession:]
	}
	r.bySess[session] = list
	for s := range r.subs {
		if s.session != session {
			continue
		}
		select {
		case s.ch <- e:
		default: // slow subscriber, drop rather than block requests
		}
	}
	return e
}

func (r *Recorder) Entries(session string) []Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	src := r.bySess[session]
	out := make([]Entry, len(src))
	copy(out, src)
	return out
}

func (r *Recorder) subscribe(session string) *subscriber {
	s := &subscriber{session: session, ch: make(chan Entry, 16)}
	r.mu.Lock()
	r.subs[s] = struct{}{}
	r.mu.Unlock()
	return s
}

func (r *Recorder) unsubscribe(s *subscriber) {
	r.mu.Lock()
	delete(r.subs, s)
	r.mu.Unlock()
}

// firewallVerdict applies the privacy firewall to derived endpoints only.
func firewallVerdict(path, body string) (string, []string) {
	if !strings.HasPrefix(path, "/v1/derived/") {
		return "NO_FIREWALL", nil
	}
	if kinds := firewallKinds(FindIdentifiers(body)); len(kinds) > 0 {
		return "REJECTED", kinds
	}
	return "ACCEPTED", nil
}

// Middleware runs the firewall on derived endpoints and records the body of each POST
// that carries a valid session header. Requests without a session are still checked by
// the firewall, but are not recorded.
func (r *Recorder) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodPost || req.Body == nil {
			next.ServeHTTP(w, req)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, maxRequestBytes))
		if err != nil {
			http.Error(w, "request too large or unreadable", http.StatusRequestEntityTooLarge)
			return
		}
		req.Body = io.NopCloser(bytes.NewReader(body))
		verdict, kinds := firewallVerdict(req.URL.Path, string(body))

		if session := req.Header.Get(sessionHeader); sessionRe.MatchString(session) {
			e := Entry{Time: time.Now().UTC(), Method: req.Method, Path: req.URL.Path, Bytes: len(body), Verdict: verdict, Findings: kinds}
			switch {
			case len(body) > maxBodyStore:
				e.Truncated, e.Body = true, json.RawMessage("null")
			case json.Valid(body):
				e.Body = json.RawMessage(body)
			default:
				quoted, _ := json.Marshal(string(body))
				e.Body = json.RawMessage(quoted)
			}
			r.add(session, e)
		}
		if verdict == "REJECTED" {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"error":    "the request still contains identifiers and was not processed",
				"findings": kinds,
			})
			return
		}
		next.ServeHTTP(w, req)
	})
}

func sessionFrom(w http.ResponseWriter, req *http.Request) (string, bool) {
	s := req.URL.Query().Get("session")
	if !sessionRe.MatchString(s) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a valid session is required"})
		return "", false
	}
	return s, true
}

func (r *Recorder) handleEntries(w http.ResponseWriter, req *http.Request) {
	session, ok := sessionFrom(w, req)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, r.Entries(session))
}

func (r *Recorder) handleStream(w http.ResponseWriter, req *http.Request) {
	session, ok := sessionFrom(w, req)
	if !ok {
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	sub := r.subscribe(session)
	defer r.unsubscribe(sub)
	fmt.Fprint(w, ": connected\n\n")
	flusher.Flush()
	for {
		select {
		case <-req.Context().Done():
			return
		case e := <-sub.ch:
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
	}
}

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

const (
	maxEntries   = 200
	maxBodyStore = 1 << 20 // 1 MiB stored per entry
)

// Entry is one request exactly as the server received it.
type Entry struct {
	ID        int             `json:"id"`
	Time      time.Time       `json:"time"`
	Method    string          `json:"method"`
	Path      string          `json:"path"`
	Bytes     int             `json:"bytes"`
	Truncated bool            `json:"truncated"`
	Body      json.RawMessage `json:"body"`
}

// Recorder keeps the most recent requests and fans them out to live subscribers.
// The web app's Inspector reads it to show the server-received view.
type Recorder struct {
	mu      sync.Mutex
	nextID  int
	entries []Entry
	subs    map[chan Entry]struct{}
}

func NewRecorder() *Recorder {
	return &Recorder{nextID: 1, subs: map[chan Entry]struct{}{}}
}

func (r *Recorder) add(e Entry) Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	e.ID = r.nextID
	r.nextID++
	r.entries = append(r.entries, e)
	if len(r.entries) > maxEntries {
		r.entries = r.entries[len(r.entries)-maxEntries:]
	}
	for ch := range r.subs {
		select {
		case ch <- e:
		default: // slow subscriber, drop rather than block requests
		}
	}
	return e
}

func (r *Recorder) Entries() []Entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]Entry, len(r.entries))
	copy(out, r.entries)
	return out
}

func (r *Recorder) subscribe() chan Entry {
	ch := make(chan Entry, 16)
	r.mu.Lock()
	r.subs[ch] = struct{}{}
	r.mu.Unlock()
	return ch
}

func (r *Recorder) unsubscribe(ch chan Entry) {
	r.mu.Lock()
	delete(r.subs, ch)
	r.mu.Unlock()
}

// Middleware records the body of every request that passes through it.
func (r *Recorder) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodPost || req.Body == nil {
			next.ServeHTTP(w, req)
			return
		}
		body, err := io.ReadAll(req.Body)
		if err != nil {
			http.Error(w, "request too large or unreadable", http.StatusRequestEntityTooLarge)
			return
		}
		req.Body = io.NopCloser(bytes.NewReader(body))
		e := Entry{Time: time.Now().UTC(), Method: req.Method, Path: req.URL.Path, Bytes: len(body)}
		switch {
		case len(body) > maxBodyStore:
			e.Truncated, e.Body = true, json.RawMessage("null")
		case json.Valid(body):
			e.Body = json.RawMessage(body)
		default:
			quoted, _ := json.Marshal(string(body))
			e.Body = json.RawMessage(quoted)
		}
		r.add(e)
		next.ServeHTTP(w, req)
	})
}

func (r *Recorder) handleEntries(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, r.Entries())
}

func (r *Recorder) handleStream(w http.ResponseWriter, req *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	ch := r.subscribe()
	defer r.unsubscribe(ch)
	fmt.Fprint(w, ": connected\n\n")
	flusher.Flush()
	for {
		select {
		case <-req.Context().Done():
			return
		case e := <-ch:
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
	}
}

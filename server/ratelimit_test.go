package main

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestBucketAllowsABurstThenRefills(t *testing.T) {
	l := newLimiter(60, 5) // one a second, bursts of five
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	l.now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		if ok, _ := l.allow("a"); !ok {
			t.Fatalf("call %d of the burst refused", i)
		}
	}
	ok, wait := l.allow("a")
	if ok || wait <= 0 || wait > 2*time.Second {
		t.Fatalf("sixth call: ok=%v wait=%v", ok, wait)
	}
	if ok, _ := l.allow("b"); !ok {
		t.Fatal("another address should have its own bucket")
	}
	now = now.Add(3 * time.Second)
	for i := 0; i < 3; i++ {
		if ok, _ := l.allow("a"); !ok {
			t.Fatalf("refilled call %d refused", i)
		}
	}
	if ok, _ := l.allow("a"); ok {
		t.Fatal("only three tokens should have refilled")
	}
}

func TestTheTableDoesNotGrowWithoutBound(t *testing.T) {
	l := newLimiter(60, 5)
	l.maxLen = 100
	for i := 0; i < 1000; i++ {
		l.allow("addr-" + strconv.Itoa(i))
	}
	if len(l.m) > l.maxLen {
		t.Fatalf("table holds %d entries", len(l.m))
	}
}

func TestClientIPOnlyBelievesTheTunnelHeaderFromThisMachine(t *testing.T) {
	cases := []struct {
		name, remote, header, want string
	}{
		{"local tunnel passes the real address", "127.0.0.1:5555", "203.0.113.9", "203.0.113.9"},
		{"local with no header", "127.0.0.1:5555", "", "127.0.0.1"},
		{"local with junk header", "127.0.0.1:5555", "not-an-ip", "127.0.0.1"},
		{"a stranger cannot pick their own address", "198.51.100.7:4444", "203.0.113.9", "198.51.100.7"},
		{"ipv6 callers count by their /64", "[::1]:5555", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2::"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodGet, "/v1/x", nil)
		r.RemoteAddr = c.remote
		if c.header != "" {
			r.Header.Set("CF-Connecting-IP", c.header)
		}
		if got := clientIP(r); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestMiddlewareRefusesWithRetryAfterAndLeavesHealthAlone(t *testing.T) {
	l := limits{general: newLimiter(60, 3), shares: newLimiter(1, 1)}
	h := l.middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	call := func(method, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		r.RemoteAddr = "198.51.100.7:1"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for i := 0; i < 3; i++ {
		if w := call(http.MethodGet, "/v1/public/cohort"); w.Code != http.StatusOK {
			t.Fatalf("call %d: %d", i, w.Code)
		}
	}
	w := call(http.MethodGet, "/v1/public/cohort")
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("over the limit: %d, Retry-After %q", w.Code, w.Header().Get("Retry-After"))
	}
	if w := call(http.MethodGet, "/healthz"); w.Code != http.StatusOK {
		t.Fatalf("health checks must never be limited: %d", w.Code)
	}
	if w := call(http.MethodOptions, "/v1/public/cohort"); w.Code != http.StatusOK {
		t.Fatalf("preflights must not be limited: %d", w.Code)
	}
}

func TestCreatingSharesHasItsOwnSlowerLimit(t *testing.T) {
	l := limits{general: newLimiter(6000, 1000), shares: newLimiter(1, 2)}
	h := l.middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	post := func() int {
		r := httptest.NewRequest(http.MethodPost, "/v1/derived/share", nil)
		r.RemoteAddr = "198.51.100.7:1"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if post() != http.StatusOK || post() != http.StatusOK {
		t.Fatal("the first two shares should pass")
	}
	if post() != http.StatusTooManyRequests {
		t.Fatal("the third share in a burst should be refused")
	}
	r := httptest.NewRequest(http.MethodGet, "/v1/public/cohort", nil)
	r.RemoteAddr = "198.51.100.7:1"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatal("reading must stay open while share creation is limited")
	}
}

package main

import (
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The server holds no accounts, so abuse is limited by network address instead: a token bucket
// per address on every API call, and a slower one on creating shares.

type bucket struct {
	tokens float64
	last   time.Time
}

type limiter struct {
	mu     sync.Mutex
	now    func() time.Time
	rate   float64 // tokens added per second
	burst  float64
	m      map[string]*bucket
	maxLen int
}

func newLimiter(perMinute, burst float64) *limiter {
	return &limiter{now: time.Now, rate: perMinute / 60, burst: burst, m: map[string]*bucket{}, maxLen: 50000}
}

// allow takes one token for key. When there is none it says how long until there is one.
func (l *limiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.m) >= l.maxLen {
		for k, b := range l.m {
			if now.Sub(b.last) > 10*time.Minute {
				delete(l.m, k)
			}
		}
		if len(l.m) >= l.maxLen {
			l.m = map[string]*bucket{} // under a flood of addresses, forget rather than grow
		}
	}
	b, ok := l.m[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.m[key] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * l.rate
	if b.tokens > l.burst {
		b.tokens = l.burst
	}
	b.last = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration((1 - b.tokens) / l.rate * float64(time.Second))
	return false, wait
}

// clientIP is who is calling. The tunnel runs on this machine and puts the real address in
// CF-Connecting-IP, so that header is believed only when the connection itself is local;
// anyone else could write whatever they like in it. IPv6 callers count by their /64.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip != nil && ip.IsLoopback() {
		if cf := net.ParseIP(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); cf != nil {
			ip = cf
		}
	}
	if ip == nil {
		return host
	}
	if ip.To4() == nil {
		return ip.Mask(net.CIDRMask(64, 128)).String()
	}
	return ip.String()
}

type limits struct {
	general *limiter
	shares  *limiter
}

func envNumber(name string, def float64) float64 {
	if v, err := strconv.ParseFloat(os.Getenv(name), 64); err == nil && v > 0 {
		return v
	}
	return def
}

// limitsFromEnv: 240 calls a minute (bursts of 120) and 30 new shares an hour per address. A
// group on one shared network (a campus, say) must still be able to use it together.
func limitsFromEnv() limits {
	return limits{
		general: newLimiter(envNumber("RATE_PER_MIN", 240), envNumber("RATE_BURST", 120)),
		shares:  newLimiter(envNumber("SHARES_PER_HOUR", 30)/60, envNumber("SHARES_PER_HOUR", 30)),
	}
}

func tooMany(w http.ResponseWriter, wait time.Duration, msg string) {
	secs := int(wait.Seconds()) + 1
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": msg})
}

func (l limits) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/v1/") || r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}
		ip := clientIP(r)
		if ok, wait := l.general.allow(ip); !ok {
			tooMany(w, wait, "too many requests from this network, slow down")
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/v1/derived/share" {
			if ok, wait := l.shares.allow(ip); !ok {
				tooMany(w, wait, "too many new shares from this network, try again later")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

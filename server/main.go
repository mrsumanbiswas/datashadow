package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"time"
)

// healthcheck probes the local server and returns a process exit code. The runtime
// image has no shell or curl, so the binary checks itself: `server -healthcheck`.
func healthcheck(port string) int {
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return 1
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

const maxRequestBytes = 8 << 20 // 8 MiB

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return false
	}
	return true
}

func cors(origin string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Session, X-Delete-Token")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func newMux(rec *Recorder) http.Handler {
	cohort, err := loadCohort()
	if err != nil {
		log.Fatalf("cohort data: %v", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /v1/debug/entries", rec.handleEntries)
	mux.HandleFunc("GET /v1/debug/stream", rec.handleStream)
	registerNaive(mux, cohort)
	registerDerived(mux, cohort)
	registerPublic(mux)
	registerReference(mux)
	registerShares(mux, newShareStore())
	return rec.Middleware(mux)
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		os.Exit(healthcheck(port))
	}
	origin := os.Getenv("ALLOW_ORIGIN")
	if origin == "" {
		origin = "*"
	}
	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           cors(origin, limitsFromEnv().middleware(newMux(NewRecorder()))),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("listening on %s", srv.Addr)
	log.Fatal(srv.ListenAndServe())
}

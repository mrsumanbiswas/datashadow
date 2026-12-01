package main

import (
	_ "embed"
	"net/http"
)

// reference.json is a public table of quasi-identifiers with no names or ids. Clients
// count how many entries match their generalised details before sharing them.
//
//go:embed reference.json
var referenceJSON []byte

func registerReference(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/public/reference", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		_, _ = w.Write(referenceJSON)
	})
}

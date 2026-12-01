package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type vectors struct {
	Flag []struct {
		Name string `json:"name"`
		Text string `json:"text"`
		Kind string `json:"kind"`
	} `json:"flag"`
	Pass []struct {
		Name string `json:"name"`
		Text string `json:"text"`
	} `json:"pass"`
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile("../shared/identifier-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Flag) == 0 || len(v.Pass) == 0 {
		t.Fatal("no vectors loaded")
	}
	return v
}

func TestSharedVectorsFlag(t *testing.T) {
	for _, c := range loadVectors(t).Flag {
		kinds := firewallKinds(FindIdentifiers(c.Text))
		found := false
		for _, k := range kinds {
			if k == c.Kind {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: %q should be flagged as %s, got %v", c.Name, c.Text, c.Kind, kinds)
		}
	}
}

func TestSharedVectorsPass(t *testing.T) {
	for _, c := range loadVectors(t).Pass {
		if got := FindIdentifiers(c.Text); len(got) != 0 {
			t.Errorf("%s: %q should pass, got %v", c.Name, c.Text, firewallKinds(got))
		}
	}
}

func TestChecksums(t *testing.T) {
	if !verhoeffValid("2363") || verhoeffValid("2364") {
		t.Fatal("verhoeff known vector")
	}
	if !luhnValid("4539578763621486") || luhnValid("4539578763621487") {
		t.Fatal("luhn known vector")
	}
	if !aadhaarValid("234567890124") || aadhaarValid("034567890124") || aadhaarValid("23456789012") {
		t.Fatal("aadhaar rules")
	}
}

func TestFindingsNeverCarryTheValue(t *testing.T) {
	b, _ := json.Marshal(FindIdentifiers("call 9876543210"))
	if strings.Contains(string(b), "9876543210") {
		t.Fatalf("a finding leaked the value: %s", b)
	}
}

func TestOwnPlaceholdersAndTokensNeverTripTheFirewall(t *testing.T) {
	for _, s := range []string{
		"[PHONE_1] [PAN_1] [UPI_ID_2] [PERSON_12] [EMAIL_1] [CARD_1] [AADHAAR_1]",
		"tok_abcdefghij tok_mnpqrstuvw",
		"2k-5k 5k-10k 1L+ 250-500",
	} {
		if got := FindIdentifiers(s); len(got) != 0 {
			t.Errorf("%q tripped the firewall: %v", s, firewallKinds(got))
		}
	}
}

package main

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"
)

func TestProbeSeparation(t *testing.T) {
	id := strings.Repeat("a", 32)
	approved := fmt.Sprintf("%x", sha256.Sum256([]byte(id)))
	prod := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Repeat("b", 32))))
	if err := checkIdentity(strings.ToUpper(id), approved, prod); err != nil {
		t.Fatal(err)
	}
	for _, c := range [][3]string{{id, approved, approved}, {id, prod, approved}, {id, approved, ""}, {id, "", prod}, {id + " ", approved, prod}, {"", approved, prod}} {
		if err := checkIdentity(c[0], c[1], c[2]); err == nil {
			t.Fatal("unsafe probe identity accepted")
		}
	}
}

func TestProbeCheckOnlyNeverFallsThrough(t *testing.T) {
	for _, arg := range []string{"--check-identity", "--typo"} {
		t.Setenv("PROBE_EPIC_ACCOUNT_ID", "")
		if err := dispatch([]string{arg}); err == nil || strings.Contains(err.Error(), "authorization required") {
			t.Fatal("offline check reached the live path")
		}
	}
}

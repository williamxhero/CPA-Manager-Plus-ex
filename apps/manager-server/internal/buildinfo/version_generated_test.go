package buildinfo

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// fork-requirement: CPAMP-01
func TestCompiledVersionMatchesFile(t *testing.T) {
	// Go runs package tests from apps/manager-server/internal/buildinfo.
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "VERSION"))
	if err != nil {
		t.Fatal(err)
	}
	if want := strings.TrimSpace(string(raw)); Version != want {
		t.Fatalf("compiled version = %q, VERSION = %q; run the Hub version tool", Version, want)
	}
}

// The fork ships {source}+{ex}.
func TestGeneratedVersionShape(t *testing.T) {
	parts := strings.Split(generatedVersion, "+")
	if len(parts) != 2 {
		t.Fatalf("generatedVersion = %q, want {source}+{ex}", generatedVersion)
	}
	for _, part := range parts {
		if !isSemverTriple(part) {
			t.Fatalf("generatedVersion = %q, part %q is not major.minor.patch", generatedVersion, part)
		}
	}
}

func isSemverTriple(value string) bool {
	segments := strings.Split(value, ".")
	if len(segments) != 3 {
		return false
	}
	for _, segment := range segments {
		if segment == "" || strings.HasPrefix(segment, "-") || (len(segment) > 1 && segment[0] == '0') {
			return false
		}
		if _, err := strconv.Atoi(segment); err != nil {
			return false
		}
	}
	return true
}

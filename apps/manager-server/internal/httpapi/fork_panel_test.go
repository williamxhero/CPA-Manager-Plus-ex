package httpapi

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

// fork-requirement: CPAMP-02
func TestEmbeddedPanelServesCurrentForkBuild(t *testing.T) {
	cfg := testutil.NewConfig(t)
	cfg.PanelPath = ""
	db := testutil.NewStore(t, cfg)
	server := New(cfg, db, collector.NewManager(cfg, db))
	response := testutil.Request(t, server.Handler(), http.MethodGet, "/management.html", "", "")
	if response.Code != http.StatusOK {
		t.Fatalf("GET /management.html returned %d", response.Code)
	}
	// Use the shipped module, not the HTML title, an icon, or a comment elsewhere
	// in the page. Match stable version/feature markers, not minifier output bytes.
	module := regexp.MustCompile(`(?s)<script\b[^>]*\btype="module"[^>]*>(.*?)</script>`).
		FindStringSubmatch(response.Body.String())
	if len(module) != 2 || strings.TrimSpace(module[1]) == "" {
		t.Fatal("served panel has no inlined Web module")
	}
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "VERSION"))
	if err != nil {
		t.Fatal(err)
	}
	version := strings.TrimSpace(string(raw))
	if version == "" || !(strings.Contains(module[1], `"`+version+`"`) ||
		strings.Contains(module[1], "'"+version+"'") || strings.Contains(module[1], "`"+version+"`")) {
		t.Errorf("served Web module does not carry VERSION %q; rebuild with VERSION set", version)
	}
	for _, marker := range []string{"/plan-credentials", "/v0/management/provider-key-aliases", "/usage-service/credential-quota"} {
		if !strings.Contains(module[1], marker) {
			t.Errorf("served Web module lacks fork route marker %q", marker)
		}
	}
}

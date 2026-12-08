package qwenconsolelogin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/app"
	adminauthsvc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/adminauth"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestQwenConsoleLoginRequiresAdminAndStartsOnce(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("console login launch is Windows-only")
	}
	dir := t.TempDir()
	bl := filepath.Join(dir, "bl.cmd")
	if err := os.WriteFile(bl, []byte("@echo off\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	quoted, _ := json.Marshal(bl)
	if err := os.WriteFile(filepath.Join(dir, "refresh.config.json"), []byte(`{"blPath":`+string(quoted)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}

	cfg := testutil.NewConfig(t)
	st := testutil.NewStore(t, cfg)
	var starts int
	handler := &Handler{
		App: &app.Context{
			Config:           cfg,
			Store:            st,
			AdminAuthService: adminauthsvc.New(cfg, st),
		},
		deployDir: dir,
		now:       func() time.Time { return time.Unix(1_700_000_000, 0) },
		start: func(path, site string) (int, error) {
			starts++
			if path != bl {
				t.Fatalf("bl path = %q, want %q", path, bl)
			}
			if site != "domestic" {
				t.Fatalf("site = %q", site)
			}
			return 4242, nil
		},
	}

	unauthorized := httptest.NewRecorder()
	handler.Handle(unauthorized, httptest.NewRequest(http.MethodPost, routePath, nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", unauthorized.Code)
	}

	first := testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodPost, routePath, `{}`, testutil.AdminKey)
	if first.Code != http.StatusOK {
		t.Fatalf("first status = %d body=%s", first.Code, first.Body.String())
	}
	var got startResponse
	if err := json.Unmarshal(first.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Started || got.AlreadyOpen || got.PID != 4242 || starts != 1 {
		t.Fatalf("first response = %#v starts=%d", got, starts)
	}

	second := testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodPost, routePath, `{}`, testutil.AdminKey)
	if err := json.Unmarshal(second.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Started || !got.AlreadyOpen || got.PID != 4242 || starts != 1 {
		t.Fatalf("cooldown response = %#v starts=%d", got, starts)
	}
}

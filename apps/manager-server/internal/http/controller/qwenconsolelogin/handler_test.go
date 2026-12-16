package qwenconsolelogin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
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
	cfg := testutil.NewConfig(t)
	st := testutil.NewStore(t, cfg)
	var starts int
	handler := &Handler{
		App: &app.Context{
			Config:           cfg,
			Store:            st,
			AdminAuthService: adminauthsvc.New(cfg, st),
		},
		now: func() time.Time { return time.Unix(1_700_000_000, 0) },
		start: func(_ context.Context, site string) error {
			starts++
			if site != "domestic" {
				t.Fatalf("site = %q", site)
			}
			if starts == 1 {
				return errors.New("task unavailable")
			}
			return nil
		},
	}

	unavailable := testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodPost, routePath, `{}`, testutil.AdminKey)
	if unavailable.Code != http.StatusFailedDependency {
		t.Fatalf("unavailable status = %d", unavailable.Code)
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
	if !got.Started || got.AlreadyOpen || starts != 2 {
		t.Fatalf("first response = %#v starts=%d", got, starts)
	}

	second := testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodPost, routePath, `{}`, testutil.AdminKey)
	if err := json.Unmarshal(second.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Started || !got.AlreadyOpen || starts != 2 {
		t.Fatalf("cooldown response = %#v starts=%d", got, starts)
	}
}

func TestCloudLoginAndAccountStatus(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows tasks only")
	}
	cfg := testutil.NewConfig(t)
	st := testutil.NewStore(t, cfg)
	handler := &Handler{App: &app.Context{Config: cfg, Store: st, AdminAuthService: adminauthsvc.New(cfg, st)}, start: func(_ context.Context, site string) error {
		if site != "qwencloud" {
			t.Fatalf("unexpected site %s", site)
		}
		return nil
	}}
	call := func() string {
		return testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodGet, routePath+"?consoleSite=qwencloud", "", testutil.AdminKey).Body.String()
	}
	if !strings.Contains(call(), "idle") {
		t.Fatal("expected idle")
	}
	r := testutil.Request(t, http.HandlerFunc(handler.Handle), http.MethodPost, routePath, `{"consoleSite":"qwencloud"}`, testutil.AdminKey)
	if r.Code != 200 || !strings.Contains(call(), "pending") {
		t.Fatal("expected pending")
	}
	if err := os.WriteFile(filepath.Join(cfg.DataDir, "qwencloud-account.json"), []byte(`{"schemaVersion":1,"source":"qianwen_cli","scope":"account","status":"success","observedAtMs":4200000000000,"windows":[{"name":"monthly","remaining":317}],"private":"omit"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if body := call(); !strings.Contains(body, "317") || strings.Contains(body, "omit") {
		t.Fatal(body)
	}
	primary := filepath.Join(cfg.DataDir, "qwencloud-account.json")
	last := filepath.Join(cfg.DataDir, "qwencloud-account-last-success.json")
	if err := os.Rename(primary, last); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"pending", "error", "no_plan"} {
		if err := os.WriteFile(primary, []byte(`{"schemaVersion":1,"source":"qianwen_cli","scope":"account","status":"`+state+`","observedAtMs":4200000000001,"windows":[{"remaining":999}]}`), 0600); err != nil {
			t.Fatal(err)
		}
		body := call()
		if strings.Contains(body, "317") != (state != "no_plan") || strings.Contains(body, "999") || strings.Contains(body, "omit") {
			t.Fatal(body)
		}
	}

	if err := os.WriteFile(primary, []byte(`{"schemaVersion":1,"source":"qianwen_cli","scope":"account","status":"pending","cacheGeneration":"new-profile","observedAtMs":4200000000002}`), 0600); err != nil {
		t.Fatal(err)
	}
	if body := call(); strings.Contains(body, "317") || strings.Contains(body, "new-profile") {
		t.Fatal(body)
	}

}

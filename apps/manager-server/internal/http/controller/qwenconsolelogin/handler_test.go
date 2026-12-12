package qwenconsolelogin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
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

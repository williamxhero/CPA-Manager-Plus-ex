package listpagesizes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/app"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	adminauthsvc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/adminauth"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestHandlerRoundTrip(t *testing.T) {
	cfg := testutil.NewConfig(t)
	db := testutil.NewStore(t, cfg)
	testutil.EnsureAdminCredential(t, db)
	handler := &Handler{App: &app.Context{
		Config:           cfg,
		Store:            db,
		AdminAuthService: adminauthsvc.New(cfg, db),
	}}

	getEmpty := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/usage-service/list-page-sizes", nil)
	req.Header.Set("Authorization", "Bearer "+testutil.AdminKey)
	handler.Handle(getEmpty, req)
	if getEmpty.Code != http.StatusOK {
		t.Fatalf("get empty status=%d body=%s", getEmpty.Code, getEmpty.Body.String())
	}

	put := httptest.NewRecorder()
	req = httptest.NewRequest(
		http.MethodPut,
		"/usage-service/list-page-sizes",
		strings.NewReader(`{"sizes":{"monitoring.realtime":50,"accounts":20,"bad id":10}}`),
	)
	req.Header.Set("Authorization", "Bearer "+testutil.AdminKey)
	req.Header.Set("Content-Type", "application/json")
	handler.Handle(put, req)
	if put.Code != http.StatusOK {
		t.Fatalf("put status=%d body=%s", put.Code, put.Body.String())
	}
	var saved setting.ListPageSizes
	if err := json.Unmarshal(put.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Sizes["monitoring.realtime"] != 50 || saved.Sizes["accounts"] != 20 || len(saved.Sizes) != 2 {
		t.Fatalf("saved=%+v", saved)
	}

	loaded, err := db.LoadListPageSizes(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Sizes["monitoring.realtime"] != 50 || loaded.Sizes["accounts"] != 20 || len(loaded.Sizes) != 2 {
		t.Fatalf("loaded=%+v", loaded)
	}
}

package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestListPageSizesRoundTrip(t *testing.T) {
	cfg := testutil.NewConfig(t)
	db := testutil.NewStore(t, cfg)
	testutil.EnsureAdminCredential(t, db)
	h := New(cfg, db, collector.NewManager(cfg, db)).Handler()
	const path = "/usage-service/list-page-sizes"

	getEmpty := testutil.Request(t, h, http.MethodGet, path, "", testutil.AdminKey)
	testutil.RequireStatus(t, getEmpty, http.StatusOK)
	var empty setting.ListPageSizes
	if err := json.Unmarshal(getEmpty.Body.Bytes(), &empty); err != nil || len(empty.Sizes) != 0 {
		t.Fatalf("empty=%s err=%v", getEmpty.Body.String(), err)
	}

	put := testutil.Request(
		t,
		h,
		http.MethodPut,
		path,
		`{"sizes":{"monitoring.realtime":50,"accounts":20,"bad id":10}}`,
		testutil.AdminKey,
	)
	testutil.RequireStatus(t, put, http.StatusOK)
	var saved setting.ListPageSizes
	if err := json.Unmarshal(put.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Sizes["monitoring.realtime"] != 50 || saved.Sizes["accounts"] != 20 || len(saved.Sizes) != 2 {
		t.Fatalf("saved=%+v", saved)
	}

	get := testutil.Request(t, h, http.MethodGet, path, "", testutil.AdminKey)
	testutil.RequireStatus(t, get, http.StatusOK)
	var loaded setting.ListPageSizes
	if err := json.Unmarshal(get.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if loaded.Sizes["monitoring.realtime"] != 50 || loaded.Sizes["accounts"] != 20 || len(loaded.Sizes) != 2 {
		t.Fatalf("loaded=%+v", loaded)
	}
}

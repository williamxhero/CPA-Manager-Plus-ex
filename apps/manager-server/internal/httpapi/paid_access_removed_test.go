// fork-requirement: CPAMP-10
// fork-requirement: CPAMP-11
// fork-requirement: CPAMP-13

package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/security"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestPaidAccessRoutesRemoved(t *testing.T) {
	cfg := testutil.NewConfig(t)
	protector, _ := security.NewProtector([]byte("0123456789abcdef0123456789abcdef"))
	db, err := store.Open(cfg.DBPath, protector)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	testutil.EnsureAdminCredential(t, db)
	h := New(cfg, db, collector.NewManager(cfg, db)).Handler()
	rr := testutil.Request(t, h, "POST", "/usage-service/full-refresh", `{"purpose":"manual","source":{"kind":"official_balance","official":{}}}`, testutil.AdminKey)
	testutil.RequireStatus(t, rr, http.StatusBadRequest)
	for _, path := range []string{"/usage-service/official-balance", "/usage-service/official-balance/match", "/usage-service/official-balance/web-enrollment", "/usage-service/provider-gate", "/usage-service/provider-policy", "/usage-service/provider-policy/recover", "/usage-service/provider-policy/migration"} {
		for _, method := range []string{"GET", "PUT", "POST", "DELETE"} {
			t.Run(method+path, func(t *testing.T) {
				testutil.RequireStatus(t, testutil.Request(t, h, method, path, "", testutil.AdminKey), http.StatusNotFound)
			})
		}
	}
}

func TestPaidAccessRuntimeControlsPreserveInertBalance(t *testing.T) {
	ctx := context.Background()
	cfg := testutil.NewConfig(t)
	db := testutil.NewStore(t, cfg)
	testutil.EnsureAdminCredential(t, db)
	key := "openai:068a7783-00cf-40e3-a900-ced04834afbe"
	controls := setting.DefaultRuntimeControls()
	controls.BalanceTexts[key] = "USD 12"
	if err := db.SaveRuntimeControls(ctx, controls); err != nil {
		t.Fatal(err)
	}
	h := New(cfg, db, collector.NewManager(cfg, db)).Handler()
	const path = "/usage-service/runtime-controls"
	for _, method := range []string{"GET", "PUT"} {
		rr := testutil.Request(t, h, method, path, `{"quotaRefreshIntervalMs":600000,"balanceTexts":{"`+key+`":"USD 0"}}`, testutil.AdminKey)
		testutil.RequireStatus(t, rr, http.StatusOK)
		if strings.Contains(rr.Body.String(), "balanceTexts") {
			t.Fatal("retired balance leaked in runtime controls")
		}
	}
	saved, err := db.LoadRuntimeControls(ctx)
	if err != nil || saved.QuotaRefreshIntervalMs != 600000 || saved.BalanceTexts[key] != "USD 12" {
		t.Fatalf("controls=%+v err=%v", saved, err)
	}
}

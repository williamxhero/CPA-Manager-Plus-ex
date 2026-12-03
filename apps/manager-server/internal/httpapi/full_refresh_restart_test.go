// fork-requirement: CPAMP-11

package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	fr "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/fullrefresh"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestFullRefreshNativeScheduleSurvivesSQLiteReopen(t *testing.T) {
	var queries atomic.Int32
	server, _ := sourceViewContractServer(t, sourceViewContractCase{
		gates: func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/v8/management/inference-gates" {
				t.Errorf("scheduler attempted an unexpected gate request: %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_, _ = w.Write([]byte(`{"version":1,"ready":true,"scope":{` + testScopeJSON + `},"quotaRechecks":[]}`))
		},
		query: func(w http.ResponseWriter, r *http.Request) {
			var q cq.Query
			if json.NewDecoder(r.Body).Decode(&q) != nil || q.AuthIndex != "0123456789abcdef" || q.SourceID != "source-view-id" {
				t.Error("periodic quota query did not target the issued native credential")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			queries.Add(1)
			now := time.Now()
			_ = json.NewEncoder(w).Encode(cq.CoreObservation{
				Binding: q.Binding, SourceVersion: q.SourceVersion, ProtocolVersion: 1, Protocol: "codex-oauth-wham",
				QueryStatus: "success", TimestampProvenance: "upstream_http_date", AccountProvenance: "selected_oauth_account",
				ObservedAtMS: now.Add(-time.Second).UnixMilli(), ReceivedAtMS: now.UnixMilli(),
				Windows: []cq.Window{{Name: "primary", UsedPercent: 25, RemainingFraction: .75, SourceStatus: "allowed", ResetAt: now.Add(time.Hour).Format(time.RFC3339Nano), LimitWindowSeconds: 18000}},
			})
		}})
	const path = "/usage-service/full-refresh"
	read := func(h http.Handler, suffix string, dst any) {
		t.Helper()
		rr := testutil.Request(t, h, http.MethodGet, path+suffix, "", testutil.AdminKey)
		testutil.RequireStatus(t, rr, http.StatusOK)
		testutil.DecodeJSON(t, rr, dst)
	}
	waitForInventory := func(h http.Handler, ready func(fr.Inventory) bool) fr.Inventory {
		t.Helper()
		var inv fr.Inventory
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			inv = fr.Inventory{}
			read(h, "", &inv)
			if ready(inv) {
				return inv
			}
		}
		t.Fatalf("native scheduler did not publish expected inventory: %+v", inv)
		return fr.Inventory{}
	}
	start := func(server *Server, db *store.Store, clock *refreshClock) (http.Handler, func()) {
		t.Helper()
		app := server.AppContext()
		app.FullRefreshService = fr.New(db, app.ResourceCapabilityService, nil, app.CredentialQuotaService, fr.WithBudget(app.ManagementQueryBudget), fr.WithClock(clock))
		h := server.Handler()
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- app.FullRefreshService.Run(ctx) }()
		stop := sync.OnceFunc(func() {
			cancel()
			select {
			case err := <-done:
				if err != nil {
					t.Error(err)
				}
			case <-time.After(5 * time.Second):
				t.Error("native scheduler did not shut down")
			}
		})
		t.Cleanup(stop)
		return h, stop
	}
	assertAttempt := func(progress fr.Progress) string {
		t.Helper()
		if progress.Purpose != fr.Periodic || progress.State != "complete" || progress.Succeeded != 1 || len(progress.Items) != 1 {
			t.Fatalf("expected one successful native periodic attempt: %+v", progress)
		}
		item := progress.Items[0]
		if item.Request.Kind != fr.Credential || item.SourceID != "source-view-id" || item.Attempt == nil || item.Attempt.QueryID == "" || item.Attempt.QueryStatus != "success" {
			t.Fatalf("native attempt missing from public progress: %+v", item)
		}
		return item.Attempt.QueryID
	}

	cfg := server.AppContext().Config
	db := server.AppContext().CredentialQuotaService.Store
	anchor := time.Now().Truncate(time.Millisecond)
	clock := &refreshClock{now: anchor, ticks: make(chan time.Time, 2)}
	h, stop := start(server, db, clock)
	first := waitForInventory(h, func(inv fr.Inventory) bool {
		return inv.LatestRound != nil && inv.LatestRound.State == "complete"
	}).LatestRound
	firstAttempt := assertAttempt(*first)
	due := anchor.Add(time.Hour).UnixMilli()
	if first.PeriodicNextDueMS != due || queries.Load() != 1 {
		t.Fatalf("startup did not set hourly cadence: due=%d queries=%d", first.PeriodicNextDueMS, queries.Load())
	}
	stop()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	db, err := store.Open(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock = &refreshClock{now: anchor.Add(30 * time.Minute), ticks: make(chan time.Time, 2)}
	h, _ = start(New(cfg, db, collector.NewManager(cfg, db)), db, clock)
	var restored fr.Progress
	read(h, "?id="+first.ID, &restored)
	if attempt := assertAttempt(restored); attempt != firstAttempt || restored.PeriodicNextDueMS != due {
		t.Fatalf("SQLite reopen lost attempt or cadence: %+v", restored)
	}
	checked := waitForInventory(h, func(inv fr.Inventory) bool { return inv.SchedulerCheckedAtMS == clock.Now().UnixMilli() })
	if checked.LatestRound == nil || checked.LatestRound.ID != first.ID || checked.NextDueMS != due || queries.Load() != 1 {
		t.Fatalf("restart ran an early refresh or lost its due time: due=%d queries=%d", checked.NextDueMS, queries.Load())
	}
	clock.advance(30 * time.Minute)
	second := waitForInventory(h, func(inv fr.Inventory) bool {
		return inv.LatestRound != nil && inv.LatestRound.ID != first.ID && inv.LatestRound.State == "complete"
	}).LatestRound
	if attempt := assertAttempt(*second); attempt == firstAttempt || second.PeriodicNextDueMS != anchor.Add(2*time.Hour).UnixMilli() || queries.Load() != 2 {
		t.Fatalf("hourly tick should publish a fresh native attempt exactly once: %+v, queries=%d", second, queries.Load())
	}
}

package httpapi

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/security"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/balancematch"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/officialbalance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

// The relay hosts in the NewAPI family answer only the native token-usage read.
// This fixture proves the whole isolated path: probe evidence, server-resolved
// credential, observed-contract registration, and a numeric readback.
func TestNewAPITokenUsageMatchApplyAndReadback(t *testing.T) {
	const oldKey = "SYNTHETIC-RELAY-PROBE"
	var unlimited atomic.Bool
	var probes atomic.Int32
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probes.Add(1)
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+oldKey {
			t.Error("probe must use GET with the bound credential")
		}
		if r.URL.Path != balance.NewAPITokenUsagePath {
			// Reflect the credential in a failure body to prove it never leaks.
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, r.Header.Get("Authorization"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if unlimited.Load() {
			io.WriteString(w, `{"code":true,"message":"","data":{"object":"token_usage","name":"synthetic","total_available":75000000,"total_granted":100000000,"total_used":25000000,"unlimited_quota":true,"model_limits":{},"model_limits_enabled":false,"expires_at":1900000000}}`)
			return
		}
		io.WriteString(w, `{"code":true,"message":"","data":{"object":"token_usage","name":"synthetic","total_available":75000000,"total_granted":100000000,"total_used":25000000,"unlimited_quota":false,"model_limits":{},"model_limits_enabled":false,"expires_at":1900000000}}`)
	}))
	defer upstream.Close()
	base := strings.Replace(upstream.URL, "127.0.0.1", "relay.example.com", 1)
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("unexpected Core method")
		}
		switch r.URL.Path {
		case "/v8/management/resource-capabilities":
			io.WriteString(w, testCapsJSON)
		case "/v8/management/resources":
			io.WriteString(w, testSnapshotJSON)
		case "/v8/management/config/api-keys/codex":
			json.NewEncoder(w).Encode([]any{
				map[string]any{"base-url": base + "/v1", "keys": []any{map[string]string{"resource-id": "44444444-4444-4444-8444-444444444444", "api-key": oldKey}}},
			})
		default:
			t.Errorf("unexpected Core read: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer core.Close()

	cfg := testutil.NewConfig(t)
	protector, _ := security.NewProtector([]byte("0123456789abcdef0123456789abcdef"))
	db, err := store.Open(cfg.DBPath, protector)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	testutil.EnsureAdminCredential(t, db)
	if err := db.SaveManagerConfig(context.Background(), store.ManagerConfig{CPAConnection: store.ManagerCPAConnectionConfig{CPABaseURL: core.URL, ManagementKey: "synthetic-core-key"}}); err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(upstream.Certificate())
	// Both the probe and the registered query dial the fixture while the
	// address policy still sees a public resolution.
	network := balance.NetworkOptions{RootCAs: roots,
		LookupIP: func(context.Context, string) ([]net.IPAddr, error) {
			return []net.IPAddr{{IP: net.IPv4(93, 184, 216, 34)}}, nil
		},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, upstream.Listener.Addr().String())
		},
	}
	server := New(cfg, db, collector.NewManager(cfg, db))
	server.AppContext().BalanceMatcher = balancematch.New(server.AppContext().OfficialBalanceService, balancematch.Options{Network: network, HostInterval: time.Millisecond})
	server.AppContext().OfficialBalanceService.Querier = balance.NewWithNetwork(network)
	h := server.Handler()
	binding := "{" + balanceBinding + "}"
	call := func(method, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		rr := testutil.Request(t, h, method, path, body, testutil.AdminKey)
		testutil.RequireStatus(t, rr, code)
		if strings.Contains(rr.Body.String(), oldKey) {
			t.Fatal("credential appeared in a response")
		}
		return rr
	}
	const matchPath = balancePath + "/match"
	var matched balancematch.Result
	testutil.DecodeJSON(t, call("POST", matchPath, `{"binding":`+binding+`,"apply":true}`, 200), &matched)
	if !matched.Applied || matched.Status != "matched" || matched.Adapter != balance.NewAPITokenUsageV1 || matched.Endpoint != base+balance.NewAPITokenUsagePath {
		t.Fatalf("relay source not matched or applied: %+v", matched)
	}
	if matched.Semantic != "key_remaining" || matched.Evidence == nil || matched.Evidence.Semantic != "key_remaining" {
		t.Fatalf("native quota lost its semantic: %+v", matched)
	}
	var applied officialbalance.Status
	testutil.DecodeJSON(t, call("GET", balancePath+"?binding="+url.QueryEscape(binding), "", 200), &applied)
	if applied.Version != 1 || !applied.Configured || !applied.DirectQuery || applied.Adapter != balance.NewAPITokenUsageV1 {
		t.Fatalf("observed contract not registered: %+v", applied)
	}
	if applied.NewAPI == nil || applied.NewAPI.NativeUnit != "newapi_quota" || applied.NewAPI.Conversion != nil || applied.NewAPI.ProtocolConfirmed != true || !strings.HasPrefix(applied.NewAPI.InstanceVersion, "observed:") {
		t.Fatalf("registration invented a money contract: %+v", applied.NewAPI)
	}
	query := func() officialbalance.Status {
		t.Helper()
		rr := call("POST", balancePath, `{`+balanceBinding+`,"version":1}`, 202)
		var job struct {
			ID string `json:"id"`
		}
		testutil.DecodeJSON(t, rr, &job)
		for i := 0; i < 400; i++ {
			state := call("GET", balancePath+"?job="+job.ID, "", 200)
			if strings.Contains(state.Body.String(), `"state":"complete"`) || strings.Contains(state.Body.String(), `"state":"discarded"`) {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		var status officialbalance.Status
		testutil.DecodeJSON(t, call("GET", balancePath+"?binding="+url.QueryEscape(binding), "", 200), &status)
		return status
	}
	finite := query()
	if finite.LastSuccess == nil || finite.LastSuccess.NativeQuota == nil {
		t.Fatalf("no native quota readback: %+v", finite)
	}
	if q := finite.LastSuccess.NativeQuota; q.State != "finite" || q.Remaining == nil || *q.Remaining != "75000000" || q.Unit != "newapi_quota" {
		t.Fatalf("quota readback is not the observed integer: %+v", q)
	}
	if finite.LastSuccess.AmountDecimal != "" || finite.LastSuccess.Currency != "" || finite.LastSuccess.Semantic != "key_remaining" {
		t.Fatalf("native quota was converted to money: %+v", finite.LastSuccess)
	}
	unlimited.Store(true)
	if q := query().LastSuccess; q == nil || q.NativeQuota == nil || q.NativeQuota.State != "unlimited" || q.NativeQuota.Remaining != nil {
		t.Fatalf("unlimited token reported a finite balance: %+v", q)
	}
}

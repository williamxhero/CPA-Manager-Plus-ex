package httpapi

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"log"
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

// The read-only token-usage shape is a sanitized fixture: an unlimited key that
// still carries numeric placeholder values. No live relay or credential runs here.
func TestOfficialBalanceMatchNewAPITokenUsageLifecycle(t *testing.T) {
	const probeKey, managementKey = "SYNTHETIC-NEWAPI-READONLY", "SYNTHETIC-CORE-MANAGEMENT"
	const tokenBody = `{"code":true,"data":{"object":"token_usage","total_available":9602,"total_granted":9700,"total_used":98,"unlimited_quota":true}}`
	var logs bytes.Buffer
	logOutput := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(logOutput)
	var calls atomic.Int32
	var moved atomic.Bool
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != balance.NewAPITokenUsagePath {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+probeKey || r.Header.Get("New-Api-User") != "" || r.URL.RawQuery != "" {
			t.Error("incorrect token-usage request")
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, tokenBody)
	}))
	defer upstream.Close()
	origin := strings.Replace(upstream.URL, "127.0.0.1", "relay.example.com", 1)
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+managementKey {
			t.Error("incorrect Core read")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v8/management/resource-capabilities":
			io.WriteString(w, testCapsJSON)
		case "/v8/management/resources":
			io.WriteString(w, testSnapshotJSON)
		case "/v8/management/config/api-keys/codex":
			base := origin
			if moved.Load() {
				base = "https://other-relay.example.com"
			}
			json.NewEncoder(w).Encode([]any{
				map[string]any{"base-url": base + "/v1", "keys": []any{map[string]string{"resource-id": "44444444-4444-4444-8444-444444444444", "api-key": probeKey}}},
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
	if err := db.SaveManagerConfig(t.Context(), store.ManagerConfig{CPAConnection: store.ManagerCPAConnectionConfig{CPABaseURL: core.URL, ManagementKey: managementKey}}); err != nil {
		t.Fatal(err)
	}
	network := balance.NetworkOptions{RootCAs: x509.NewCertPool(),
		LookupIP: func(context.Context, string) ([]net.IPAddr, error) {
			return []net.IPAddr{{IP: net.IPv4(93, 184, 216, 34)}}, nil
		},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, upstream.Listener.Addr().String())
		},
	}
	network.RootCAs.AddCert(upstream.Certificate())
	s := New(cfg, db, collector.NewManager(cfg, db))
	s.AppContext().OfficialBalanceService.Querier = balance.NewWithNetwork(network)
	s.AppContext().BalanceMatcher = balancematch.New(s.AppContext().OfficialBalanceService, balancematch.Options{HostInterval: time.Millisecond, Network: network})
	h := s.Handler()
	binding := "{" + balanceBinding + "}"
	call := func(method, target, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		rr := testutil.Request(t, h, method, target, body, testutil.AdminKey)
		testutil.RequireStatus(t, rr, code)
		for _, secret := range []string{probeKey, managementKey, testutil.AdminKey} {
			if strings.Contains(rr.Body.String(), secret) || strings.Contains(logs.String(), secret) {
				t.Fatal("credential appeared in response or logs")
			}
		}
		return rr
	}
	match := func(apply bool) balancematch.Result {
		t.Helper()
		body := `{"binding":` + binding
		if apply {
			body += `,"apply":true`
		}
		var result balancematch.Result
		testutil.DecodeJSON(t, call("POST", balancePath+"/match", body+"}", 200), &result)
		return result
	}
	read := func() officialbalance.Status {
		t.Helper()
		var status officialbalance.Status
		testutil.DecodeJSON(t, call("GET", balancePath+"?binding="+url.QueryEscape(binding), "", 200), &status)
		return status
	}
	assertNoAmounts := func(raw string) {
		t.Helper()
		for _, value := range []string{`"amountDecimal"`, `"currency"`, `"balances"`, "9602", "9700"} {
			if strings.Contains(raw, value) {
				t.Fatalf("numeric money or placeholder leaked: %s", raw)
			}
		}
	}

	preview := match(false)
	if preview.Status != "matched" || preview.Adapter != balance.NewAPITokenUsageV1 || preview.Endpoint != origin+balance.NewAPITokenUsagePath || preview.Applied || preview.Evidence == nil || preview.Evidence.Source != "probe" || preview.Evidence.Status != http.StatusOK || preview.Evidence.NativeQuotaState != "unlimited" {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	if got := strings.Join(preview.Evidence.Fields, ","); got != "code,data.object,data.unlimited_quota" {
		t.Fatalf("evidence exposed more than the matched contract: %s", got)
	}
	previewJSON, err := json.Marshal(preview)
	if err != nil {
		t.Fatal(err)
	}
	assertNoAmounts(string(previewJSON))
	if st := read(); st.Version != 0 || st.Configured {
		t.Fatalf("preview persisted a source: %+v", st)
	}

	applied := match(true)
	if !applied.Applied || applied.Status != "matched" || applied.Adapter != balance.NewAPITokenUsageV1 {
		t.Fatalf("apply did not persist the matched source: %+v", applied)
	}
	appliedJSON, _ := json.Marshal(applied)
	assertNoAmounts(string(appliedJSON))
	st := read()
	if st.Version != 1 || !st.Configured || st.State != "ready" || st.Adapter != balance.NewAPITokenUsageV1 || st.Endpoint != origin+balance.NewAPITokenUsagePath || st.LastSuccess != nil {
		t.Fatalf("matched source not read back: %+v", st)
	}
	records, err := db.ListOfficialBalances(t.Context())
	if err != nil || len(records) != 1 || records[0].Configured || records[0].SecretRef != "" {
		t.Fatal("automatic token source persisted a duplicate credential")
	}
	if c := st.NewAPI; c == nil || !c.ProtocolConfirmed || c.InstanceVersion != balance.NewAPITokenUsageMatchedVersion || c.NativeUnit != "newapi_quota" || c.Auth != balance.NewAPIInferenceKeyReadOnlyV1 || c.UserID != "" || c.AccountScope != "" || c.Conversion != nil {
		t.Fatalf("typed NewAPI contract not persisted: %+v", c)
	}
	configuredJSON, _ := json.Marshal(st)
	assertNoAmounts(string(configuredJSON))
	if strings.Contains(string(configuredJSON), "operator-confirmed") {
		t.Fatal("automatic match claimed operator instance confirmation")
	}

	// A manual read-only query keeps native quota: unlimited is not a number.
	rr := call("POST", balancePath, strings.TrimSuffix(binding, "}")+`,"version":1}`, 202)
	var job struct{ ID string }
	testutil.DecodeJSON(t, rr, &job)
	var terminal string
	for i := 0; i < 250; i++ {
		terminal = call("GET", balancePath+"?job="+job.ID, "", 200).Body.String()
		if !strings.Contains(terminal, `"state":"running"`) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !strings.Contains(terminal, `"nativeQuota":{"unit":"newapi_quota","state":"unlimited","unlimited":true}`) || !strings.Contains(terminal, `"queryStatus":"success"`) || strings.Contains(terminal, `"remaining"`) {
		t.Fatalf("unlimited native quota missing or numeric: %s", terminal)
	}
	assertNoAmounts(terminal)
	// A restarted handler reads the persisted observation, not a cache.
	restarted := New(cfg, db, collector.NewManager(cfg, db)).Handler()
	req := httptest.NewRequest("GET", balancePath, nil)
	q := req.URL.Query()
	q.Set("binding", binding)
	req.URL.RawQuery = q.Encode()
	req.Header.Set("Authorization", "Bearer "+testutil.AdminKey)
	rec := httptest.NewRecorder()
	restarted.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"nativeQuota":{"unit":"newapi_quota","state":"unlimited","unlimited":true}`) || !strings.Contains(rec.Body.String(), `"lastSuccess"`) {
		t.Fatalf("readback lost the unlimited observation: %d %s", rec.Code, rec.Body.String())
	}
	assertNoAmounts(rec.Body.String())

	// A current lookup at a different origin must never send the key to the
	// stored old endpoint, even if a mock Core missed the version change.
	moved.Store(true)
	before := calls.Load()
	rr = call("POST", balancePath, strings.TrimSuffix(binding, "}")+`,"version":1}`, 202)
	testutil.DecodeJSON(t, rr, &job)
	terminal = ""
	for i := 0; i < 250; i++ {
		terminal = call("GET", balancePath+"?job="+job.ID, "", 200).Body.String()
		if !strings.Contains(terminal, `"state":"running"`) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !strings.Contains(terminal, "CREDENTIAL_RESOLVE_FAILED") || calls.Load() != before {
		t.Fatal("origin drift did not fail closed before upstream acquisition")
	}
	moved.Store(false)

	// An explicit manual contract takes precedence over later automatic writes.
	call("PUT", balancePath, strings.TrimSuffix(binding, "}")+`,"version":1,"adapter":"`+balance.NewAPITokenUsageV1+`","endpoint":"`+origin+balance.NewAPITokenUsagePath+`","newAPI":{"protocolConfirmed":true,"instanceVersion":"operator-confirmed-synthetic-v1","auth":"inference-key-readonly-v1","nativeUnit":"newapi_quota"},"secret":"`+probeKey+`"}`, 200)
	if out := match(true); out.Status != "matched" || out.Applied || out.ApplyReason != "manual_configuration" || calls.Load() <= before {
		t.Fatalf("manual precedence: %+v", out)
	}
	manual := read()
	if manual.Version != 2 || !manual.Configured || manual.NewAPI == nil || manual.NewAPI.InstanceVersion != "operator-confirmed-synthetic-v1" {
		t.Fatalf("manual source overwritten: %+v", manual)
	}
}

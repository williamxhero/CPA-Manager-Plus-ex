// fork-requirement: CPAMP-09
// fork-requirement: CPAMP-24
// fork-requirement: CPAMP-25

package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	fr "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/fullrefresh"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

// Compatibility negatives intentionally simulate ONLY an external old/malformed
// producer. New query availability is accepted by the separate actual-Core test.
func TestCredentialQuotaOldAndMalformedContractsRemainUnknown(t *testing.T) {
	for _, tc := range []struct {
		name, capability, source string
		cap404                   bool
	}{
		{name: "old-core-404", cap404: true},
		{name: "legacy-inventory-no-query-capability"},
		{name: "unversioned-capability", capability: `{"sources":true,"scoped_query":true}`},
		{name: "unknown-capability-version", capability: `{"version":2,"sources":true,"scoped_query":true}`},
		{name: "new-capability-sources-404", capability: `{"version":1,"sources":true,"scoped_query":true}`},
		{name: "unversioned-sources", capability: `{"version":1,"sources":true,"scoped_query":true}`, source: `{"sources":[]}`},
		{name: "malformed-sources", capability: `{"version":1,"sources":true,"scoped_query":true}`, source: `{"version":1,"sources":[{}]}`},
		{name: "empty-sources-drop-current-credentials", capability: `{"version":1,"sources":true,"scoped_query":true}`, source: `{"version":1,"sources":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" {
					t.Error("read invoked query")
				}
				switch r.URL.Path {
				case "/v8/management/resource-capabilities":
					if tc.cap404 {
						w.WriteHeader(404)
						return
					}
					caps := testCapsJSON
					if tc.capability != "" {
						caps = strings.TrimSuffix(caps, "}") + `,"credential_query":` + tc.capability + `}`
					}
					w.Write([]byte(caps))
				case "/v8/management/resources":
					w.Write([]byte(testSnapshotJSON))
				case "/v8/management/resource-bindings":
					w.Write([]byte(`{"bindings":[]}`))
				case "/v8/management/credential-quota/sources":
					if tc.source == "" {
						w.WriteHeader(404)
					} else {
						w.Write([]byte(tc.source))
					}
				default:
					t.Error("unexpected/unsafe request path")
					w.WriteHeader(404)
				}
			}))
			defer upstream.Close()
			cfg := testutil.NewConfig(t)
			db := testutil.NewStore(t, cfg)
			testutil.EnsureAdminCredential(t, db)
			if err := db.SaveManagerConfig(context.Background(), store.ManagerConfig{CPAConnection: store.ManagerCPAConnectionConfig{CPABaseURL: upstream.URL, ManagementKey: "synthetic-core-key"}}); err != nil {
				t.Fatal(err)
			}
			handler := New(cfg, db, collector.NewManager(cfg, db)).Handler()
			rr := testutil.Request(t, handler, "GET", negotiatedPath, "", testutil.AdminKey)
			testutil.RequireStatus(t, rr, 200)
			var response struct {
				Negotiated struct {
					CredentialQuery struct {
						State string `json:"state"`
					} `json:"credentialQuery"`
				} `json:"negotiated"`
			}
			if json.Unmarshal(rr.Body.Bytes(), &response) != nil || response.Negotiated.CredentialQuery.State != "unknown" {
				t.Fatalf("old/malformed Core claimed query available: %s", rr.Body.String())
			}
			rr = testutil.Request(t, handler, "GET", "/usage-service/credential-quota", "", testutil.AdminKey)
			if rr.Code == 200 {
				t.Fatal("credential read silently enabled unknown query contract")
			}
		})
	}
}

func TestCredentialQuotaRequiresPanelAuthorization(t *testing.T) {
	cfg := testutil.NewConfig(t)
	db, err := store.Open(cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	testutil.EnsureAdminCredential(t, db)
	s := New(cfg, db, collector.NewManager(cfg, db))
	for _, method := range []string{"GET", "POST"} {
		req := httptest.NewRequest(method, "/usage-service/credential-quota", strings.NewReader(`{}`))
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("%s: got %d want 401", method, w.Code)
		}
	}
}

func TestCredentialQuotaRejectsStaleIssuedIdentityBeforeUpstreamQuery(t *testing.T) {
	server, paths := sourceViewContractServer(t, sourceViewContractCase{})
	handler := server.Handler()

	rr := testutil.Request(t, handler, "GET", "/usage-service/credential-quota?authIndex=0123456789abcdef", "", testutil.AdminKey)
	testutil.RequireStatus(t, rr, 200)
	var status cq.Status
	testutil.DecodeJSON(t, rr, &status)
	if status.SourceID == "" || status.SubjectID == "" || status.SourceVersion == "" {
		t.Fatalf("host-issued source identity missing: %+v", status.Source)
	}

	base := cq.Query{Binding: status.Binding, AuthIndex: status.AuthIndex, SourceID: status.SourceID, SubjectID: status.SubjectID, SourceVersion: status.SourceVersion, Version: status.Version}
	for _, tc := range []struct {
		name   string
		mutate func(*cq.Query)
	}{
		{name: "source id", mutate: func(q *cq.Query) { q.SourceID = "replacement-source" }},
		{name: "subject id", mutate: func(q *cq.Query) { q.SubjectID = "replacement-subject" }},
		{name: "query version", mutate: func(q *cq.Query) { q.Version++ }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := base
			tc.mutate(&q)
			rr := testutil.Request(t, handler, "POST", "/usage-service/credential-quota", mustJSON(t, q), testutil.AdminKey)
			testutil.RequireStatus(t, rr, 409)
		})
	}
	for _, path := range paths() {
		if path == "/v8/management/credential-quota/query" {
			t.Fatal("stale host-issued identity reached the upstream query endpoint")
		}
	}
}

func TestSelectedCredentialQuotaModelQueryIntent(t *testing.T) {
	for _, tc := range []struct {
		name    string
		purpose fr.Purpose
		oldCore bool
	}{
		{"manual", fr.Manual, false}, {"periodic", fr.Periodic, false},
		{"recovery", fr.Recovery, false}, {"old-core", fr.Manual, true},
	} {
		purpose := tc.purpose
		t.Run(tc.name, func(t *testing.T) {
			seen := make(chan *bool, 2)
			server, _ := sourceViewContractServer(t, sourceViewContractCase{query: func(w http.ResponseWriter, r *http.Request) {
				var q struct {
					cq.Query
					RefreshModels *bool `json:"refreshModels"`
				}
				if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
					t.Errorf("decode scoped request: %v", err)
				}
				seen <- q.RefreshModels
				if tc.oldCore && q.RefreshModels != nil {
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"error":"invalid_query"}`))
					return
				}
				w.WriteHeader(http.StatusServiceUnavailable)
			}})
			handler := server.Handler()
			path := "/usage-service/full-refresh"
			rr := testutil.Request(t, handler, http.MethodGet, path, "", testutil.AdminKey)
			testutil.RequireStatus(t, rr, http.StatusOK)
			var inv fr.Inventory
			testutil.DecodeJSON(t, rr, &inv)
			for _, source := range inv.Sources {
				if source.Request.Kind != fr.Credential || !source.QueryCapable {
					continue
				}
				body := mustJSON(t, map[string]any{"purpose": purpose, "source": source.Request})
				if purpose == fr.Periodic {
					injected := strings.Replace(body, `"credential":{`, `"credential":{"refreshModels":true,`, 1)
					if injected == body {
						t.Fatal("intent injection fixture missing credential")
					}
					rr = testutil.Request(t, handler, http.MethodPost, path, injected, testutil.AdminKey)
					testutil.RequireStatus(t, rr, http.StatusBadRequest)
				}
				rr = testutil.Request(t, handler, http.MethodPost, path, body, testutil.AdminKey)
				testutil.RequireStatus(t, rr, http.StatusAccepted)
				select {
				case refreshModels := <-seen:
					if (purpose == fr.Manual && (refreshModels == nil || !*refreshModels)) || (purpose != fr.Manual && refreshModels != nil) {
						t.Fatalf("selected %s sent refreshModels=%v", purpose, refreshModels)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("no selected Core query")
				}
				if tc.oldCore {
					select {
					case mode := <-seen:
						if mode != nil {
							t.Fatal("legacy retry still sent refreshModels")
						}
					case <-time.After(5 * time.Second):
						t.Fatal("no quota-only fallback for old Core")
					}
				}
				return
			}
			t.Fatal("fixture has no queryable credential")
		})
	}
}

func TestSelectedCredentialQuotaModelQueryWaitsForQuotaOnlyFlight(t *testing.T) {
	seen := make(chan bool, 2)
	release := make(chan struct{})
	server, _ := sourceViewContractServer(t, sourceViewContractCase{query: func(w http.ResponseWriter, r *http.Request) {
		var q struct {
			RefreshModels bool `json:"refreshModels"`
		}
		if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
			t.Errorf("decode scoped request: %v", err)
		}
		seen <- q.RefreshModels
		if !q.RefreshModels {
			select {
			case <-release:
			case <-r.Context().Done():
			}
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}})
	defer close(release)
	handler := server.Handler()
	path := "/usage-service/full-refresh"
	start := func(purpose fr.Purpose) fr.Progress {
		t.Helper()
		rr := testutil.Request(t, handler, http.MethodGet, path, "", testutil.AdminKey)
		testutil.RequireStatus(t, rr, http.StatusOK)
		var inv fr.Inventory
		testutil.DecodeJSON(t, rr, &inv)
		for _, source := range inv.Sources {
			if source.Request.Kind != fr.Credential || !source.QueryCapable {
				continue
			}
			body := mustJSON(t, map[string]any{"purpose": purpose, "source": source.Request})
			rr = testutil.Request(t, handler, http.MethodPost, path, body, testutil.AdminKey)
			testutil.RequireStatus(t, rr, http.StatusAccepted)
			var progress fr.Progress
			testutil.DecodeJSON(t, rr, &progress)
			return progress
		}
		t.Fatal("fixture has no queryable credential")
		return fr.Progress{}
	}
	periodic := start(fr.Periodic)
	select {
	case mode := <-seen:
		if mode {
			t.Fatal("periodic refresh set model intent")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no periodic Core query")
	}
	manual := start(fr.Manual)
	if manual.ID == periodic.ID {
		t.Fatal("selected manual refresh joined a quota-only flight")
	}
	select {
	case <-seen:
		t.Fatal("selected refresh replaced a running quota-only flight")
	case <-time.After(350 * time.Millisecond):
	}
	release <- struct{}{}
	select {
	case mode := <-seen:
		if !mode {
			t.Fatal("selected refresh lost model intent after waiting")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no manual Core query after quota-only completion")
	}
}

func TestCredentialQuotaPlanRefreshReadback(t *testing.T) {
	for _, tc := range []struct {
		name, field, want, wantModelStatus string
		wantInventory                      bool
	}{
		{name: "free", field: `,"planType":"free","windowInventoryComplete":true,"modelQueryStatus":"auth_error"`, want: "free", wantInventory: true, wantModelStatus: "auth_error"},
		{name: "plus", field: `,"planType":"plus"`, want: "plus"},
		{name: "old-core"},
		{name: "unknown", field: `,"planType":"future-tier"`},
		{name: "wrong-json-type", field: `,"planType":{"raw":"free"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at := time.Now().Add(-30 * time.Second).Truncate(time.Millisecond)
			server, _ := sourceViewContractServer(t, sourceViewContractCase{query: func(w http.ResponseWriter, r *http.Request) {
				var q cq.Query
				if json.NewDecoder(r.Body).Decode(&q) != nil || q.SourceID != "source-view-id" || q.SubjectID != "subject-view-id" {
					t.Error("refresh did not use the issued source identity")
				}
				duration := int64(18000)
				if tc.wantInventory {
					duration = 2592000
				}
				body := mustJSON(t, map[string]any{
					"scope": q.Scope, "targets": q.Targets, "sourceVersion": q.SourceVersion,
					"protocolVersion": 1, "protocol": "codex-oauth-wham", "queryStatus": "success",
					"timestampProvenance": "upstream_http_date", "accountProvenance": "selected_oauth_account",
					"observedAtMs": at.UnixMilli(), "receivedAtMs": time.Now().UnixMilli(),
					"windows": []cq.Window{{Name: "primary", UsedPercent: 25, RemainingFraction: .75, ResetAt: at.Add(time.Hour).Format(time.RFC3339Nano), SourceStatus: "allowed", LimitWindowSeconds: duration}},
				})
				_, _ = w.Write([]byte(strings.TrimSuffix(body, "}") + tc.field + "}"))
			}})
			handler := server.Handler()
			path := "/usage-service/credential-quota"
			read := func(path string, out any) {
				rr := testutil.Request(t, handler, "GET", path, "", testutil.AdminKey)
				testutil.RequireStatus(t, rr, 200)
				testutil.DecodeJSON(t, rr, out)
			}
			var status cq.Status
			read(path+"?authIndex=0123456789abcdef", &status)
			q := cq.Query{Binding: status.Binding, AuthIndex: status.AuthIndex, SourceID: status.SourceID, SubjectID: status.SubjectID, SourceVersion: status.SourceVersion, Version: status.Version}
			rr := testutil.Request(t, handler, "POST", path, mustJSON(t, q), testutil.AdminKey)
			testutil.RequireStatus(t, rr, http.StatusAccepted)
			var job cq.Job
			testutil.DecodeJSON(t, rr, &job)
			deadline := time.Now().Add(5 * time.Second)
			for job.State == "running" && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
				read(path+"/jobs/"+job.ID, &job)
			}
			if job.State != "complete" {
				t.Fatalf("job did not complete: %+v", job)
			}
			var readback cq.Status
			read(path+"?authIndex=0123456789abcdef", &readback)
			if readback.Stale || readback.LastSuccess == nil || readback.LastSuccess.ObservedAtMS != at.UnixMilli() {
				t.Fatalf("status lost successful current read or observation time: %+v", readback)
			}
			var payload struct {
				PlanType                string
				ObservedAtMS            int64
				Windows                 []cq.Window
				WindowInventoryComplete *bool
				ModelQueryStatus        string
			}
			if err := json.Unmarshal([]byte(readback.LastSuccess.WindowsJSON), &payload); err != nil || payload.PlanType != tc.want || payload.ObservedAtMS != at.UnixMilli() || len(payload.Windows) != 1 {
				t.Fatalf("persisted payload = %s, want plan %q and unchanged window/time (decode: %v)", readback.LastSuccess.WindowsJSON, tc.want, err)
			}
			if tc.wantInventory {
				if payload.WindowInventoryComplete == nil || !*payload.WindowInventoryComplete || payload.Windows[0].LimitWindowSeconds != 2592000 || payload.ModelQueryStatus != tc.wantModelStatus {
					t.Fatalf("persisted Free provider facts = %s", readback.LastSuccess.WindowsJSON)
				}
			} else if payload.WindowInventoryComplete != nil || payload.ModelQueryStatus != "" {
				t.Fatalf("invented absent provider facts: %s", readback.LastSuccess.WindowsJSON)
			}
		})
	}
}

func TestCredentialQuotaBatchStatusesReadOnly(t *testing.T) {
	server, paths := sourceViewContractServer(t, sourceViewContractCase{})
	var source cq.Source
	if err := json.Unmarshal([]byte(sourceViewSource), &source); err != nil {
		t.Fatal(err)
	}
	ids, _ := json.Marshal([]string{source.Scope.InstanceID, source.Scope.InstanceIncarnation, source.Targets[0].ResourceID, source.Targets[0].Incarnation})
	sum := sha256.Sum256(ids)
	id := hex.EncodeToString(sum[:])
	observation := `{"queryId":"batch-test-job","queryStatus":"success","observedAtMs":100,"windowsJson":"{\"resetCredits\":{\"availableCount\":1,\"applicableAvailableCount\":0}}"}`
	st := server.AppContext().CredentialQuotaService.Store
	ctx := context.Background()
	if err := st.BeginCredentialQuota(ctx, store.CredentialQuotaRecord{ID: id, Version: 1, Source: sourceViewSource, Attempt: observation}, 0, "batch-test-job", `{}`, false); err != nil {
		t.Fatal(err)
	}
	if err := st.CompleteCredentialQuota(ctx, id, 1, "batch-test-job", observation, `{}`, true); err != nil {
		t.Fatal(err)
	}
	rr := testutil.Request(t, server.Handler(), "GET", "/usage-service/credential-quota?statuses=1", "", testutil.AdminKey)
	testutil.RequireStatus(t, rr, 200)
	var response struct {
		Statuses []cq.Status `json:"statuses"`
	}
	testutil.DecodeJSON(t, rr, &response)
	if len(response.Statuses) != 1 || response.Statuses[0].AuthIndex != "0123456789abcdef" {
		t.Fatalf("batch status missing: %s", rr.Body.String())
	}
	if response.Statuses[0].LastSuccess == nil || !strings.Contains(response.Statuses[0].LastSuccess.WindowsJSON, `"availableCount":1`) {
		t.Fatalf("batch dropped persisted evidence: %s", rr.Body.String())
	}
	counts := map[string]int{}
	for _, path := range paths() {
		counts[path]++
	}
	if counts["/v8/management/credential-quota/sources"] != 2 || counts["/v8/management/resources"] != 2 {
		t.Fatalf("batch must share one opening and one closing inventory: %v", counts)
	}
	for _, path := range paths() {
		if path == "/v8/management/credential-quota/query" {
			t.Fatal("batch read started an upstream query")
		}
	}
}

func TestCredentialQuotaBatchStatusesClosingFence(t *testing.T) {
	for _, kind := range []string{"capability", "source", "connection"} {
		t.Run(kind, func(t *testing.T) {
			options := sourceViewContractCase{}
			switch kind {
			case "capability":
				options.caps = func(n int) string {
					if n >= 3 {
						return strings.Replace(sourceViewCaps("true"), `"scoped_query":true`, `"scoped_query":false`, 1)
					}
					return sourceViewCaps("true")
				}
			case "source":
				options.view = func(n int) string {
					if n >= 2 {
						return strings.ReplaceAll(sourceViewEnvelope, strings.Repeat("a", 64), strings.Repeat("b", 64))
					}
					return sourceViewEnvelope
				}
			case "connection":
				views := 0
				options.onView = func(db *store.Store) {
					views++
					if views == 2 {
						if err := db.SaveManagerConfig(context.Background(), store.ManagerConfig{CPAConnection: store.ManagerCPAConnectionConfig{CPABaseURL: "http://127.0.0.1:1", ManagementKey: "changed-contract-key"}}); err != nil {
							t.Error(err)
						}
					}
				}
			}
			server, paths := sourceViewContractServer(t, options)
			rr := testutil.Request(t, server.Handler(), "GET", "/usage-service/credential-quota?statuses=1", "", testutil.AdminKey)
			testutil.RequireStatus(t, rr, http.StatusConflict)
			for _, path := range paths() {
				if path == "/v8/management/credential-quota/query" {
					t.Fatal("closing fence started a provider query")
				}
			}
		})
	}
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	b, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

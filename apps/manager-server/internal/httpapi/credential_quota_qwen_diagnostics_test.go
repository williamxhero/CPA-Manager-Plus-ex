package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

// The selected Qwen Coding Plan source is the only producer that may publish a
// distinguishable CLI failure. Core classifies those failures itself; Manager
// must keep that bounded vocabulary on the persisted attempt instead of
// replacing it with the generic status token, otherwise neither the scoped
// panel nor the Accounts refresh toast can name the next action.
const qwenDiagnosticsAuthIndex = "0123456789abcdef"

func qwenDiagnosticsView() string {
	source := strings.NewReplacer(
		`"protocol":"codex-oauth-wham"`, `"protocol":"qwen-coding-plan-cli"`,
		`"accountProvenance":"selected_oauth_account"`, `"accountProvenance":"configured_cli_profile"`,
		`"reason":"selected_oauth"`, `"reason":"configured_cli_source"`,
	).Replace(sourceViewSource)
	return `{"version":1,"sources":[` + source + `],"bindings":[` + sourceViewBinding + `]}`
}

func qwenDiagnosticsSnapshot() string {
	return strings.Replace(testSnapshotJSON, `"family":"codex"`, `"family":"qwen"`, 1)
}

func refreshQwenAttempt(t *testing.T, server *Server) (cq.Status, string) {
	t.Helper()
	handler := server.Handler()
	read := func() cq.Status {
		rr := testutil.Request(t, handler, "GET", "/usage-service/credential-quota?authIndex="+qwenDiagnosticsAuthIndex, "", testutil.AdminKey)
		testutil.RequireStatus(t, rr, 200)
		var status cq.Status
		testutil.DecodeJSON(t, rr, &status)
		return status
	}
	before := read()
	q := cq.Query{Binding: before.Binding, AuthIndex: before.AuthIndex, SourceID: before.SourceID, SubjectID: before.SubjectID, SourceVersion: before.SourceVersion, Version: before.Version}
	rr := testutil.Request(t, handler, "POST", "/usage-service/credential-quota", mustJSON(t, q), testutil.AdminKey)
	testutil.RequireStatus(t, rr, http.StatusAccepted)
	var job cq.Job
	testutil.DecodeJSON(t, rr, &job)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		status := read()
		if status.Attempt != nil && status.Attempt.QueryID == job.ID && status.Attempt.QueryStatus != "running" {
			return status, job.ID
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("scoped attempt did not settle")
	return cq.Status{}, ""
}

func failedQwenObservation(w http.ResponseWriter, r *http.Request, queryStatus, errorCode string) {
	var q cq.Query
	if json.NewDecoder(r.Body).Decode(&q) != nil {
		http.Error(w, "bad query", http.StatusBadRequest)
		return
	}
	observed := time.Now()
	json.NewEncoder(w).Encode(map[string]any{
		"scope": q.Scope, "targets": q.Targets, "sourceVersion": q.SourceVersion,
		"protocolVersion": 1, "protocol": "qwen-coding-plan-cli",
		"queryStatus": queryStatus, "errorCode": errorCode,
		"timestampProvenance": "local_cli_acquisition_time",
		"accountProvenance":   "configured_cli_profile",
		"observedAtMs":        observed.UnixMilli(), "receivedAtMs": observed.UnixMilli(),
		"complete": false, "recoveryEligible": false,
	})
}

func successfulQwenObservation(w http.ResponseWriter, r *http.Request) {
	var q cq.Query
	if json.NewDecoder(r.Body).Decode(&q) != nil {
		http.Error(w, "bad query", http.StatusBadRequest)
		return
	}
	observed := time.Now()
	reset := observed.Add(2 * time.Hour).UTC().Format(time.RFC3339)
	json.NewEncoder(w).Encode(map[string]any{
		"scope": q.Scope, "targets": q.Targets, "sourceVersion": q.SourceVersion,
		"protocolVersion": 1, "protocol": "qwen-coding-plan-cli",
		"queryStatus": "success", "timestampProvenance": "local_cli_acquisition_time",
		"accountProvenance": "configured_cli_profile",
		"observedAtMs":      observed.UnixMilli(), "receivedAtMs": observed.UnixMilli(),
		"complete": true, "recoveryEligible": true,
		"windows": []cq.Window{
			{Name: "rolling", UsedPercent: 10, RemainingFraction: .9, ResetAt: reset, SourceStatus: "allowed"},
			{Name: "weekly", UsedPercent: 20, RemainingFraction: .8, ResetAt: reset, SourceStatus: "allowed"},
			{Name: "monthly", UsedPercent: 30, RemainingFraction: .7, ResetAt: reset, SourceStatus: "allowed"},
		},
	})
}

func TestCredentialQuotaQwenFailureKeepsBoundedCoreDiagnostic(t *testing.T) {
	for _, tc := range []struct{ code, status, want string }{
		{"not_logged_in", "auth_error", "not_logged_in"},
		{"stale_cache", "needs_configuration", "stale_cache"},
		{"cache_missing", "needs_configuration", "cache_missing"},
		{"invalid_cache", "parse_error", "invalid_cache"},
		{"invalid_quota", "parse_error", "invalid_quota"},
		{"invalid_response", "parse_error", "invalid_response"},
		{"timeout", "network_error", "timeout"},
		{"needs_configuration", "needs_configuration", "needs_configuration"},
		{"qwen_cli_quota_failed", "network_error", "qwen_cli_quota_failed"},
		// Not in the selected-source vocabulary: the generic token stays, so an
		// unclassified producer answer never becomes a new UI contract.
		{"account_authority_unverified", "parse_error", "QUOTA_PARSE_ERROR"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			server, _ := sourceViewContractServer(t, sourceViewContractCase{
				snapshot: qwenDiagnosticsSnapshot(),
				view:     func(int) string { return qwenDiagnosticsView() },
				query: func(w http.ResponseWriter, r *http.Request) {
					failedQwenObservation(w, r, tc.status, tc.code)
				},
			})
			status, _ := refreshQwenAttempt(t, server)
			if status.Attempt == nil || status.Attempt.QueryStatus != tc.status || status.Attempt.ErrorCode != tc.want {
				t.Fatalf("Core %q not preserved on the scoped attempt: %+v", tc.code, status.Attempt)
			}
			if status.Stale || status.LastSuccess != nil || status.Reason != "configured_cli_source" {
				t.Fatalf("failure rewrote success/identity facts: %+v", status)
			}
		})
	}
}

func TestCredentialQuotaQwenStaleAttemptKeepsLastSuccess(t *testing.T) {
	var calls int
	server, _ := sourceViewContractServer(t, sourceViewContractCase{
		snapshot: qwenDiagnosticsSnapshot(),
		view:     func(int) string { return qwenDiagnosticsView() },
		query: func(w http.ResponseWriter, r *http.Request) {
			calls++
			if calls == 1 {
				successfulQwenObservation(w, r)
				return
			}
			failedQwenObservation(w, r, "auth_error", "not_logged_in")
		},
	})
	first, firstID := refreshQwenAttempt(t, server)
	if first.Stale || first.LastSuccess == nil || first.LastSuccess.QueryID != firstID || first.Attempt.ErrorCode != "" {
		t.Fatalf("first successful attempt not persisted as the current success: %+v", first)
	}
	last := *first.LastSuccess
	second, secondID := refreshQwenAttempt(t, server)
	if secondID == firstID {
		t.Fatal("second attempt joined the completed flight")
	}
	if second.Attempt == nil || second.Attempt.QueryID != secondID || second.Attempt.ErrorCode != "not_logged_in" || second.Attempt.QueryStatus != "auth_error" {
		t.Fatalf("failed attempt lost its diagnostic: %+v", second.Attempt)
	}
	if !second.Stale || second.LastSuccess == nil || second.LastSuccess.QueryID != firstID || second.LastSuccess.ObservedAtMS != last.ObservedAtMS {
		t.Fatalf("failed attempt replaced the last success: %+v", second)
	}
}

func TestCredentialQuotaQwenSuccessClearsDiagnostic(t *testing.T) {
	server, _ := sourceViewContractServer(t, sourceViewContractCase{
		snapshot: qwenDiagnosticsSnapshot(),
		view:     func(int) string { return qwenDiagnosticsView() },
		query: func(w http.ResponseWriter, r *http.Request) {
			// A success answer that still carries a code must never publish it.
			successfulQwenObservation(w, r)
		},
	})
	status, _ := refreshQwenAttempt(t, server)
	if status.Attempt == nil || status.Attempt.QueryStatus != "success" || status.Attempt.ErrorCode != "" || status.Stale {
		t.Fatalf("success did not clear the attempt code: %+v", status.Attempt)
	}
}

func TestCredentialQuotaNonQwenKeepsGenericFailureToken(t *testing.T) {
	server, _ := sourceViewContractServer(t, sourceViewContractCase{
		query: func(w http.ResponseWriter, r *http.Request) {
			var q cq.Query
			if json.NewDecoder(r.Body).Decode(&q) != nil {
				http.Error(w, "bad query", http.StatusBadRequest)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{
				"scope": q.Scope, "targets": q.Targets, "sourceVersion": q.SourceVersion,
				"protocolVersion": 1, "protocol": "codex-oauth-wham",
				"queryStatus": "auth_error", "errorCode": "not_logged_in",
				"timestampProvenance": "upstream_http_date",
				"accountProvenance":   "selected_oauth_account",
				"observedAtMs":        time.Now().UnixMilli(), "receivedAtMs": time.Now().UnixMilli(),
				"complete": false, "recoveryEligible": false,
			})
		},
	})
	status, _ := refreshQwenAttempt(t, server)
	if status.Attempt == nil || status.Attempt.ErrorCode != "QUOTA_AUTH_ERROR" {
		t.Fatalf("another protocol adopted the Qwen vocabulary: %+v", status.Attempt)
	}
}

// fork-requirement: CPAMP-12

package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"

	cp "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialpolicy"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestCredentialPolicyResumeClearsOnlyCurrentOwnersHold(t *testing.T) {
	const gatePath = "/v8/management/inference-gates"
	const resumePath = "/usage-service/credential-policy/resume"
	const opID = "a80b0e83-58b4-4d24-8ac2-eb0396f977f8"
	const foreignOwner = "independent-fixture-owner"
	const generation int64 = 7

	var expected cq.Source
	if err := json.Unmarshal([]byte(sourceViewSource), &expected); err != nil {
		t.Fatal(err)
	}
	foreign := cp.GateRestriction{Owner: foreignOwner, Targets: expected.Targets, SourceVersion: expected.SourceVersion, Reason: "quota_windows_exhausted", Applicability: "current", GateRevision: 2}
	var mu sync.Mutex
	var own cp.GateRestriction
	writes := 0
	receipt := cp.GateResult{Version: 1, OpID: opID, Status: "applied", GateRevision: 3, DurableRevision: 3, AppliedRevision: 3, Durable: true, Applied: true}
	ledger := func() cp.GateSnapshot {
		gates := []cp.GateRestriction{foreign}
		rev := uint64(3)
		if writes == 0 {
			gates = append(gates, own)
			rev = 2
		}
		return cp.GateSnapshot{Version: 1, Ready: true, Scope: expected.Scope, GateRevision: rev, Gates: gates}
	}
	// This is a scripted external Core contract fixture, not a test of Core's
	// gate implementation. Never synthesize an ACK from an arbitrary request.
	server, _ := sourceViewContractServer(t, sourceViewContractCase{gates: func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		write := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch r.Method + " " + r.URL.Path {
		case "GET " + gatePath + "/capabilities":
			_, _ = w.Write([]byte(`{"version":1,"mode":"standalone","durable":true}`))
		case "POST " + gatePath + "/eligibility":
			write(map[string]any{"version": 1, "scope": expected.Scope, "targets": expected.Targets, "auth_index": expected.AuthIndex, "sourceVersion": expected.SourceVersion, "ready": true, "supported": true, "routes": []map[string]any{{"route": "native", "supported": true}}})
		case "GET " + gatePath:
			write(ledger())
		case "GET " + gatePath + "/operations/" + opID:
			if writes == 0 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			write(receipt)
		case "POST " + gatePath + "/operations":
			var q struct {
				cp.GateOperation
				ManualResume bool `json:"manualResume"`
			}
			if err := json.NewDecoder(r.Body).Decode(&q); err != nil || writes != 0 || !q.ManualResume || q.Version != 1 || q.OpID != opID || q.ExpectedGateRevision != 2 || q.Owner != own.Owner || q.Subject != "credential" || q.Model != "" || q.Action != "clear" || q.Reason != "quota_windows_exhausted" || q.AuthIndex != expected.AuthIndex || q.SourceVersion != expected.SourceVersion || !reflect.DeepEqual(q.Binding, expected.Binding) {
				t.Errorf("unexpected clear request: %+v (decode: %v)", q, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			writes++
			write(receipt)
		default:
			t.Errorf("unexpected gate request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}})
	h := server.Handler()
	rr := testutil.Request(t, h, http.MethodGet, "/usage-service/credential-quota?authIndex=0123456789abcdef", "", testutil.AdminKey)
	testutil.RequireStatus(t, rr, http.StatusOK)
	var current cq.Status
	testutil.DecodeJSON(t, rr, &current)
	if !reflect.DeepEqual(current.Binding, expected.Binding) || current.SourceVersion != expected.SourceVersion {
		t.Fatal("public inventory did not negotiate the fixture's native credential")
	}

	// Start from a saved installation intent and a drifted own hold. Seeding
	// these preconditions is not evidence that automatic depletion ran.
	db := server.AppContext().CredentialQuotaService.Store
	installation, err := db.CredentialPolicyInstallation(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	owner := cp.OwnerNamespace + installation
	mu.Lock()
	own = foreign
	own.Owner = owner
	own.Applicability = "reconciliation_required"
	own.Targets = append([]resourcecapability.Target(nil), expected.Targets...)
	own.Targets[0].MembershipVersion++
	mu.Unlock()
	saved := cp.Status{Source: current.Source, SubjectID: cp.SubjectID(current.Source), Owner: owner, Enabled: true, Generation: generation}
	document := mustJSON(t, struct {
		cp.Status
		IssuedSource cq.Source `json:"issuedSource"`
	}{saved, current.Source})
	if err := db.SaveCredentialPolicy(context.Background(), store.CredentialPolicyRecord{ID: saved.SubjectID, Generation: generation, Document: document}, 0); err != nil {
		t.Fatal(err)
	}
	resume := func(owner string, generation int64) *httptest.ResponseRecorder {
		t.Helper()
		body := mustJSON(t, cp.ResumeRequest{Binding: expected.Binding, AuthIndex: expected.AuthIndex, SourceVersion: expected.SourceVersion, ExpectedGeneration: &generation, Owner: owner, OpID: opID})
		return testutil.Request(t, h, http.MethodPost, resumePath, body, testutil.AdminKey)
	}
	for _, tc := range []struct {
		owner      string
		generation int64
		errorCode  string
	}{{foreignOwner, generation, "identity_changed"}, {owner, generation - 1, "policy_generation_conflict"}} {
		rr := resume(tc.owner, tc.generation)
		testutil.RequireStatus(t, rr, http.StatusConflict)
		var failure struct {
			Error string `json:"error"`
		}
		testutil.DecodeJSON(t, rr, &failure)
		if failure.Error != tc.errorCode {
			t.Fatalf("resume returned %q, want %q", failure.Error, tc.errorCode)
		}
	}
	rr = resume(owner, generation)
	testutil.RequireStatus(t, rr, http.StatusOK)
	var resumed cp.Status
	testutil.DecodeJSON(t, rr, &resumed)
	if !resumed.Enabled || !resumed.ManualDisabled || resumed.Owner != owner || resumed.Generation != generation || !resumed.Applied || resumed.Operation == nil || resumed.Operation.Action != "clear" || resumed.Operation.OpID != opID || !resumed.Operation.ReceiptConfirmed || !resumed.Operation.CurrentApplied {
		t.Fatalf("public resume did not confirm the owned clear while retaining intent and manual disable: %s", rr.Body.String())
	}
	mu.Lock()
	defer mu.Unlock()
	if writes != 1 {
		t.Fatalf("Manager issued %d scoped clear writes, want one", writes)
	}
}

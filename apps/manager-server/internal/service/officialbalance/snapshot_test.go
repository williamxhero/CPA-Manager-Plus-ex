package officialbalance

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	rc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
)

func TestOfficialBalanceSnapshotRetainsStoredAmountAndTimestamp(t *testing.T) {
	b := Binding{Targets: []rc.Target{{ResourceID: "synthetic-source", CredentialVersion: 1}}}
	doc, err := json.Marshal(Config{Binding: b, Adapter: balance.NewAPITokenUsageV1, Endpoint: "https://api-top.com/api/usage/token/", NewAPI: &balance.NewAPIConfig{ProtocolConfirmed: true, InstanceVersion: "fixture-v1", Auth: balance.NewAPIInferenceKeyReadOnlyV1, NativeUnit: "newapi_quota"}})
	if err != nil {
		t.Fatal(err)
	}
	binding, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	observedAt := time.Now().Add(-2 * time.Hour).UnixMilli()
	remaining := "1875000"
	observed := balance.Observation{Binding: binding, QueryStatus: "success", AmountDecimal: "3.75", Currency: "USD", ObservedAtMS: observedAt, NativeQuota: &balance.NewAPINativeQuota{Unit: "newapi_quota", State: "finite", Remaining: &remaining}}
	record := store.OfficialBalanceRecord{Config: string(doc), Configured: true, Attempt: string(encodeObservation(balance.Observation{QueryStatus: "network_error", ObservedAtMS: observedAt + 1000})), LastSuccess: string(encodeObservation(observed))}
	service := new(Service)
	for range 2 {
		got, err := service.readRecord(context.Background(), b, record)
		if err != nil || !got.Stale || got.LastSuccess == nil || got.LastSuccess.ObservedAtMS != observedAt || got.LastSuccess.AmountDecimal != "3.75" || got.LastSuccess.Currency != "USD" {
			t.Fatalf("stored success was lost, renewed, or downgraded: stale=%t err=%v", got.Stale, err)
		}
	}
}

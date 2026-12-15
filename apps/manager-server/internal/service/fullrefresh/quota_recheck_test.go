package fullrefresh

import (
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	rc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
)

func TestUntimedQuotaGateUsesSelectedExhaustedWindow(t *testing.T) {
	q := &cq.Query{Binding: cq.Binding{Targets: []rc.Target{{ResourceID: "a"}}}, SourceVersion: "bound"}
	row := SourceStatus{Request: SourceRequest{Credential: q}, LastSuccess: &balance.Observation{QueryStatus: "success", WindowsJSON: `{"targets":[{"resource_id":"a"}],"sourceVersion":"bound","windows":[{"name":"primary","usedPercent":25,"remainingFraction":0.75,"resetAt":"2026-12-15T01:00:00Z"},{"name":"secondary","sourceStatus":"rate-limited","remainingFraction":0,"resetAt":"2026-12-15T05:00:00Z"}]}`}}
	want := time.Date(2026, 12, 15, 5, 0, 0, 0, time.UTC).UnixMilli()
	if exhaustedWindowReset(row, 0) != want || exhaustedWindowReset(row, want) != 0 {
		t.Fatal("wrong exhausted reset or duplicate")
	}
	q.Targets[0].ResourceID = "b"
	if exhaustedWindowReset(row, 0) != 0 {
		t.Fatal("accepted another credential's reset")
	}
}

func TestPausedQuotaRecheckCadence(t *testing.T) {
	const hour = int64(time.Hour / time.Millisecond)
	const paused = 1700000000000
	for _, tc := range []struct {
		name                   string
		reset, last, now, want int64
	}{
		{"before first check", 135, 0, 11, 0},
		{"early reset probe", 135, 0, 12, 12},
		{"still paused", 135, 12, 24, 24},
		{"restart catchup", 135, 24, 89, 36},
		{"manual read covers probe", 135, 11, 12, 0},
		{"ordinary cadence covers probe", 135, 23, 24, 0},
		{"shorter reset", 5, 4, 5, 5},
		{"reset after earlier check", 13, 12, 13, 13},
		{"already covered", 13, 13, 14, 0},
		{"failed reset still paused", 13, 13, 25, 25},
		{"unknown reset", 0, 0, 12, 12},
		{"unknown repeated", 0, 12, 24, 24},
		{"reset and periodic coincide", 12, 0, 12, 12},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at := func(h int64) int64 {
				if h == 0 {
					return 0
				}
				return paused + h*hour
			}
			h := rc.QuotaRecheck{ObservedAtMS: paused - 1000, PublishedAtMS: paused, RecheckAtMS: at(tc.reset)}
			if got := quotaRecheckDue(h, at(tc.last), at(tc.now)); got != at(tc.want) {
				t.Fatalf("got %d want %d", got, at(tc.want))
			}
		})
	}
}

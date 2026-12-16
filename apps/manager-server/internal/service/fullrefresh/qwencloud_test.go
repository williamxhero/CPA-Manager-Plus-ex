package fullrefresh

import (
	"context"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
	"testing"
	"time"
)

func TestCloudCadence(t *testing.T) {
	cfg := testutil.NewConfig(t)
	s := Service{Store: testutil.NewStore(t, cfg)}
	source := SourceStatus{Request: SourceRequest{Kind: Credential}, Reason: "qwencloud_quota_unsupported"}
	inv := Inventory{Sources: []SourceStatus{source, source}}
	count := 0
	start := func(context.Context) error { count++; return nil }
	ctx := context.Background()
	s.scheduleCloudAccount(ctx, inv, 1000, 0, start)
	s.scheduleCloudAccount(ctx, Inventory{}, 1000, time.Minute, start)
	if count != 0 {
		t.Fatal("unexpected refresh")
	}
	for _, now := range []int64{1000, 2000, 60999, 61000} {
		s.scheduleCloudAccount(ctx, inv, now, time.Minute, start)
	}
	if count != 2 {
		t.Fatalf("expected two account refreshes, got %d", count)
	}
}

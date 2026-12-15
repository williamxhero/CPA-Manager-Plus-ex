package fullrefresh

import (
	"context"
	"testing"
	"time"

	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
)

func TestCredentialStartFenceRunsWhileCoordinatorIsBusy(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	service := &Service{ctx: ctx, purposes: map[string]Purpose{}}
	started := make(chan StartedObservation, 1)
	service.SubscribeStarted(func(_ context.Context, event StartedObservation) error {
		started <- event
		return nil
	})

	// A sweep admits jobs and then polls their Core status under this lock.
	// The next status RPC may take longer than a worker's acquisition budget.
	service.mu.Lock()
	defer service.mu.Unlock()
	job := cq.Job{ID: "selected-opencode", DeadlineMS: time.Now().Add(time.Second).UnixMilli()}
	service.registerPurpose(Recovery)(job.ID)
	go service.startedCredential(ctx, job)

	select {
	case event := <-started:
		if event.AttemptID != job.ID || event.Purpose != Recovery || event.DeadlineMS != job.DeadlineMS {
			t.Fatalf("incorrect start context: %+v", event)
		}
	case <-ctx.Done():
		t.Fatal("credential start fence waited on coordinator polling")
	}
}

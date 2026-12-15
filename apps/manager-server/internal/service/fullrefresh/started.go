package fullrefresh

import (
	"context"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
)

func (s *Service) SubscribeStarted(observer StartedObserver) {
	if observer == nil {
		return
	}
	s.startedMu.Lock()
	defer s.startedMu.Unlock()
	s.startedObservers = append(s.startedObservers, observer)
}

func (s *Service) registerPurpose(purpose Purpose) func(string) {
	return func(jobID string) {
		s.startedMu.Lock()
		defer s.startedMu.Unlock()
		s.purposes[jobID] = purpose
	}
}

func (s *Service) notifyStarted(ctx context.Context, event StartedObservation) error {
	s.startedMu.Lock()
	event.Purpose = s.purposes[event.AttemptID]
	if event.Purpose == "" {
		event.Purpose = Manual
	}
	observers := append([]StartedObserver(nil), s.startedObservers...)
	s.startedMu.Unlock()
	if s.ctx.Err() != nil {
		return ErrUnavailable
	}
	for _, observer := range observers {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := observer(ctx, event); err != nil {
			return err
		}
	}
	return ctx.Err()
}
func (s *Service) startedCredential(ctx context.Context, job cq.Job) error {
	q := job.Query
	return s.notifyStarted(ctx, StartedObservation{Source: SourceRequest{Kind: Credential, Credential: &q}, AttemptID: job.ID, DeadlineMS: job.DeadlineMS})
}

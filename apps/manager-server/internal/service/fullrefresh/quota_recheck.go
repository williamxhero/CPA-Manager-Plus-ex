package fullrefresh

import (
	"context"
	"encoding/json"
	"reflect"
	"sort"
	"time"

	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	rc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
)

// A newer manual or scheduled acquisition covers the periodic check, but a
// pre-reset read can never consume the provider's earlier reset-time check.
func quotaRecheckDue(h rc.QuotaRecheck, lastStart, now int64) int64 {
	if h.ObservedAtMS <= 0 || h.PublishedAtMS <= 0 || h.PublishedAtMS > now ||
		(h.RecheckAtMS != 0 && h.RecheckAtMS <= h.ObservedAtMS) {
		return 0
	}
	if reset := max(h.RecheckAtMS, h.PublishedAtMS); h.RecheckAtMS > 0 && reset <= now && lastStart < reset {
		return reset
	}
	const interval = int64(12 * time.Hour / time.Millisecond)
	if anchor := max(h.PublishedAtMS, lastStart); anchor <= now-interval {
		return anchor + interval
	}
	return 0
}

// Manager-owned gates may lack a typed deadline. A stored exhausted window
// can schedule a new acquisition but can never release a pause.
func exhaustedWindowReset(row SourceStatus, after int64) int64 {
	q := row.Request.Credential
	var obs cq.CoreObservation
	if q == nil || row.LastSuccess == nil || row.LastSuccess.QueryStatus != "success" ||
		json.Unmarshal([]byte(row.LastSuccess.WindowsJSON), &obs) != nil ||
		obs.SourceVersion != q.SourceVersion || !reflect.DeepEqual(obs.Targets, q.Targets) {
		return 0
	}
	var earliest int64
	for _, w := range obs.Windows {
		if w.Model != "" || w.RemainingFraction != 0 || (w.SourceStatus != "rate-limited" && w.UsedPercent != 100) {
			continue
		}
		reset, err := time.Parse(time.RFC3339Nano, w.ResetAt)
		if err == nil && reset.UnixMilli() > after && (earliest == 0 || reset.UnixMilli() < earliest) {
			earliest = reset.UnixMilli()
		}
	}
	return earliest
}

func (s *Service) quotaRecheckPending(ctx context.Context, q cq.Query, requiredFrom int64) (bool, error) {
	if time.Now().UnixMilli() < requiredFrom {
		return false, nil
	}
	start, err := s.Credential.RecheckQueryStartedAt(ctx, q)
	return start < requiredFrom, err
}

// scheduleQuotaRechecks uses the same source queue and durable terminal credit
// as manual and hourly acquisitions. Core alone interprets the observation.
func (s *Service) scheduleQuotaRechecks(ctx context.Context, inv Inventory, now int64) {
	hints := s.Identity.QuotaRechecks(ctx, inv.connection, inv.Scope)
	if len(hints) == 0 {
		return
	}
	byIndex := make(map[string]SourceStatus, len(hints))
	for _, row := range inv.Sources {
		if q := row.Request.Credential; row.QueryCapable && q != nil && q.AuthIndex != "" {
			byIndex[q.AuthIndex] = row
		}
	}
	type dueSource struct {
		row          SourceStatus
		requiredFrom int64
	}
	due := make(map[string]dueSource, len(hints))
	for _, hint := range hints {
		row, ok := byIndex[hint.AuthIndex]
		if !ok || row.RetryNotBeforeMS > now || hint.ResetID == "" {
			continue
		}
		q := row.Request.Credential
		if hint.Scope != q.Scope || !reflect.DeepEqual(hint.Targets, q.Targets) ||
			hint.SourceVersion != q.SourceVersion || hint.SourceID != q.SourceID || hint.SubjectID != q.SubjectID {
			continue
		}
		start, err := s.Credential.RecheckQueryStartedAt(ctx, *q)
		if err != nil {
			continue
		}
		if hint.RecheckAtMS == 0 {
			hint.RecheckAtMS = exhaustedWindowReset(row, max(hint.ObservedAtMS, start))
		}
		// StartRecheck checks coverage again under the publication lock.
		requiredFrom := quotaRecheckDue(hint, start, min(now, time.Now().UnixMilli()))
		if due[hint.AuthIndex].requiredFrom < requiredFrom {
			due[hint.AuthIndex] = dueSource{row, requiredFrom}
		}
	}
	ordered := make([]dueSource, 0, len(due))
	for _, candidate := range due {
		ordered = append(ordered, candidate)
	}
	sort.Slice(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if a.requiredFrom != b.requiredFrom {
			return a.requiredFrom < b.requiredFrom
		}
		return a.row.AuthIndex < b.row.AuthIndex
	})
	// Bound work in a scheduler cycle. Uncovered sources remain due for the
	// next cycle. The existing shared acquisition budget limits provider I/O.
	const maxRechecksPerCycle = 16
	taken := 0
	for _, candidate := range ordered {
		row := candidate.row
		if ctx.Err() != nil || taken == maxRechecksPerCycle {
			return
		}
		if _, err := s.startKnownSource(ctx, inv, row, row.Request, Recovery, candidate.requiredFrom); err == nil {
			taken++
		}
	}
}

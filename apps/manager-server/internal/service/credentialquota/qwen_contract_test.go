package credentialquota

import (
	"strings"
	"testing"
	"time"

	rc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
)

// The selected Qwen Coding Plan source is the only producer allowed to publish
// these three windows. Its provenance is the configured local CLI profile, not
// an independent selected-key attestation, so an observation that claims
// another identity's provenance is rejected instead of mapped.
func qwenCodingPlanFixture(t *testing.T) (CoreObservation, Source) {
	t.Helper()
	now := time.Now()
	resetAt := now.Add(2 * time.Hour).UTC().Format(time.RFC3339)
	source := Source{
		Binding: Binding{
			Scope:   rc.Scope{InstanceID: "instance", InstanceIncarnation: "incarnation", BootEpoch: "boot"},
			Targets: []rc.Target{{ResourceID: "qwen-resource", Incarnation: "target", IdentityVersion: 1, CredentialVersion: 1, ConfigVersion: 1}},
		},
		SourceVersion:     strings.Repeat("b", 64),
		SourceID:          "qwen-coding-plan",
		SubjectID:         "subject",
		AuthIndex:         "auth-index",
		Protocol:          "qwen-coding-plan-cli",
		State:             "ready",
		AccountProvenance: "configured_cli_profile",
	}
	observation := CoreObservation{
		Binding:             source.Binding,
		SourceVersion:       source.SourceVersion,
		ProtocolVersion:     1,
		TimestampProvenance: "local_cli_acquisition_time",
		ReceivedAtMS:        now.UnixMilli(),
		Protocol:            source.Protocol,
		QueryStatus:         "success",
		ObservedAtMS:        now.UnixMilli(),
		Windows: []Window{
			{Name: "rolling", UsedPercent: 10, RemainingFraction: 0.9, ResetAt: resetAt, SourceStatus: "allowed"},
			{Name: "weekly", UsedPercent: 20, RemainingFraction: 0.8, ResetAt: resetAt, SourceStatus: "allowed"},
			{Name: "monthly", UsedPercent: 30, RemainingFraction: 0.7, ResetAt: resetAt, SourceStatus: "allowed"},
		},
		Complete:          true,
		AccountProvenance: source.AccountProvenance,
		RecoveryEligible:  true,
	}
	return observation, source
}

func TestQwenCodingPlanRequiresSelectedTriple(t *testing.T) {
	observation, source := qwenCodingPlanFixture(t)
	if !valid(observation, source) {
		t.Fatal("complete selected Qwen Coding Plan observation was rejected")
	}
	for _, tc := range []struct {
		name   string
		change func(*CoreObservation)
	}{
		{"missing monthly window", func(o *CoreObservation) { o.Windows = o.Windows[:2] }},
		{"renamed weekly window", func(o *CoreObservation) { o.Windows[1].Name = "1week" }},
		{"legacy primary slot", func(o *CoreObservation) { o.Windows[0].Name = "primary" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			broken, brokenSource := qwenCodingPlanFixture(t)
			tc.change(&broken)
			if valid(broken, brokenSource) {
				t.Fatal("incomplete Qwen window set was accepted as a complete observation")
			}
		})
	}
}

func TestQwenCodingPlanRejectsForeignOrLegacyEvidence(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*CoreObservation, *Source)
	}{
		{"other target incarnation", func(o *CoreObservation, s *Source) {
			o.Binding.Targets = append([]rc.Target(nil), o.Binding.Targets...)
			o.Binding.Targets[0].Incarnation = "other"
			if same(o.Binding, s.Binding) {
				t.Fatal("fixture reused the source target slice")
			}
		}},
		{"other source version", func(o *CoreObservation, s *Source) { o.SourceVersion = strings.Repeat("c", 64) }},
		{"upstream account provenance", func(o *CoreObservation, s *Source) {
			o.AccountProvenance, s.AccountProvenance = "selected_oauth_account", "selected_oauth_account"
		}},
		{"upstream http timestamp", func(o *CoreObservation, s *Source) { o.TimestampProvenance = "upstream_http_date" }},
		{"codex reset credits", func(o *CoreObservation, s *Source) { o.ResetCredits = &ResetCredits{AvailableCount: 1} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			observation, source := qwenCodingPlanFixture(t)
			tc.change(&observation, &source)
			if valid(observation, source) {
				t.Fatal("Qwen observation borrowed another identity's authority")
			}
		})
	}
}

func TestQwenCodingPlanFreshnessFence(t *testing.T) {
	observation, source := qwenCodingPlanFixture(t)
	observation.ObservedAtMS = time.Now().Add(-6 * time.Minute).UnixMilli()
	observation.ReceivedAtMS = observation.ObservedAtMS
	if valid(observation, source) {
		t.Fatal("stale complete Qwen observation was accepted as current")
	}
	// A monthly-only partial is the documented compatibility window: it may
	// display for 45 minutes but never gains recovery authority.
	partial, partialSource := qwenCodingPlanFixture(t)
	partial.Windows = partial.Windows[2:]
	partial.Complete, partial.RecoveryEligible = false, false
	partial.ObservedAtMS = time.Now().Add(-20 * time.Minute).UnixMilli()
	partial.ReceivedAtMS = partial.ObservedAtMS
	if !valid(partial, partialSource) {
		t.Fatal("fresh monthly-only partial Qwen observation was rejected")
	}
	partial.ObservedAtMS = time.Now().Add(-46 * time.Minute).UnixMilli()
	partial.ReceivedAtMS = partial.ObservedAtMS
	if valid(partial, partialSource) {
		t.Fatal("expired monthly-only partial Qwen observation was accepted")
	}
}

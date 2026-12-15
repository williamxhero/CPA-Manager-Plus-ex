package credentialquota

import "testing"

func TestVerifiedSingleWeeklyCodex(t *testing.T) {
	o, s := qwenCodingPlanFixture(t)
	s.Protocol, s.AccountProvenance = "codex-oauth-wham", "selected_oauth_account"
	o.Protocol, o.AccountProvenance, o.TimestampProvenance = s.Protocol, s.AccountProvenance, "upstream_http_date"
	o.Windows = o.Windows[:1]
	o.Windows[0].Name, o.Windows[0].LimitWindowSeconds = "primary", 604800
	o.WindowInventoryComplete = new(true)
	for _, plan := range []codexPlan{"pro", "plus", "prolite"} {
		o.PlanType = plan
		if !valid(o, s) {
			t.Fatalf("rejected complete %s weekly read", plan)
		}
	}
	o.Windows[0].LimitWindowSeconds = 18000
	if valid(o, s) {
		t.Fatal("accepted wrong duration")
	}
	o.Windows[0].LimitWindowSeconds = 604800
	o.WindowInventoryComplete = nil
	if valid(o, s) {
		t.Fatal("accepted missing window inventory")
	}
}

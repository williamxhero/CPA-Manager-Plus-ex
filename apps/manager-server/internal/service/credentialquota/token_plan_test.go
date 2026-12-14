package credentialquota

import "testing"

func TestTokenPlanMonthlyObservation(t *testing.T) {
	o, s := qwenCodingPlanFixture(t)
	s.Protocol = "qwen-token-plan-cli"
	o.Protocol = s.Protocol
	o.Windows = o.Windows[2:]
	if !valid(o, s) {
		t.Fatal("fresh Token Plan monthly evidence rejected")
	}
	o.Windows[0].Name = "weekly"
	if valid(o, s) {
		t.Fatal("non-monthly Token Plan evidence accepted")
	}
	o.Windows[0].Name = "monthly"
	o.TimestampProvenance = "upstream_http_date"
	if valid(o, s) {
		t.Fatal("foreign timestamp accepted")
	}
}

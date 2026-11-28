package balancematch_test

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/balancematch"
)

func TestLegacyHostRouting(t *testing.T) {
	lookups := 0
	m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
		LookupIP: func(context.Context, string) ([]net.IPAddr, error) { lookups++; return nil, nil },
	}})
	for _, tc := range []struct{ base, adapter, endpoint, entry string }{
		{"https://layso.ai/v1", "layso_billing_web_v1", "https://layso.ai/dashboard/models", "/usage-service/official-balance/web-enrollment"},
		{"https://api.layso.ai/v1", "layso_billing_web_v1", "https://layso.ai/dashboard/models", "/usage-service/official-balance/web-enrollment"},
		{"https://api.liangrekui.com/v1", "newapi-browser-session-v1", "https://api.liangrekui.com/api/user/self", "/usage-service/official-balance"},
		{"https://code28.ccwu.cc/v1", "newapi-browser-session-v1", "https://code28.ccwu.cc/api/user/self", "/usage-service/official-balance"},
	} {
		out := m.Detect(t.Context(), tc.base, credential)
		raw, err := json.Marshal(out)
		if err != nil || strings.Contains(string(raw), credential) {
			t.Fatal("unsafe matcher response")
		}
		var wire map[string]any
		if err := json.Unmarshal(raw, &wire); err != nil {
			t.Fatal("invalid matcher response")
		}
		if out.Status != "needs_web_enrollment" || out.Adapter != tc.adapter || out.Endpoint != tc.endpoint || out.Confidence != 100 || out.Reason != "browser_session_required" || wire["enrollmentEntry"] != tc.entry || out.Applied || len(out.Candidates) != 0 || lookups != 0 {
			t.Fatalf("incorrect or network-active web discovery for %s", tc.base)
		}
	}
	if out := m.Detect(t.Context(), "https://api-top.com/v1", credential); out.Status != "unmatched" || len(out.Candidates) != 1 || out.Candidates[0].Evidence.URL != "https://api-top.com/api/usage/token/" || lookups != 1 {
		t.Fatal("api-top must prove token usage with one token probe, never a browser or alternate API-key probe")
	}
}

package balancematch

import (
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
)

// Only the token endpoint has been observed on these relay hosts. The limit
// reduces requests; it is not a fingerprint or a match by itself.
func TestNewAPIRestrictedRelayHostsProbeOnlyTheTokenEndpoint(t *testing.T) {
	for _, host := range []string{"api-top.com", "api.layso.ai", "kele520.com", "api.liangrekui.com"} {
		got := probesForHost(host)
		if len(got) != 1 || got[0].adapter != balance.NewAPITokenUsageV1 || got[0].path != balance.NewAPITokenUsagePath {
			t.Fatalf("%s probes beyond the token endpoint: %+v", host, got)
		}
	}
	for _, host := range []string{"relay.example.com", "api-top.com.example.com"} {
		if got := probesForHost(host); len(got) != len(candidates) {
			t.Fatalf("unverified host lost candidates: %s %+v", host, got)
		}
	}
}

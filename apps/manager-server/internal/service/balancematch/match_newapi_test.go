package balancematch_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/balancematch"
)

// The four relay hosts are enrolled under different base URLs, so the matcher
// must identify them from a live read-only GET, never from the hostname.
func TestRelayHostIsNotFingerprinted(t *testing.T) {
	for _, host := range []string{"api-top.com", "kele520.com", "api.layso.ai", "api.liangrekui.com"} {
		m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
			LookupIP: func(context.Context, string) ([]net.IPAddr, error) { t.Fatal("no lookup expected"); return nil, nil },
		}})
		out := m.Detect(context.Background(), "https://"+host+"/v1", "")
		// The two enrolled hosts have a separate browser fallback, never a
		// token match. TestTokenFirstHostsKeepEnrollmentFallback covers its URL.
		if host == "api.layso.ai" || host == "api.liangrekui.com" {
			if out.Status != "needs_web_enrollment" || out.Adapter == balance.NewAPITokenUsageV1 || out.EnrollmentEntry == "" {
				t.Fatalf("%s did not require enrollment: %+v", host, out)
			}
			continue
		}
		if out.Status != "unmatched" || out.Reason != "credential_unavailable" || out.Adapter != "" {
			t.Fatalf("%s matched without a contract probe: %+v", host, out)
		}
	}
}

func TestNewAPITokenUsageContractMatches(t *testing.T) {
	body, err := readFixture(t, "../../balance/testdata/newapi-token-usage-unlimited.json")
	if err != nil {
		t.Fatal(err)
	}
	var probes []string
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		probes = append(probes, r.URL.Path)
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+credential {
			t.Error("probe must use GET with the bound credential")
		}
		if r.URL.Path != balance.NewAPITokenUsagePath {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, credential)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, body)
	}))
	defer s.Close()
	m := balancematch.New(nil, balancematch.Options{Network: localNetwork(s), HostInterval: time.Millisecond})
	base := strings.Replace(s.URL, "127.0.0.1", "relay.example.com", 1)
	out := m.Detect(context.Background(), base+"/v1", credential)
	if out.Status != "matched" || out.Adapter != balance.NewAPITokenUsageV1 || out.Endpoint != base+balance.NewAPITokenUsagePath {
		t.Fatalf("relay contract not matched: %+v", out)
	}
	if out.Confidence != 100 || out.Evidence == nil || out.Evidence.NativeQuotaState != "unlimited" {
		t.Fatalf("native quota must preserve the unlimited state: %+v", out)
	}
	if fields := strings.Join(out.Evidence.Fields, ","); fields != "code,data.object,data.unlimited_quota" {
		t.Fatalf("missing evidence fields: %q", fields)
	}
	if got := strings.Join(probes, ","); got != "/user/balance,/payment/checklist,/v1/usage,/api/usage/token/" {
		t.Fatalf("unexpected probe order or retry: %s", got)
	}
}

func TestNewAPITokenUsageContractRejectsUnprovenBody(t *testing.T) {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == balance.NewAPITokenUsagePath {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"code":true,"data":{"object":"user_usage","total_available":1}}`)
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer s.Close()
	m := balancematch.New(nil, balancematch.Options{Network: localNetwork(s), HostInterval: time.Millisecond})
	out := m.Detect(context.Background(), s.URL, credential)
	if out.Status != "unmatched" || out.Reason != "no_usable_candidate" || out.Adapter != "" {
		t.Fatalf("unproven body matched: %+v", out)
	}
}

func readFixture(t *testing.T, path string) (string, error) {
	t.Helper()
	raw, err := os.ReadFile(path)
	return string(raw), err
}

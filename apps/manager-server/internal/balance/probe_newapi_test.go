package balance_test

import (
	"context"
	"crypto/x509"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
)

// Sanitized fixture captured from the live NewAPI token-usage contract with
// synthetic values. It records the wire shape only; no host, token, account or
// live amount is stored here.
func newAPITokenUsageFixture(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	return string(raw)
}

func newAPIProbeTarget(t *testing.T, path string, code int, body string) (balance.QueryTarget, balance.NetworkOptions) {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer SYNTHETIC-PROBE-KEY" {
			t.Error("probe must use GET with the bound credential")
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	return balance.QueryTarget{
			Adapter:        balance.NewAPITokenUsageV1,
			EndpointURL:    strings.Replace(srv.URL, "https://127.0.0.1", "https://relay.example.com", 1) + path,
			PrivateTargets: []string{"127.0.0.1"},
			CredentialRef:  "synthetic-ref",
		}, balance.NetworkOptions{
			RootCAs: roots,
			// The probe never grants a private-target exception: resolve to a
			// public address and dial the local TLS fixture instead.
			LookupIP: func(context.Context, string) ([]net.IPAddr, error) {
				return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
			},
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
			},
		}
}

func TestProbeNewAPITokenUsageMatchesObservedContract(t *testing.T) {
	target, network := newAPIProbeTarget(t, balance.NewAPITokenUsagePath, http.StatusOK, newAPITokenUsageFixture(t, "newapi-token-usage-unlimited.json"))
	out := balance.ProbeMonetarySource(t.Context(), target.Adapter, target.EndpointURL, "SYNTHETIC-PROBE-KEY", network)
	if out.Status != http.StatusOK || !out.JSON || out.Reason != "" {
		t.Fatalf("unexpected probe result: %+v", out)
	}
	if out.Semantic != "key_remaining" {
		t.Fatalf("native quota must not be reported as money: %+v", out)
	}
	fields := strings.Join(out.Fields, ",")
	for _, want := range []string{"data.object", "data.total_available", "data.unlimited_quota"} {
		if !strings.Contains(fields, want) {
			t.Fatalf("missing %q in evidence fields %q", want, fields)
		}
	}
}

func TestProbeNewAPITokenUsageRejectsUnprovenContracts(t *testing.T) {
	unlimited := newAPITokenUsageFixture(t, "newapi-token-usage-unlimited.json")
	cases := []struct {
		name, path, body string
		code             int
		reason           string
	}{
		{"wrong-path", "/api/user/self", `{"code":true,"data":{"object":"token_usage","total_available":1}}`, http.StatusOK, "invalid_endpoint"},
		{"auth", balance.NewAPITokenUsagePath, `{"code":false,"message":"unauthorized","data":{}}`, http.StatusUnauthorized, "upstream_status"},
		{"code-false", balance.NewAPITokenUsagePath, `{"code":false,"data":{"object":"token_usage","total_available":1,"unlimited_quota":false}}`, http.StatusOK, "contract_mismatch"},
		{"code-string", balance.NewAPITokenUsagePath, `{"code":"true","data":{"object":"token_usage","total_available":1,"unlimited_quota":false}}`, http.StatusOK, "contract_mismatch"},
		{"object-mismatch", balance.NewAPITokenUsagePath, `{"code":true,"data":{"object":"user_usage","total_available":1}}`, http.StatusOK, "contract_mismatch"},
		{"fractional-quota", balance.NewAPITokenUsagePath, `{"code":true,"data":{"object":"token_usage","total_available":1.5,"unlimited_quota":false}}`, http.StatusOK, "contract_mismatch"},
		{"quota-missing", balance.NewAPITokenUsagePath, `{"code":true,"data":{"object":"token_usage","unlimited_quota":false}}`, http.StatusOK, "contract_mismatch"},
		{"quota-string", balance.NewAPITokenUsagePath, `{"code":true,"data":{"object":"token_usage","total_available":"100","unlimited_quota":false}}`, http.StatusOK, "contract_mismatch"},
		{"duplicate-code", balance.NewAPITokenUsagePath, `{"code":true,"code":false,"data":{"object":"token_usage","total_available":1}}`, http.StatusOK, "contract_mismatch"},
		{"error-envelope", balance.NewAPITokenUsagePath, `{"code":true,"error":{"message":"failed"},"data":{"object":"token_usage","total_available":1}}`, http.StatusOK, "contract_mismatch"},
		{"html", balance.NewAPITokenUsagePath, `<html>SYNTHETIC-CANARY</html>`, http.StatusOK, "contract_mismatch"},
		{"trailing", balance.NewAPITokenUsagePath, unlimited + `{}`, http.StatusOK, "contract_mismatch"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target, network := newAPIProbeTarget(t, tc.path, tc.code, tc.body)
			out := balance.ProbeMonetarySource(t.Context(), target.Adapter, target.EndpointURL, "SYNTHETIC-PROBE-KEY", network)
			if out.Reason != tc.reason || len(out.Fields) != 0 || out.Semantic != "" {
				t.Fatalf("accepted unproven contract: %+v", out)
			}
		})
	}
}

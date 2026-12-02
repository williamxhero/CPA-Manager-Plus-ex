package balancematch_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/balancematch"
)

// startHostTLS serves handler from a certificate for the exact host, so the
// pinned transport can dial a relabeled public host at a local fixture.
func startHostTLS(t *testing.T, host string, handler http.Handler) (*httptest.Server, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: host},
		DNSNames:              []string{host},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewUnstartedServer(handler)
	s.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s, "https://" + host
}

type enrollmentCase struct{ base, adapter, endpoint, entry string }

// assertEnrollment checks the legacy fingerprint answer: an enrollment entry,
// no upstream work and no credential echo.
func assertEnrollment(t *testing.T, out balancematch.Result, tc enrollmentCase) {
	t.Helper()
	raw, err := json.Marshal(out)
	if err != nil || strings.Contains(string(raw), credential) {
		t.Fatal("unsafe matcher response")
	}
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal("invalid matcher response")
	}
	if out.Status != "needs_web_enrollment" || out.Adapter != tc.adapter || out.Endpoint != tc.endpoint || out.Confidence != 100 || out.Reason != "browser_session_required" || wire["enrollmentEntry"] != tc.entry || out.Applied || len(out.Candidates) != 0 {
		t.Fatalf("incorrect web enrollment answer for %s: %+v", tc.base, out)
	}
}

// These paid-access hosts expose no verified key-readable contract, so discovery
// answers from the legacy fingerprint (work/legacy-balance-matcher) without
// probing.
func TestLegacyEnrollmentHosts(t *testing.T) {
	lookups := 0
	m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
		LookupIP: func(context.Context, string) ([]net.IPAddr, error) { lookups++; return nil, nil },
	}})
	for _, tc := range []enrollmentCase{
		{"https://layso.ai/v1", "layso_billing_web_v1", "https://layso.ai/dashboard/models", "/usage-service/official-balance/web-enrollment"},
		{"https://code28.ccwu.cc/v1", "newapi-browser-session-v1", "https://code28.ccwu.cc/api/user/self", "/usage-service/official-balance"},
	} {
		assertEnrollment(t, m.Detect(t.Context(), tc.base, credential), tc)
		if lookups != 0 {
			t.Fatal("enrollment fingerprint must not touch the network")
		}
	}
}

// api.layso.ai and api.liangrekui.com answer the read-only token GET (#108), so
// they keep that probe first and fall back to their legacy enrollment entry only
// when the token read cannot prove a recharge balance.
func TestTokenFirstHostsKeepEnrollmentFallback(t *testing.T) {
	cases := []enrollmentCase{
		{"https://api.layso.ai/v1", "layso_billing_web_v1", "https://layso.ai/dashboard/models", "/usage-service/official-balance/web-enrollment"},
		{"https://api.liangrekui.com/v1", "newapi-browser-session-v1", "https://api.liangrekui.com/api/user/self", "/usage-service/official-balance"},
	}
	for _, tc := range cases {
		t.Run("no credential"+tc.base, func(t *testing.T) {
			lookups := 0
			m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
				LookupIP: func(context.Context, string) ([]net.IPAddr, error) { lookups++; return nil, nil },
			}})
			// No bound key to read with: the fallback is the only answer.
			assertEnrollment(t, m.Detect(t.Context(), tc.base, ""), tc)
			if lookups != 0 {
				t.Fatal("fallback must not probe without a credential")
			}
		})
		t.Run("unreachable token read"+tc.base, func(t *testing.T) {
			lookups := 0
			m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
				LookupIP: func(context.Context, string) ([]net.IPAddr, error) { lookups++; return nil, nil },
			}})
			// One bounded token probe, then the legacy fallback.
			assertEnrollment(t, m.Detect(t.Context(), tc.base, credential), tc)
			if lookups != 1 {
				t.Fatalf("wanted exactly one token probe, got %d", lookups)
			}
		})
	}
}

// A usable token read keeps #108 evidence untouched: the fallback only answers
// when the probe carries no recharge amount.
func TestTokenFirstHostsKeepUsableTokenEvidence(t *testing.T) {
	const finite = `{"code":true,"data":{"object":"token_usage","total_granted":9700,"total_used":98,"total_available":9602,"unlimited_quota":false}}`
	const unlimited = `{"code":true,"data":{"object":"token_usage","total_granted":9700,"total_used":98,"total_available":9602,"unlimited_quota":true}}`
	for _, tc := range []enrollmentCase{
		{"https://api.layso.ai/v1", "layso_billing_web_v1", "https://layso.ai/dashboard/models", "/usage-service/official-balance/web-enrollment"},
		{"https://api.liangrekui.com/v1", "newapi-browser-session-v1", "https://api.liangrekui.com/api/user/self", "/usage-service/official-balance"},
	} {
		host := strings.TrimSuffix(strings.TrimPrefix(tc.base, "https://"), "/v1")
		var response atomic.Value
		s, _ := startHostTLS(t, host, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != balance.NewAPITokenUsagePath || r.Header.Get("Authorization") != "Bearer "+credential {
				t.Error("unexpected token-usage request")
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, response.Load().(string))
		}))
		m := balancematch.New(nil, balancematch.Options{Network: localNetwork(s), HostInterval: time.Millisecond})
		t.Run("finite"+host, func(t *testing.T) {
			response.Store(finite)
			out := m.Detect(t.Context(), tc.base, credential)
			if out.Status != "matched" || out.Adapter != balance.NewAPITokenUsageV1 || out.EnrollmentEntry != "" || out.Endpoint != "https://"+host+balance.NewAPITokenUsagePath || out.Evidence == nil || out.Evidence.Source != "probe" || out.Evidence.Status != http.StatusOK || out.Evidence.NativeQuotaState != "finite" || len(out.Candidates) != 1 {
				t.Fatalf("a usable token read must stay a token match: %+v", out)
			}
		})
		t.Run("unlimited"+host, func(t *testing.T) {
			response.Store(unlimited)
			// An unlimited key cannot prove a recharge balance.
			assertEnrollment(t, m.Detect(t.Context(), tc.base, credential), tc)
		})
	}
}

// A host outside the enrollment table keeps the #108 token-only contract.
func TestTokenOnlyHostsNeverAnswerWithEnrollment(t *testing.T) {
	lookups := 0
	m := balancematch.New(nil, balancematch.Options{Network: balance.NetworkOptions{
		LookupIP: func(context.Context, string) ([]net.IPAddr, error) { lookups++; return nil, nil },
	}})
	for _, host := range []string{"api-top.com", "kele520.com"} {
		base := "https://" + host + "/v1"
		before := lookups
		out := m.Detect(t.Context(), base, credential)
		if out.Status != "unmatched" || out.EnrollmentEntry != "" || len(out.Candidates) != 1 || out.Candidates[0].Evidence.URL != strings.TrimSuffix(base, "/v1")+balance.NewAPITokenUsagePath || lookups != before+1 {
			t.Fatalf("verified token host must stay on the single token probe: %s %+v", base, out)
		}
	}
}

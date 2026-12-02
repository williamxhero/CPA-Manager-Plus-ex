package balancematch_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/balancematch"
)

func TestNewAPIMatchEvidence(t *testing.T) {
	// Success envelope and field types from the same read-only GET on all
	// four relays. All values are synthetic; the finite variant tests the
	// existing NewAPI contract for finite keys.
	const unlimited = `{"code":true,"data":{"object":"token_usage","total_available":9602,"total_granted":9700,"total_used":98,"unlimited_quota":true}}`
	const finite = `{"code":true,"data":{"object":"token_usage","total_available":9602,"total_granted":9700,"total_used":98,"unlimited_quota":false}}`
	for _, tc := range []struct {
		name, body, contentType, wantState string
		status                             int
	}{
		{"unlimited placeholder is not remaining", unlimited, "application/json", "unlimited", 200},
		{"finite native remaining", finite, "application/json", "finite", 200},
		{"not necessarily JSON", finite, "text/plain", "", 200},
		{"not granted or used", strings.Replace(finite, `"total_available":9602,`, "", 1), "application/json", "", 200},
		{"missing finite-unlimited discriminator", strings.Replace(finite, `,"unlimited_quota":false`, "", 1), "application/json", "", 200},
		{"wrong protocol", strings.Replace(finite, `"token_usage"`, `"wallet"`, 1), "application/json", "", 200},
		{"ambiguous quota", strings.Replace(finite, `"total_available":9602`, `"total_available":9602,"TOTAL_AVAILABLE":1`, 1), "application/json", "", 200},
		{"failed envelope", strings.Replace(finite, `"code":true`, `"code":false`, 1), "application/json", "", 200},
		{"unauthorized is final", finite, "application/json", "", 401},
		{"rate limited is final", finite, "application/json", "", 429},
		{"redirect forbidden", finite, "application/json", "", 307},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const path = "/api/usage/token/"
			var calls atomic.Int32
			target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("redirect followed") }))
			defer target.Close()
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != path {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				calls.Add(1)
				if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer "+credential || r.Header.Get("New-Api-User") != "" || r.URL.RawQuery != "" {
					t.Error("wrong token-usage request")
				}
				w.Header().Set("Content-Type", tc.contentType)
				w.Header().Set("Retry-After", "0")
				w.Header().Set("Location", target.URL)
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer s.Close()
			m := balancematch.New(nil, balancematch.Options{Network: localNetwork(s), HostInterval: time.Millisecond})
			out := m.Detect(t.Context(), s.URL+"/v1", credential)
			if calls.Load() != 1 {
				t.Fatalf("wanted one token-usage GET, got %d", calls.Load())
			}
			if tc.wantState == "" {
				if out.Status != "unmatched" || out.Evidence != nil || out.Applied {
					t.Fatalf("unsafe match: %+v", out)
				}
				return
			}
			if out.Status != "matched" || out.Adapter != balance.NewAPITokenUsageV1 || out.Endpoint != s.URL+path || out.Confidence != 100 || out.Evidence == nil || out.Evidence.Status != 200 {
				t.Fatalf("missing proven NewAPI match: %+v", out)
			}
			raw, err := json.Marshal(out)
			if err != nil {
				t.Fatal(err)
			}
			got := string(raw)
			if !strings.Contains(got, `"nativeQuotaState":"`+tc.wantState+`"`) || strings.Contains(got, credential) || strings.Contains(got, "9602") || strings.Contains(got, target.URL) {
				t.Fatalf("evidence not state-only: %s", got)
			}
			fields := strings.Join(out.Evidence.Fields, ",")
			if !strings.Contains(fields, "data.unlimited_quota") || strings.Contains(fields, "data.total_available") != (tc.wantState == "finite") || strings.Contains(fields, "total_granted") || strings.Contains(fields, "total_used") {
				t.Fatalf("wrong contract evidence: %s", fields)
			}
		})
	}
}

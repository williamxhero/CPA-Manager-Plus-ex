package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestServerCompatV8InternalStreamingProxy(t *testing.T) {
	const policyPath = "/v8/management/internal-streaming"
	const cachePath = policyPath + "/cache"
	const coreKey = "synthetic-core-management-key"
	const putBody = `{"mode":"auto","idle-timeout":"5m","compatibility-cache-ttl":"24h","providers":{"a":{"mode":"off","exclude-models":["same-model"]},"b":{"mode":"auto","exclude-models":[]}}}`
	const id = "4a1915517b801a981e5c9f4fa9c984efcb40ab9ff1c5475399feff3a444c16e4"
	type upstream struct{ method, path, query, body string }
	calls := make(chan upstream, 16)
	cpa := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+coreKey || r.Header.Get("Cookie") != "" || r.Header.Get("X-Management-Key") != "" {
			t.Error("Core did not receive its saved management key as the sole credential")
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		calls <- upstream{r.Method, r.URL.Path, r.URL.RawQuery, string(body)}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public")
		if string(body) == `{"mode":"invalid"}` {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":"invalid policy"}`)
			return
		}
		_, _ = io.WriteString(w, `{"status":"ok"}`)
	}))
	t.Cleanup(cpa.Close)
	handler, _ := newCompatHandler(t, testutil.NewConfig(t), &store.Setup{
		CPAUpstreamURL: cpa.URL, ManagementKey: coreKey, Queue: "usage", PopSide: "right",
	})

	for _, tc := range []struct {
		name, method, path, query, key, body string
		status                               int
		forwarded                            bool
	}{
		{"read effective policy", http.MethodGet, policyPath, "", testutil.AdminKey, "", 200, true},
		{"save two isolated overrides", http.MethodPut, policyPath, "", testutil.AdminKey, putBody, 200, true},
		{"preserve Core validation error", http.MethodPut, policyPath, "", testutil.AdminKey, `{"mode":"invalid"}`, 400, true},
		{"clear one", http.MethodDelete, cachePath, "id=" + id, testutil.AdminKey, "", 200, true},
		{"clear all", http.MethodDelete, cachePath, "all=true", testutil.AdminKey, "", 200, true},
		{"unauthenticated read", http.MethodGet, policyPath, "", "", "", 401, false},
		{"caller Core key is not Manager admin", http.MethodPut, policyPath, "", coreKey, putBody, 401, false},
		{"unauthenticated clear", http.MethodDelete, cachePath, "all=true", "", "", 401, false},
		{"no cache mutation on GET", http.MethodGet, cachePath, "all=true", testutil.AdminKey, "", 405, false},
		{"no policy mutation on PATCH", http.MethodPatch, policyPath, "", testutil.AdminKey, putBody, 405, false},
		{"ambiguous cache scope", http.MethodDelete, cachePath, "id=" + id + "&all=true", testutil.AdminKey, "", 400, false},
		{"missing cache scope", http.MethodDelete, cachePath, "", testutil.AdminKey, "", 400, false},
		{"unknown cache parameter", http.MethodDelete, cachePath, "all=true&extra=yes", testutil.AdminKey, "", 400, false},
		{"unknown policy parameter", http.MethodGet, policyPath, "extra=yes", testutil.AdminKey, "", 400, false},
		{"unregistered sibling", http.MethodDelete, policyPath + "/other", "all=true", testutil.AdminKey, "", 404, false},
		{"trailing slash", http.MethodDelete, cachePath + "/", "all=true", testutil.AdminKey, "", 404, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := tc.path
			if tc.query != "" {
				target += "?" + tc.query
			}
			req := httptest.NewRequest(tc.method, target, strings.NewReader(tc.body))
			if tc.key != "" {
				req.Header.Set("Authorization", "Bearer "+tc.key)
			}
			req.Header.Set("Cookie", "session=synthetic")
			req.Header.Set("X-Management-Key", "synthetic")
			req.Header.Set("Content-Type", "application/json")
			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)
			if rr.Code != tc.status {
				t.Fatalf("status=%d, want %d", rr.Code, tc.status)
			}
			if tc.path == policyPath || tc.path == cachePath {
				if got := rr.Header().Get("Cache-Control"); got != "no-store" {
					t.Errorf("Cache-Control = %q, want no-store", got)
				}
			}
			select {
			case got := <-calls:
				want := upstream{tc.method, tc.path, tc.query, tc.body}
				if !tc.forwarded || got != want {
					t.Errorf("forwarded %+v, want %+v (permitted: %t)", got, want, tc.forwarded)
				}
			default:
				if tc.forwarded {
					t.Error("request did not reach Core")
				}
			}
		})
	}
}

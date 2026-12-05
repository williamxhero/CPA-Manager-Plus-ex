// Package balancematch discovers a balance contract without starting a balance
// job, observing a balance, or participating in any pause policy.
package balancematch

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/officialbalance"
)

type Request struct {
	Binding officialbalance.Binding `json:"binding"`
	Apply   bool                    `json:"apply,omitempty"`
}

type Result struct {
	Status          string      `json:"status"`
	Adapter         string      `json:"adapter,omitempty"`
	Endpoint        string      `json:"endpoint,omitempty"`
	Confidence      int         `json:"confidence"`
	Evidence        *Evidence   `json:"evidence,omitempty"`
	Candidates      []Candidate `json:"candidates"`
	Reason          string      `json:"reason,omitempty"`
	Applied         bool        `json:"applied"`
	ApplyReason     string      `json:"applyReason,omitempty"`
	EnrollmentEntry string      `json:"enrollmentEntry,omitempty"`
}

type Candidate struct {
	Adapter  string   `json:"adapter"`
	Evidence Evidence `json:"evidence"`
}

type Evidence struct {
	Source           string    `json:"source"`
	Host             string    `json:"host"`
	Adapter          string    `json:"adapter"`
	URL              string    `json:"url"`
	Status           int       `json:"status"` // 0 means no HTTP response (including fingerprints).
	Fields           []string  `json:"matchedFields"`
	NativeQuotaState string    `json:"nativeQuotaState,omitempty"`
	Timestamp        time.Time `json:"timestamp"`
	Score            int       `json:"score"`
	Reason           string    `json:"reason,omitempty"`
}

const threshold = 90

type probeCandidate struct{ adapter, path, exact, suffix string }

var newAPITokenUsage = probeCandidate{adapter: balance.NewAPITokenUsageV1, path: balance.NewAPITokenUsagePath}

var candidates = []probeCandidate{
	{"deepseek", "/user/balance", "api.deepseek.com", "deepseek.com"},
	{"deepinfra", "/payment/checklist", "api.deepinfra.com", "deepinfra.com"},
	{balance.OpenAICompatUsageV1, balance.OpenAICompatUsagePath, "wawapii.com", ""},
	// Relay hosts in the NewAPI family expose a read-only native quota contract
	// on an inference key. No host is fingerprinted: the contract must be
	// observed, and quota is never converted into money here.
	newAPITokenUsage,
}

func probesForHost(host string) []probeCandidate {
	switch host {
	case "api-top.com", "api.layso.ai", "kele520.com", "api.liangrekui.com":
		// Only the token endpoint has been verified with the bound keys on
		// these hosts. This limits requests; it does not confer a match.
		return []probeCandidate{newAPITokenUsage}
	default:
		return candidates
	}
}

// Preserved from work/legacy-balance-matcher: these paid-access hosts expose no
// verified key-readable quota contract, so discovery answers with the enrollment
// entry the browser-session flow needs instead of probing with the bound
// credential.
//
// api.layso.ai and api.liangrekui.com also answer the read-only token GET (#108),
// so they probe first and only fall back to their legacy enrollment entry when
// that read cannot prove a recharge balance (no credential, no usable response,
// or an unlimited key). probeFirst records that order per host; it never
// changes a token read that does prove an amount.
type enrollmentCandidate struct {
	adapter, path, exact, entry string
	probeFirst                  bool
}

var enrollments = []enrollmentCandidate{
	{balance.LaysoBillingWebV1, balance.LaysoBillingPath, "layso.ai", "/usage-service/official-balance/web-enrollment", false},
	{balance.LaysoBillingWebV1, balance.LaysoBillingPath, "api.layso.ai", "/usage-service/official-balance/web-enrollment", true},
	{balance.NewAPIBrowserSessionV1, balance.NewAPIBrowserSessionPath, "api.liangrekui.com", "/usage-service/official-balance", true},
	{balance.NewAPIBrowserSessionV1, balance.NewAPIBrowserSessionPath, "code28.ccwu.cc", "/usage-service/official-balance", false},
}

func enrollmentFor(host string) (enrollmentCandidate, bool) {
	for _, c := range enrollments {
		if host == c.exact {
			return c, true
		}
	}
	return enrollmentCandidate{}, false
}

// enrollmentAnswer is the legacy fingerprint answer: static evidence, no
// upstream work, and no credential. A browser-session entry is valid only from
// its exact enrolled origin; the layso answer publishes the billing page itself.
func enrollmentAnswer(c enrollmentCandidate, origin, host string) Result {
	endpoint := origin + c.path
	if c.adapter == balance.LaysoBillingWebV1 {
		endpoint = balance.LaysoBillingPage
	}
	out := resultFrom(Evidence{Source: "fingerprint", Host: host, Adapter: c.adapter, URL: endpoint, Fields: []string{}, Timestamp: time.Now().UTC(), Score: 100}, []Candidate{})
	out.Status, out.Reason, out.EnrollmentEntry = "needs_web_enrollment", "browser_session_required", c.entry
	return out
}

// provesRechargeBalance reports whether a matched token read carries an amount.
// An unlimited key answers 200 with a placeholder total, so it cannot prove a
// recharge balance by itself.
func provesRechargeBalance(e Evidence) bool { return e.NativeQuotaState == "finite" }

type Options struct {
	Network       balance.NetworkOptions
	MaxConcurrent int
	Deadline      time.Duration
	HostInterval  time.Duration
}

type Matcher struct {
	official *officialbalance.Service
	options  Options
	slots    chan struct{}
	hosts    hostLimiter
}

func New(official *officialbalance.Service, options Options) *Matcher {
	if options.MaxConcurrent <= 0 {
		options.MaxConcurrent = 4
	}
	if options.Deadline <= 0 {
		options.Deadline = 10 * time.Second
	}
	if options.HostInterval <= 0 {
		options.HostInterval = 250 * time.Millisecond
	}
	return &Matcher{official: official, options: options, slots: make(chan struct{}, options.MaxConcurrent)}
}

func unmatched(reason string) Result {
	return Result{Status: "unmatched", Reason: reason, Candidates: []Candidate{}}
}

func (m *Matcher) Match(ctx context.Context, req Request) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, m.options.Deadline)
	defer cancel()
	select {
	case m.slots <- struct{}{}:
		defer func() { <-m.slots }()
	default:
		return unmatched("match_busy"), nil
	}
	access, err := m.official.ResolveMatchAccess(ctx, req.Binding)
	if errors.Is(err, officialbalance.ErrMatchAccess) {
		return unmatched("access_unavailable"), nil
	}
	if err != nil {
		return Result{}, err
	}
	out := m.detect(ctx, access.BaseURL, access.Credential)
	if !req.Apply || out.Status != "matched" {
		return out, nil
	}
	if access.Credential == "" {
		out.ApplyReason = "credential_unavailable"
		return out, nil
	}
	if err := m.official.ConfigureMatch(ctx, access, out.Adapter, out.Endpoint); err != nil {
		if errors.Is(err, officialbalance.ErrMatchManual) {
			out.ApplyReason = "manual_configuration"
			return out, nil
		}
		return Result{}, err
	}
	out.Applied = true
	return out, nil
}

// Detect is the matching seam for an already-resolved access; HTTP callers
// must use Match so a client cannot supply either the probe URL or credential.
func (m *Matcher) Detect(ctx context.Context, baseURL, credential string) Result {
	ctx, cancel := context.WithTimeout(ctx, m.options.Deadline)
	defer cancel()
	select {
	case m.slots <- struct{}{}:
		defer func() { <-m.slots }()
	default:
		return unmatched("match_busy")
	}
	return m.detect(ctx, baseURL, credential)
}

func (m *Matcher) detect(ctx context.Context, baseURL, credential string) Result {
	origin, host := balance.MatchSourceOrigin(baseURL)
	// Do not reflect userinfo, arbitrary paths or a credential embedded in a
	// misconfigured origin. Field names and failure reasons below are static.
	if origin == "" || credential != "" && strings.Contains(strings.ToLower(origin), strings.ToLower(credential)) {
		return unmatched("invalid_base_url")
	}
	for _, c := range candidates {
		if host != c.exact && (c.suffix == "" || !strings.HasSuffix(host, "."+c.suffix)) {
			continue
		}
		endpoint := origin + c.path
		return resultFrom(Evidence{Source: "fingerprint", Host: host, Adapter: c.adapter, URL: endpoint, Fields: []string{}, Timestamp: time.Now().UTC(), Score: 100}, []Candidate{})
	}
	enrollment, enrolled := enrollmentFor(host)
	if enrolled && enrollment.adapter != balance.LaysoBillingWebV1 && origin != "https://"+host {
		return unmatched("invalid_base_url")
	}
	if enrolled && !enrollment.probeFirst {
		return enrollmentAnswer(enrollment, origin, host)
	}
	if credential == "" {
		// No key to read: the legacy enrollment fallback is the only answer that
		// still tells the operator how to enroll this host.
		if enrolled {
			return enrollmentAnswer(enrollment, origin, host)
		}
		return unmatched("credential_unavailable")
	}
	lease := m.hosts.acquire(ctx, host)
	out := unmatched("no_usable_candidate")
	if lease == nil {
		out.Reason = "probe_budget_exhausted"
		return out
	}
	defer m.hosts.release(lease)
	var best Evidence
	leaders := 0
	for _, c := range probesForHost(host) {
		e := Evidence{Source: "probe", Host: host, Adapter: c.adapter, URL: origin + c.path, Fields: []string{}, Timestamp: time.Now().UTC()}
		if !lease.wait(ctx, m.options.HostInterval) {
			e.Reason = "probe_budget_exhausted"
		} else {
			e.Timestamp = time.Now().UTC()
			p := balance.ProbeSource(ctx, c.adapter, e.URL, credential, m.options.Network)
			e.Status, e.Fields, e.Reason, e.NativeQuotaState = p.Status, p.Fields, p.Reason, p.NativeQuotaState
			if len(p.Fields) != 0 {
				e.Score = 80 // successful status and valid adapter contract
				if p.JSON {
					e.Score += 20
				}
			} else if p.Status == http.StatusOK {
				e.Score = 20 // successful status alone is not usable
			}
		}
		out.Candidates = append(out.Candidates, Candidate{Adapter: c.adapter, Evidence: e})
		if e.Score > best.Score {
			best, leaders = e, 1
		} else if e.Score == best.Score {
			leaders++
		}
	}
	switch {
	case ctx.Err() != nil:
		out.Reason = "probe_budget_exhausted"
	case len(best.Fields) == 0:
	case best.Score < threshold:
		out.Reason = "low_confidence"
	case leaders != 1:
		out.Reason = "tied_candidates"
	default:
		if enrolled && enrollment.probeFirst && !provesRechargeBalance(best) {
			// The token read is real but carries no recharge amount, so the host
			// keeps its legacy enrollment answer instead of a silent no-amount
			// match.
			break
		}
		return resultFrom(best, out.Candidates)
	}
	if enrolled && enrollment.probeFirst {
		return enrollmentAnswer(enrollment, origin, host)
	}
	return out
}

func resultFrom(e Evidence, candidates []Candidate) Result {
	return Result{Status: "matched", Adapter: e.Adapter, Endpoint: e.URL, Confidence: e.Score, Evidence: &e, Candidates: candidates}
}

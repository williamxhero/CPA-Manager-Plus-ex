package officialbalance

import (
	"context"
	"errors"
	"slices"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/balance"
	rc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/resourcecapability"
)

var (
	ErrMatchAccess = errors.New("bound access unavailable")
	ErrMatchManual = errors.New("manual source has precedence")
)

// MatchAccess is request-local. Only the binding can authorize using the
// resolved key; Configure re-verifies that binding and connection before CAS.
type MatchAccess struct {
	BaseURL    string `json:"-"`
	Credential string `json:"-"`
	binding    Binding
	inventory  *rc.Negotiated
	version    int64
}

func (s *Service) ResolveMatchAccess(ctx context.Context, b Binding) (MatchAccess, error) {
	before := s.Identity.Inventory(ctx)
	if !verifyInventory(before, b) {
		return MatchAccess{}, ErrIdentity
	}
	var rows []rc.Row
	for _, row := range before.Snapshot.Resources {
		if row.Kind == "credential" && slices.Contains(b.Targets, row.Target) {
			rows = append(rows, row)
		}
	}
	base, secret, err := s.Identity.ReadBoundAPIKeyConfig(ctx, before, rows)
	if err != nil {
		return MatchAccess{}, ErrMatchAccess
	}
	after := s.Identity.Inventory(ctx)
	if !verifyInventory(after, b) || !s.Identity.SameInventoryConnection(before, after) {
		return MatchAccess{}, ErrIdentity
	}
	record, err := s.Store.OfficialBalance(ctx, key(b))
	if err != nil {
		return MatchAccess{}, err
	}
	return MatchAccess{BaseURL: base, Credential: secret, binding: canonical(b), inventory: after, version: record.Version}, nil
}

// ConfigureMatch registers what the bound credential already proved. A
// display-only reading collected during apply is projected for GET here, so the
// no-upstream GET contract still holds: GET only ever serves stored material.
func (s *Service) ConfigureMatch(ctx context.Context, a MatchAccess, adapter, endpoint string, reading *balance.Observation) error {
	if a.inventory == nil || a.Credential == "" {
		return ErrInput
	}
	config := Config{Binding: a.binding, Version: a.version, Adapter: adapter, Endpoint: endpoint}
	secret := a.Credential
	clearSecret := false
	if adapter == balance.NewAPITokenUsageV1 {
		// Persist the typed read-only contract the probe proved. The marker is
		// match provenance, not an operator-confirmed instance version.
		origin, _ := balance.MatchSourceOrigin(a.BaseURL)
		if origin == "" || endpoint != origin+balance.NewAPITokenUsagePath {
			return ErrInput
		}
		config.NewAPI = balance.MatchedTokenUsageContract()
		// Store the contract, not another copy of the bound inference key.
		secret, clearSecret = "", true
	}
	status, err := s.Configure(ctx, Update{
		Config:         config,
		Secret:         secret,
		ClearSecret:    clearSecret,
		matchInventory: a.inventory,
	})
	if err != nil {
		return err
	}
	if reading != nil {
		projectPublishedNewAPI(ctx, status.Config, reading)
	}
	return nil
}

func (s *Service) boundTokenKey(ctx context.Context, job Job, endpoint string) (string, error) {
	a, err := s.ResolveMatchAccess(ctx, job.Binding)
	if err != nil || a.version != job.Version || a.Credential == "" {
		return "", ErrMatchAccess
	}
	origin, _ := balance.MatchSourceOrigin(a.BaseURL)
	if origin == "" || endpoint != origin+balance.NewAPITokenUsagePath {
		return "", ErrMatchAccess
	}
	return a.Credential, nil
}

func usesBoundToken(cfg Config) bool {
	return cfg.Adapter == balance.NewAPITokenUsageV1 && cfg.NewAPI != nil &&
		cfg.NewAPI.InstanceVersion == balance.NewAPITokenUsageMatchedVersion
}

// Absence of provenance is manual, including every pre-existing registration.
// Keep this out of Config so the public PUT and GET shapes stay unchanged.
type storedSource struct {
	Config
	AutomaticMatch bool `json:"automaticMatch,omitempty"`
}

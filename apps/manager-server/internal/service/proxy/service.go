package proxy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/model"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/cpaauthfiles"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/managementquery"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/managerconfig"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
)

type Service struct {
	LegacyQuotaGuard     *managementquery.LegacyGuard
	managerConfigService *managerconfig.Service
	store                *store.Store
	authFileMutations    *cpaauthfiles.MutationCoordinator
}

type authFileOwnershipMutation struct {
	fileNames        []string
	ownershipTargets []model.CodexInspectionDisableOwnershipTarget
	clearAll         bool
	lockAll          bool
	statusMutation   *authFileStatusMutation
	fieldsMutation   *authFileFieldsMutation
	deleteMutation   *authFileDeleteMutation
	writeMutation    *authFileWriteMutation
	createMutation   *authFileCreateMutation
}

type authFileStatusMutation struct {
	selector         string
	authIndex        string
	sourceFile       bool
	sourceIdentities []cpaauthfiles.Identity
	physicalName     string
	runtimeID        string
	provider         string
	accountID        string
	accountSnapshot  string
	hasIdentity      bool
}

type authFileSourceIdentityPayload struct {
	Name            string          `json:"name"`
	RuntimeID       string          `json:"runtime_id"`
	AuthIndex       json.RawMessage `json:"auth_index"`
	Provider        string          `json:"provider"`
	AccountID       string          `json:"account_id"`
	AccountSnapshot string          `json:"account_snapshot"`
}

type authFileDeleteMutation struct {
	selector      string
	physicalName  string
	identities    []cpaauthfiles.Identity
	contentSHA256 string
}

type authFileFieldsMutation struct {
	selector      string
	identity      cpaauthfiles.Identity
	contentSHA256 string
}

type authFileCreateMutation struct {
	physicalName string
}

type authFileWriteMutation struct {
	physicalName  string
	identities    []cpaauthfiles.Identity
	contentSHA256 string
	contentOnly   bool
}

const cpaPluginResourcePrefix = "/v0/resource/plugins"
const cpaManagementPrefix = "/v0/management"

// Manager forwards a limited set of v8 routes. Other v8 routes stay
// unreachable because the auth-file and config mutation guards in this package
// only recognize their v0 paths.
const cpaV8APIKeysConfigPath = "/v8/management/config/api-keys"
const cpaV8PluginConfigPath = "/v8/management/config/plugins/configs"
const cpaV8CodexReauthPath = "/v8/management/oauth/auth-url"
const cpaV8InternalStreamingPath = "/v8/management/internal-streaming"
const cpaV8InternalStreamingCachePath = cpaV8InternalStreamingPath + "/cache"
const codexInviteOriginHeader = "X-Codex-Invite-Origin"
const managementOriginJSONField = "management_origin"
const authFilePhysicalNameHeader = "X-CPAMP-Auth-File-Physical-Name"
const authFileDeleteIdentitiesHeader = "X-CPAMP-Auth-File-Delete-Identities"
const authFileMutationIdentityHeader = "X-CPAMP-Auth-File-Mutation-Identity"
const authFileWriteIdentitiesHeader = "X-CPAMP-Auth-File-Write-Identities"
const authFileWriteContentSHA256Header = "X-CPAMP-Auth-File-Write-Content-SHA256"
const authFileCreateOnlyHeader = "X-CPAMP-Auth-File-Create-Only"
const authFileExpectedContentSHA256Header = "X-CPAMP-Auth-File-Expected-Content-SHA256"

const maxAuthFileMutationRequestBytes int64 = 10*1024*1024 + 64*1024
const maxAuthFileMutationResponseBytes int64 = 1024 * 1024
const authFileOwnershipPersistenceTimeout = 5 * time.Second

var errAuthFileMutationBodyTooLarge = errors.New("auth file mutation body is too large")

var cpaBuiltinManagementPathHeads = map[string]struct{}{
	"account-action-candidates": {},
	"accounts":                  {},
	"api-call":                  {},
	"api-key-aliases":           {},
	"provider-key-aliases":      {},
	"api-key-usage":             {},
	"auth-files":                {},
	"codex-inspection":          {},
	"config":                    {},
	"dashboard":                 {},
	"model-prices":              {},
	"monitoring":                {},
	"plugin-store":              {},
	"plugins":                   {},
	"reload":                    {},
	"usage":                     {},
	"usage-statistics-enabled":  {},
}

func New(managerConfigService *managerconfig.Service, stores ...*store.Store) *Service {
	return NewWithMutationCoordinator(managerConfigService, nil, stores...)
}

func NewWithMutationCoordinator(
	managerConfigService *managerconfig.Service,
	coordinator *cpaauthfiles.MutationCoordinator,
	stores ...*store.Store,
) *Service {
	if coordinator == nil {
		coordinator = cpaauthfiles.NewMutationCoordinator()
	}
	service := &Service{
		managerConfigService: managerConfigService,
		authFileMutations:    coordinator,
	}
	if len(stores) > 0 {
		service.store = stores[0]
	}
	return service
}

func (s *Service) ProxyManagement(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	s.proxyWithSavedManagementKey(w, r, writeError)
}

func (s *Service) ProxyPluginManagement(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	if !IsCPAPluginManagementPath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be a CPA plugin management path"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, true, true)
}

func (s *Service) ProxyPluginManagementWithCallerAuth(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	if !IsCPAPluginManagementPath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be a CPA plugin management path"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, false, true)
}

func (s *Service) ProxyPluginResource(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	if !IsCPAPluginResourcePath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be under /v0/resource/plugins/"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, true, true)
}

func (s *Service) ProxyPluginResourceWithCallerAuth(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	if !IsCPAPluginResourcePath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be under /v0/resource/plugins/"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, false, true)
}

func (s *Service) proxyWithSavedManagementKey(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error)) {
	if !isManagementPath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be under /v0/management/"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, true, false)
}

// ProxyV8APIKeysConfig forwards read-only CPA v8 provider API-key group views,
// which carry group names that the flattened v0 key lists drop.
func (s *Service) ProxyV8APIKeysConfig(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), methodNotAllowed func(http.ResponseWriter)) {
	if !IsCPAV8APIKeysConfigPath(r.URL.Path) || !isCanonicalRequestPath(r.URL) {
		writeError(w, http.StatusNotFound, errors.New("proxy path must be under "+cpaV8APIKeysConfigPath))
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	s.proxyToSavedSetup(w, r, writeError, true, false)
}

// ProxyV8PluginConfig forwards only the config map and individual plugin configs.
func (s *Service) ProxyV8PluginConfig(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), methodNotAllowed func(http.ResponseWriter)) {
	if !IsCPAV8PluginConfigPath(r.URL) {
		writeError(w, http.StatusNotFound, errors.New("unknown plugin config path"))
		return
	}
	switch r.Method {
	case http.MethodGet, http.MethodPut, http.MethodDelete:
	default:
		methodNotAllowed(w)
		return
	}
	s.proxyV8Config(w, r, nil, "Core plugin config request failed", writeError)
}

func (s *Service) ProxyV8InternalStreaming(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), methodNotAllowed func(http.ResponseWriter)) {
	if !IsCPAV8InternalStreamingPath(r.URL) {
		writeError(w, http.StatusNotFound, errors.New("unknown internal streaming path"))
		return
	}
	var query url.Values
	if r.URL.Path == cpaV8InternalStreamingCachePath {
		if r.Method != http.MethodDelete {
			methodNotAllowed(w)
			return
		}
		var err error
		query, err = url.ParseQuery(r.URL.RawQuery)
		id, all := query["id"], query["all"]
		if err != nil || len(query) != 1 ||
			!(len(id) == 1 && strings.TrimSpace(id[0]) != "" || len(all) == 1 && all[0] == "true") {
			writeError(w, http.StatusBadRequest, errors.New("specify one cache entry or all=true"))
			return
		}
	} else {
		if r.Method != http.MethodGet && r.Method != http.MethodPut {
			methodNotAllowed(w)
			return
		}
		if r.URL.RawQuery != "" {
			writeError(w, http.StatusBadRequest, errors.New("unexpected internal streaming policy query"))
			return
		}
	}
	s.proxyV8Config(w, r, query, "Core internal streaming request failed", writeError)
}

func (s *Service) proxyV8Config(w http.ResponseWriter, r *http.Request, query url.Values, failureMessage string, writeError func(http.ResponseWriter, int, error)) {
	setup, ok, err := s.resolveSetup(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, errors.New("could not resolve Core setup"))
		return
	}
	if !ok {
		writeError(w, http.StatusPreconditionRequired, errors.New("usage service is not configured"))
		return
	}
	target, err := url.Parse(setup.CPAUpstreamURL)
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") || target.User != nil || target.RawQuery != "" || target.ForceQuery || target.Fragment != "" {
		writeError(w, http.StatusInternalServerError, errors.New("invalid Core upstream URL"))
		return
	}
	proxy := httputil.ReverseProxy{
		Rewrite: func(req *httputil.ProxyRequest) {
			req.Out.URL.RawQuery = ""
			req.Out.URL.ForceQuery = false
			req.SetURL(target)
			req.Out.URL.RawQuery = query.Encode()
			// Core needs the saved management key and these config headers,
			// with only query parameters validated by this management route.
			headers := make(http.Header)
			for _, name := range []string{"Content-Type", "If-Match"} {
				for _, value := range req.Out.Header.Values(name) {
					headers.Add(name, value)
				}
			}
			headers.Set("Authorization", "Bearer "+setup.ManagementKey)
			req.Out.Header = headers
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			writeError(w, http.StatusBadGateway, errors.New(failureMessage))
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del("Cache-Control") // The controller always sets no-store.
			return nil
		},
	}
	proxy.ServeHTTP(w, r)
}

// ProxyV8CodexReauth forwards only the panel's targeted Codex web
// reauthentication start request, so Core resolves the selected credential.
func (s *Service) ProxyV8CodexReauth(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), methodNotAllowed func(http.ResponseWriter)) {
	if !IsCPAV8CodexReauthPath(r.URL.Path) || !isCanonicalRequestPath(r.URL) {
		writeError(w, http.StatusNotFound, errors.New("unknown Codex reauthentication path"))
		return
	}
	if r.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	params, err := url.ParseQuery(r.URL.RawQuery)
	provider, webUI := params["provider"], params["is_webui"]
	selector := params["auth_index"]
	if len(selector) == 0 {
		selector = params["name"]
	}
	if err != nil || len(params) != 3 || len(provider) != 1 || provider[0] != "codex" ||
		len(webUI) != 1 || webUI[0] != "true" || len(selector) != 1 || strings.TrimSpace(selector[0]) == "" {
		writeError(w, http.StatusBadRequest, errors.New("Codex reauthentication requires one credential selector"))
		return
	}
	s.proxyToSavedSetup(w, r, writeError, true, false)
}

func (s *Service) proxyToSavedSetup(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), useSavedManagementKey bool, rewritePluginOrigin bool) {
	setup, ok, err := s.resolveSetup(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if !ok {
		writeError(w, http.StatusPreconditionRequired, errors.New("usage service is not configured"))
		return
	}
	if s.LegacyQuotaGuard != nil {
		quota, err := isLegacyQuotaRequest(r)
		if err != nil {
			writeError(w, 400, errors.New("invalid management quota request"))
			return
		}
		if quota {
			operation, release, err := s.LegacyQuotaGuard.Begin(r.Context(), setup.CPAUpstreamURL, setup.ManagementKey)
			if err != nil {
				code := 409
				if errors.Is(err, managementquery.ErrBusy) {
					code = 429
				}
				writeError(w, code, err)
				return
			}
			defer release()
			r = r.WithContext(operation)
		}
	}

	target, err := url.Parse(setup.CPAUpstreamURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if rewritePluginOrigin {
		if err := rewritePluginManagementOriginBody(r, target); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
	}
	ownershipMutation, err := inspectAuthFileOwnershipMutation(r)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, errAuthFileMutationBodyTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeError(w, status, err)
		return
	}
	releaseAuthFileMutation, err := s.acquireAuthFileMutation(r.Context(), ownershipMutation)
	if err != nil {
		writeError(w, http.StatusRequestTimeout, err)
		return
	}
	defer releaseAuthFileMutation()
	ownershipMutation, err = s.prepareAuthFileMutation(r.Context(), setup, r, ownershipMutation)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, cpaauthfiles.ErrStatusMutationScopeAmbiguous):
			status = http.StatusConflict
		case errors.Is(err, cpaauthfiles.ErrDeleteMutationScopeAmbiguous):
			status = http.StatusConflict
		case errors.Is(err, cpaauthfiles.ErrIdentityMismatch):
			status = http.StatusConflict
		case errors.Is(err, cpaauthfiles.ErrAuthFileNotFound):
			status = http.StatusNotFound
		}
		writeError(w, status, err)
		return
	}
	revokedOwnership, err := s.revokeInspectionOwnershipDetached(r.Context(), ownershipMutation)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if ownershipMutation.clearAll {
		ownershipMutation.fileNames = ownershipFileNames(revokedOwnership)
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	originalDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		originalDirector(req)
		req.URL.Scheme = target.Scheme
		req.URL.Host = target.Host
		req.Host = target.Host
		if useSavedManagementKey {
			req.Header.Set("Authorization", "Bearer "+setup.ManagementKey)
		}
		if rewritePluginOrigin {
			rewriteCodexInviteOrigin(req.Header, target)
		}
		req.Header.Del(authFilePhysicalNameHeader)
		req.Header.Del(authFileDeleteIdentitiesHeader)
		req.Header.Del(authFileMutationIdentityHeader)
		req.Header.Del(authFileWriteIdentitiesHeader)
		req.Header.Del(authFileWriteContentSHA256Header)
		req.Header.Del(authFileCreateOnlyHeader)
		req.Header.Del(authFileExpectedContentSHA256Header)
		if ownershipMutation.clearAll || len(ownershipMutation.fileNames) > 0 || len(ownershipMutation.ownershipTargets) > 0 {
			req.Header.Set("Accept-Encoding", "identity")
		}
	}
	responseProcessed := false
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, proxyErr error) {
		if !responseProcessed {
			if restoreErr := s.restoreInspectionOwnershipDetached(r.Context(), revokedOwnership); restoreErr != nil {
				proxyErr = fmt.Errorf("%w; restore inspection ownership: %v", proxyErr, restoreErr)
			}
		}
		writeError(w, http.StatusBadGateway, proxyErr)
	}
	proxy.ModifyResponse = func(response *http.Response) error {
		responseProcessed = true
		if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
			return s.restoreInspectionOwnershipDetached(r.Context(), revokedOwnership)
		}
		mutation, err := successfulAuthFileOwnershipMutation(response, ownershipMutation)
		if err != nil {
			// The upstream request may already have succeeded. Keep ownership revoked
			// when a 2xx response cannot be interpreted, otherwise a later automatic
			// recovery could overwrite the user's manual auth-file mutation.
			return err
		}
		return s.restoreInspectionOwnershipDetached(r.Context(), ownershipItemsNotMutated(revokedOwnership, mutation))
	}
	proxy.ServeHTTP(w, r)
}

func (s *Service) acquireAuthFileMutation(
	ctx context.Context,
	mutation authFileOwnershipMutation,
) (func(), error) {
	keys, all := authFileMutationLockTargets(mutation)
	if !all && len(keys) == 0 {
		return func() {}, nil
	}
	if s == nil || s.authFileMutations == nil {
		return nil, cpaauthfiles.ErrMutationCoordinatorUnavailable
	}
	if all {
		return s.authFileMutations.AcquireAll(ctx)
	}
	return s.authFileMutations.Acquire(ctx, keys...)
}

func authFileMutationLockTargets(mutation authFileOwnershipMutation) ([]string, bool) {
	if mutation.clearAll || mutation.lockAll {
		return nil, true
	}

	names := append([]string(nil), mutation.fileNames...)
	for _, target := range mutation.ownershipTargets {
		names = append(names, target.FileName)
	}
	if mutation.statusMutation != nil {
		names = append(names, mutation.statusMutation.physicalName, mutation.statusMutation.selector)
		for _, identity := range mutation.statusMutation.sourceIdentities {
			names = append(names, identity.AuthFileName)
		}
	}
	if mutation.fieldsMutation != nil {
		names = append(names, mutation.fieldsMutation.identity.AuthFileName)
	}
	if mutation.deleteMutation != nil {
		names = append(names, mutation.deleteMutation.physicalName)
		for _, identity := range mutation.deleteMutation.identities {
			names = append(names, identity.AuthFileName)
		}
	}
	if mutation.writeMutation != nil {
		names = append(names, mutation.writeMutation.physicalName)
	}

	seen := make(map[string]struct{}, len(names))
	keys := make([]string, 0, len(names))
	for _, name := range names {
		key := strings.ToLower(strings.TrimSpace(name))
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys, false
}

func (s *Service) prepareAuthFileMutation(
	ctx context.Context,
	setup store.Setup,
	r *http.Request,
	mutation authFileOwnershipMutation,
) (authFileOwnershipMutation, error) {
	prepared, err := s.prepareAuthFileStatusMutation(ctx, setup, r, mutation)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	prepared, err = s.prepareAuthFileFieldsMutation(ctx, setup, r, prepared)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	prepared, err = s.prepareAuthFileDeleteMutation(ctx, setup, r, prepared)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	prepared, err = s.prepareAuthFileCreateMutation(ctx, setup, prepared)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	return s.prepareAuthFileWriteMutation(ctx, setup, prepared)
}

func (s *Service) prepareAuthFileCreateMutation(ctx context.Context, setup store.Setup, mutation authFileOwnershipMutation) (authFileOwnershipMutation, error) {
	if mutation.createMutation == nil {
		return mutation, nil
	}
	physicalName := mutation.createMutation.physicalName
	client := cpaauthfiles.New(nil)
	files, err := client.Fetch(ctx, setup.CPAUpstreamURL, setup.ManagementKey)
	if err != nil {
		return authFileOwnershipMutation{}, errors.New("auth file create-only existence check failed")
	}
	for _, file := range files {
		if strings.EqualFold(strings.TrimSpace(file.Name), physicalName) {
			return authFileOwnershipMutation{}, fmt.Errorf("%w: auth file create target already exists", cpaauthfiles.ErrIdentityMismatch)
		}
	}
	// The runtime list can omit a physical file (for example an invalid credential).
	// Only a definite download 404 proves absence; all other failures fail closed.
	_, err = client.Download(ctx, setup.CPAUpstreamURL, setup.ManagementKey, physicalName)
	if err == nil {
		return authFileOwnershipMutation{}, fmt.Errorf("%w: auth file create target already exists", cpaauthfiles.ErrIdentityMismatch)
	}
	if !errors.Is(err, cpaauthfiles.ErrAuthFileNotFound) {
		return authFileOwnershipMutation{}, errors.New("auth file create-only existence check failed")
	}
	return mutation, nil
}

func verifyAuthFileContent(ctx context.Context, setup store.Setup, physicalName, expectedSHA256 string) error {
	if expectedSHA256 == "" {
		return nil
	}
	content, err := cpaauthfiles.New(nil).Download(ctx, setup.CPAUpstreamURL, setup.ManagementKey, physicalName)
	if err != nil {
		// Upstream error bodies can contain credentials; do not expose them here.
		if errors.Is(err, cpaauthfiles.ErrAuthFileNotFound) {
			return cpaauthfiles.ErrAuthFileNotFound
		}
		return errors.New("auth file content preflight download failed")
	}
	if fmt.Sprintf("%x", sha256.Sum256(content)) != expectedSHA256 {
		return fmt.Errorf("%w: auth file content changed", cpaauthfiles.ErrIdentityMismatch)
	}
	return nil
}

func (s *Service) revokeInspectionOwnership(ctx context.Context, mutation authFileOwnershipMutation) ([]store.CodexInspectionDisableOwnership, error) {
	if s.store == nil || (!mutation.clearAll && len(mutation.fileNames) == 0 && len(mutation.ownershipTargets) == 0) {
		return nil, nil
	}
	targets := make([]model.CodexInspectionDisableOwnershipTarget, 0, len(mutation.fileNames)+len(mutation.ownershipTargets))
	for _, fileName := range mutation.fileNames {
		targets = append(targets, model.CodexInspectionDisableOwnershipTarget{FileName: fileName})
	}
	targets = append(targets, mutation.ownershipTargets...)
	return s.store.RevokeCodexInspectionDisableOwnership(ctx, targets, mutation.clearAll)
}

func (s *Service) revokeInspectionOwnershipDetached(
	ctx context.Context,
	mutation authFileOwnershipMutation,
) ([]store.CodexInspectionDisableOwnership, error) {
	persistCtx, cancel := detachedAuthFileOwnershipContext(ctx)
	defer cancel()
	return s.revokeInspectionOwnership(persistCtx, mutation)
}

func (s *Service) prepareAuthFileStatusMutation(
	ctx context.Context,
	setup store.Setup,
	r *http.Request,
	mutation authFileOwnershipMutation,
) (authFileOwnershipMutation, error) {
	if mutation.statusMutation == nil {
		return mutation, nil
	}
	client := cpaauthfiles.New(nil)
	var target cpaauthfiles.StatusMutationTarget
	var err error
	statusMutation := mutation.statusMutation
	physicalName := strings.TrimSpace(statusMutation.physicalName)
	if physicalName == "" {
		physicalName = strings.TrimSpace(statusMutation.selector)
	}
	identity := cpaauthfiles.Identity{
		AuthFileName:      physicalName,
		RuntimeID:         strings.TrimSpace(statusMutation.runtimeID),
		AuthIndex:         strings.TrimSpace(statusMutation.authIndex),
		Provider:          strings.TrimSpace(statusMutation.provider),
		AccountIDSnapshot: strings.TrimSpace(statusMutation.accountID),
		AccountSnapshot:   strings.TrimSpace(statusMutation.accountSnapshot),
	}
	if mutation.statusMutation.sourceFile {
		target, err = client.ResolveVerifiedSourceFileStatusMutationTarget(
			ctx,
			setup.CPAUpstreamURL,
			setup.ManagementKey,
			mutation.statusMutation.selector,
			mutation.statusMutation.authIndex,
			mutation.statusMutation.sourceIdentities,
		)
		if err == nil && statusMutation.hasIdentity {
			err = cpaauthfiles.VerifyResolvedIdentity(target.File, identity)
		}
	} else if statusMutation.hasIdentity {
		target, err = client.ResolveVerifiedStatusMutationTarget(
			ctx,
			setup.CPAUpstreamURL,
			setup.ManagementKey,
			identity,
		)
	} else {
		target, err = client.ResolveStatusMutationTarget(
			ctx,
			setup.CPAUpstreamURL,
			setup.ManagementKey,
			mutation.statusMutation.selector,
			mutation.statusMutation.authIndex,
		)
	}
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	forwardSelector := target.Selector
	if strings.TrimRight(r.URL.Path, "/") == "/v0/management/auth-files" {
		forwardSelector = mutation.statusMutation.selector
	}
	if err := rewriteAuthFileStatusMutationRequest(r, target, forwardSelector); err != nil {
		return authFileOwnershipMutation{}, err
	}
	if target.Scope == cpaauthfiles.StatusMutationScopeSourceFile {
		mutation.fileNames = []string{target.File.Name}
		mutation.ownershipTargets = nil
		return mutation, nil
	}
	provider := target.File.Provider
	authIndex := target.File.AuthIndex
	accountID := target.File.AccountID
	accountSnapshot := target.File.AccountSnapshot
	mutation.fileNames = nil
	mutation.ownershipTargets = []model.CodexInspectionDisableOwnershipTarget{{
		FileName:        target.File.Name,
		Provider:        &provider,
		AuthIndex:       &authIndex,
		AccountID:       &accountID,
		AccountSnapshot: &accountSnapshot,
	}}
	return mutation, nil
}

func (s *Service) prepareAuthFileDeleteMutation(
	ctx context.Context,
	setup store.Setup,
	r *http.Request,
	mutation authFileOwnershipMutation,
) (authFileOwnershipMutation, error) {
	deleteMutation := mutation.deleteMutation
	if deleteMutation == nil {
		return mutation, nil
	}
	if len(deleteMutation.identities) == 0 {
		// A newly uploaded file can fail runtime registration. Its explicit physical
		// selector and exact saved-content digest still fence a rollback delete;
		// never resolve a runtime selector or fall back to another file here.
		if deleteMutation.contentSHA256 == "" || deleteMutation.physicalName == "" || deleteMutation.selector != deleteMutation.physicalName {
			return authFileOwnershipMutation{}, fmt.Errorf("%w: delete identity is required", cpaauthfiles.ErrAuthFileNotFound)
		}
		files, err := cpaauthfiles.New(nil).Fetch(ctx, setup.CPAUpstreamURL, setup.ManagementKey)
		if err != nil {
			return authFileOwnershipMutation{}, errors.New("auth file physical delete selector check failed")
		}
		for _, file := range files {
			if strings.EqualFold(strings.TrimSpace(file.ID), deleteMutation.physicalName) && !strings.EqualFold(strings.TrimSpace(file.Name), deleteMutation.physicalName) {
				return authFileOwnershipMutation{}, fmt.Errorf("%w: physical delete selector matches another runtime file", cpaauthfiles.ErrDeleteMutationScopeAmbiguous)
			}
		}
		if err := verifyAuthFileContent(ctx, setup, deleteMutation.physicalName, deleteMutation.contentSHA256); err != nil {
			return authFileOwnershipMutation{}, err
		}
		return mutation, nil
	}

	requestedSelector := strings.TrimSpace(deleteMutation.selector)
	physicalName := strings.TrimSpace(deleteMutation.physicalName)
	physicalDeleteRequested := physicalName != "" && requestedSelector == physicalName
	client := cpaauthfiles.New(nil)
	var target cpaauthfiles.DeleteMutationTarget
	var err error
	if len(deleteMutation.identities) == 1 && !physicalDeleteRequested {
		target, err = client.ResolveVerifiedDeleteMutationTarget(
			ctx,
			setup.CPAUpstreamURL,
			setup.ManagementKey,
			deleteMutation.identities[0],
		)
	} else {
		target, err = client.ResolveVerifiedPhysicalFileDeleteTarget(
			ctx,
			setup.CPAUpstreamURL,
			setup.ManagementKey,
			deleteMutation.identities,
		)
	}
	if err != nil {
		return authFileOwnershipMutation{}, err
	}

	if physicalName == "" {
		physicalName = strings.TrimSpace(target.File.Name)
	}
	forwardSelector := strings.TrimSpace(target.Selector)
	if requestedSelector == physicalName {
		forwardSelector = physicalName
	} else if requestedSelector != "" && requestedSelector != forwardSelector {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: delete selector mismatch (expected %q or %q, got %q)",
			cpaauthfiles.ErrIdentityMismatch,
			forwardSelector,
			physicalName,
			requestedSelector,
		)
	}
	if forwardSelector == "" {
		return authFileOwnershipMutation{}, fmt.Errorf("%w: delete selector is empty", cpaauthfiles.ErrAuthFileNotFound)
	}

	if err := verifyAuthFileContent(ctx, setup, target.File.Name, deleteMutation.contentSHA256); err != nil {
		return authFileOwnershipMutation{}, err
	}
	query := r.URL.Query()
	query.Set("name", forwardSelector)
	r.URL.RawQuery = query.Encode()
	mutation.fileNames = []string{strings.TrimSpace(target.File.Name)}
	mutation.ownershipTargets = nil
	return mutation, nil
}

func (s *Service) prepareAuthFileFieldsMutation(
	ctx context.Context,
	setup store.Setup,
	r *http.Request,
	mutation authFileOwnershipMutation,
) (authFileOwnershipMutation, error) {
	fieldsMutation := mutation.fieldsMutation
	if fieldsMutation == nil {
		return mutation, nil
	}

	target, err := cpaauthfiles.New(nil).ResolveVerifiedStatusMutationTarget(
		ctx,
		setup.CPAUpstreamURL,
		setup.ManagementKey,
		fieldsMutation.identity,
	)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	if target.Scope != cpaauthfiles.StatusMutationScopeCredential {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: auth file fields target %q affects a physical source",
			cpaauthfiles.ErrStatusMutationScopeAmbiguous,
			strings.TrimSpace(target.File.Name),
		)
	}

	requestedSelector := strings.TrimSpace(fieldsMutation.selector)
	physicalName := strings.TrimSpace(fieldsMutation.identity.AuthFileName)
	if requestedSelector != strings.TrimSpace(target.Selector) && requestedSelector != physicalName {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: fields selector mismatch (expected %q or %q, got %q)",
			cpaauthfiles.ErrIdentityMismatch,
			strings.TrimSpace(target.Selector),
			physicalName,
			requestedSelector,
		)
	}
	if err := verifyAuthFileContent(ctx, setup, target.File.Name, fieldsMutation.contentSHA256); err != nil {
		return authFileOwnershipMutation{}, err
	}
	if err := rewriteAuthFileFieldsMutationRequest(r, target.Selector); err != nil {
		return authFileOwnershipMutation{}, err
	}
	return mutation, nil
}

func (s *Service) prepareAuthFileWriteMutation(
	ctx context.Context,
	setup store.Setup,
	mutation authFileOwnershipMutation,
) (authFileOwnershipMutation, error) {
	writeMutation := mutation.writeMutation
	if writeMutation == nil {
		return mutation, nil
	}
	if writeMutation.contentOnly {
		// Rollback can restore a physical file after the preceding patch removed
		// its runtime registration. The exact persisted bytes fence that restore.
		if err := verifyAuthFileContent(ctx, setup, writeMutation.physicalName, writeMutation.contentSHA256); err != nil {
			return authFileOwnershipMutation{}, err
		}
		mutation.fileNames = nil
		mutation.ownershipTargets = nil
		return mutation, nil
	}
	if len(writeMutation.identities) == 0 {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: auth file write identities are required",
			cpaauthfiles.ErrAuthFileNotFound,
		)
	}

	client := cpaauthfiles.New(nil)
	target, err := client.ResolveVerifiedPhysicalFileDeleteTarget(
		ctx,
		setup.CPAUpstreamURL,
		setup.ManagementKey,
		writeMutation.identities,
	)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	physicalName := strings.TrimSpace(writeMutation.physicalName)
	if physicalName == "" || strings.TrimSpace(target.File.Name) != physicalName {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: auth file write target changed (expected %q, got %q)",
			cpaauthfiles.ErrIdentityMismatch,
			physicalName,
			strings.TrimSpace(target.File.Name),
		)
	}
	content, err := client.Download(ctx, setup.CPAUpstreamURL, setup.ManagementKey, physicalName)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	actualSHA256 := fmt.Sprintf("%x", sha256.Sum256(content))
	if actualSHA256 != writeMutation.contentSHA256 {
		return authFileOwnershipMutation{}, fmt.Errorf(
			"%w: auth file write content changed (expected SHA-256 %s, got %s)",
			cpaauthfiles.ErrIdentityMismatch,
			writeMutation.contentSHA256,
			actualSHA256,
		)
	}
	// Verified writes are the Manager fallback for credential-scoped field patches.
	// They preserve the current disabled value from the downloaded source, so they
	// must not revoke inspection ownership like an arbitrary user upload does.
	mutation.fileNames = nil
	mutation.ownershipTargets = nil
	return mutation, nil
}

func (s *Service) restoreInspectionOwnership(ctx context.Context, items []store.CodexInspectionDisableOwnership) error {
	if s.store == nil || len(items) == 0 {
		return nil
	}
	return s.store.RestoreCodexInspectionDisableOwnership(ctx, items)
}

func (s *Service) restoreInspectionOwnershipDetached(ctx context.Context, items []store.CodexInspectionDisableOwnership) error {
	persistCtx, cancel := detachedAuthFileOwnershipContext(ctx)
	defer cancel()
	return s.restoreInspectionOwnership(persistCtx, items)
}

func detachedAuthFileOwnershipContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithTimeout(context.WithoutCancel(ctx), authFileOwnershipPersistenceTimeout)
}

func inspectAuthFileOwnershipMutation(r *http.Request) (authFileOwnershipMutation, error) {
	if r == nil {
		return authFileOwnershipMutation{}, nil
	}
	path := strings.TrimRight(r.URL.Path, "/")
	if path != "/v0/management/auth-files" &&
		path != "/v0/management/auth-files/status" &&
		path != "/v0/management/auth-files/fields" {
		return authFileOwnershipMutation{}, nil
	}
	if path == "/v0/management/auth-files/fields" {
		if r.Method != http.MethodPatch {
			return authFileOwnershipMutation{}, nil
		}
		return readAuthFileFieldsMutation(r)
	}

	switch r.Method {
	case http.MethodPatch:
		return readJSONAuthFileOwnershipMutation(r, path == "/v0/management/auth-files/status")
	case http.MethodDelete:
		contentSHA256, err := readAuthFileSHA256Header(r, authFileExpectedContentSHA256Header, "expected content")
		if err != nil {
			return authFileOwnershipMutation{}, err
		}
		if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("all")), "true") {
			if contentSHA256 != "" {
				return authFileOwnershipMutation{}, errors.New("auth file content precondition cannot be used with delete all")
			}
			return authFileOwnershipMutation{clearAll: true}, nil
		}
		identities, err := readAuthFileDeleteIdentities(r)
		if err != nil {
			return authFileOwnershipMutation{}, err
		}
		if contentSHA256 != "" && len(identities) == 0 {
			physicalName := strings.TrimSpace(r.Header.Get(authFilePhysicalNameHeader))
			if physicalName == "" || physicalName != strings.TrimSpace(r.URL.Query().Get("name")) {
				return authFileOwnershipMutation{}, errors.New("auth file content precondition requires delete identities or an explicit matching physical selector")
			}
		}
		physicalNameProvided := strings.TrimSpace(r.Header.Get(authFilePhysicalNameHeader)) != ""
		fileNames := normalizeFileNames([]string{r.Header.Get(authFilePhysicalNameHeader)})
		if len(fileNames) == 0 {
			fileNames = normalizeFileNames([]string{r.URL.Query().Get("name")})
		}
		if len(fileNames) > 0 {
			mutation := authFileOwnershipMutation{
				fileNames: fileNames,
				lockAll:   !physicalNameProvided && len(identities) == 0,
			}
			if len(identities) > 0 || contentSHA256 != "" {
				mutation.deleteMutation = &authFileDeleteMutation{
					selector:      strings.TrimSpace(r.URL.Query().Get("name")),
					physicalName:  fileNames[0],
					identities:    identities,
					contentSHA256: contentSHA256,
				}
			}
			return mutation, nil
		}
		if contentSHA256 != "" {
			return authFileOwnershipMutation{}, errors.New("auth file content precondition requires a delete selector")
		}
		return readJSONAuthFileOwnershipMutation(r, false)
	case http.MethodPost:
		fileNames, err := readMultipartAuthFileNames(r)
		if err != nil {
			return authFileOwnershipMutation{}, err
		}
		// CPA's raw JSON upload selects its physical file using the query name,
		// whereas multipart uploads select it using the part's filename.
		mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if !strings.HasPrefix(strings.ToLower(mediaType), "multipart/") {
			fileNames = normalizeFileNames([]string{r.URL.Query().Get("name")})
		}
		expectedSHA256, err := readAuthFileSHA256Header(r, authFileExpectedContentSHA256Header, "expected content")
		if err != nil {
			return authFileOwnershipMutation{}, err
		}
		if expectedSHA256 != "" && (path != "/v0/management/auth-files" || mediaType != "application/json" || len(fileNames) != 1) {
			return authFileOwnershipMutation{}, errors.New("auth file content-only restore requires raw application/json and one query file name")
		}
		mutation := authFileOwnershipMutation{fileNames: fileNames}
		createOnly := strings.TrimSpace(r.Header.Get(authFileCreateOnlyHeader))
		if createOnly != "" {
			if !strings.EqualFold(createOnly, "true") || len(fileNames) != 1 {
				return authFileOwnershipMutation{}, errors.New("auth file create-only requires true and exactly one file")
			}
			mutation.createMutation = &authFileCreateMutation{physicalName: fileNames[0]}
		}
		identities, identityErr := readAuthFileIdentitiesHeader(
			r,
			authFileWriteIdentitiesHeader,
			"write",
		)
		if identityErr != nil {
			return authFileOwnershipMutation{}, identityErr
		}
		contentSHA256, contentSHA256Err := readAuthFileContentSHA256Header(r)
		if contentSHA256Err != nil {
			return authFileOwnershipMutation{}, contentSHA256Err
		}
		if expectedSHA256 != "" {
			if mutation.createMutation != nil || len(identities) > 0 || contentSHA256 != "" {
				return authFileOwnershipMutation{}, errors.New("auth file content-only restore cannot be combined with create-only or verified write")
			}
			mutation.writeMutation = &authFileWriteMutation{
				physicalName: fileNames[0], contentSHA256: expectedSHA256, contentOnly: true,
			}
			return mutation, nil
		}
		if mutation.createMutation != nil && (len(identities) > 0 || contentSHA256 != "") {
			return authFileOwnershipMutation{}, errors.New("auth file create-only cannot be combined with verified write")
		}
		if len(identities) > 0 {
			if len(fileNames) != 1 {
				return authFileOwnershipMutation{}, errors.New("verified auth file write requires exactly one file")
			}
			if contentSHA256 == "" {
				return authFileOwnershipMutation{}, errors.New("verified auth file write content SHA-256 is required")
			}
			mutation.writeMutation = &authFileWriteMutation{
				physicalName:  fileNames[0],
				identities:    identities,
				contentSHA256: contentSHA256,
			}
		} else if contentSHA256 != "" {
			return authFileOwnershipMutation{}, errors.New("verified auth file write identities are required")
		}
		return mutation, nil
	default:
		return authFileOwnershipMutation{}, nil
	}
}

func readAuthFileContentSHA256Header(r *http.Request) (string, error) {
	return readAuthFileSHA256Header(r, authFileWriteContentSHA256Header, "write content")
}

func readAuthFileSHA256Header(r *http.Request, headerName, description string) (string, error) {
	if r == nil {
		return "", nil
	}
	raw := strings.TrimSpace(r.Header.Get(headerName))
	if raw == "" {
		return "", nil
	}
	decoded, err := hex.DecodeString(raw)
	if err != nil || len(decoded) != sha256.Size {
		return "", fmt.Errorf("auth file %s SHA-256 is invalid", description)
	}
	return strings.ToLower(raw), nil
}

func readAuthFileDeleteIdentities(r *http.Request) ([]cpaauthfiles.Identity, error) {
	return readAuthFileIdentitiesHeader(r, authFileDeleteIdentitiesHeader, "delete")
}

func readAuthFileIdentitiesHeader(
	r *http.Request,
	headerName string,
	operation string,
) ([]cpaauthfiles.Identity, error) {
	if r == nil {
		return nil, nil
	}
	raw := strings.TrimSpace(r.Header.Get(headerName))
	if raw == "" {
		return nil, nil
	}
	decoded, err := url.QueryUnescape(raw)
	if err != nil {
		return nil, fmt.Errorf("decode auth file %s identities: %w", operation, err)
	}
	if int64(len(decoded)) > maxAuthFileMutationResponseBytes {
		return nil, errAuthFileMutationBodyTooLarge
	}
	var payload []struct {
		Name            string          `json:"name"`
		RuntimeID       string          `json:"runtimeId"`
		AuthIndex       json.RawMessage `json:"authIndex"`
		Provider        string          `json:"provider"`
		AccountID       string          `json:"accountId"`
		AccountSnapshot string          `json:"accountSnapshot"`
	}
	if err := json.Unmarshal([]byte(decoded), &payload); err != nil {
		return nil, fmt.Errorf("decode auth file %s identities: %w", operation, err)
	}
	identities := make([]cpaauthfiles.Identity, 0, len(payload))
	for _, item := range payload {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return nil, fmt.Errorf("auth file %s identity name is required", operation)
		}
		identities = append(identities, cpaauthfiles.Identity{
			AuthFileName:      name,
			RuntimeID:         strings.TrimSpace(item.RuntimeID),
			AuthIndex:         normalizeJSONScalarString(item.AuthIndex),
			Provider:          strings.TrimSpace(item.Provider),
			AccountIDSnapshot: strings.TrimSpace(item.AccountID),
			AccountSnapshot:   strings.TrimSpace(item.AccountSnapshot),
		})
	}
	if len(identities) == 0 {
		return nil, fmt.Errorf("auth file %s identities are required", operation)
	}
	return identities, nil
}

func readAuthFileFieldsMutation(r *http.Request) (authFileOwnershipMutation, error) {
	contentSHA256, err := readAuthFileSHA256Header(r, authFileExpectedContentSHA256Header, "expected content")
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	identities, err := readAuthFileIdentitiesHeader(
		r,
		authFileMutationIdentityHeader,
		"mutation",
	)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	if len(identities) == 0 {
		if contentSHA256 != "" {
			return authFileOwnershipMutation{}, errors.New("auth file content precondition requires mutation identity")
		}
		// Legacy callers do not identify the physical file before forwarding the
		// fields mutation. Serialize it globally so a runtime selector cannot race
		// a worker that coordinates by physical file name.
		return authFileOwnershipMutation{lockAll: true}, nil
	}
	if len(identities) != 1 {
		return authFileOwnershipMutation{}, errors.New("auth file field mutation requires one identity")
	}
	raw, err := readAndRestoreRequestBody(r, maxAuthFileMutationRequestBytes)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	var payload struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return authFileOwnershipMutation{}, fmt.Errorf("decode auth file fields mutation: %w", err)
	}
	selector := strings.TrimSpace(payload.Name)
	if selector == "" {
		return authFileOwnershipMutation{}, errors.New("auth file fields selector is required")
	}
	return authFileOwnershipMutation{
		fieldsMutation: &authFileFieldsMutation{
			selector:      selector,
			identity:      identities[0],
			contentSHA256: contentSHA256,
		},
	}, nil
}

func readJSONAuthFileOwnershipMutation(r *http.Request, statusPath bool) (authFileOwnershipMutation, error) {
	if r.Body == nil {
		return authFileOwnershipMutation{}, nil
	}
	raw, err := readAndRestoreRequestBody(r, maxAuthFileMutationRequestBytes)
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	var payload struct {
		Name                  string                          `json:"name"`
		Names                 []string                        `json:"names"`
		AuthIndex             json.RawMessage                 `json:"auth_index"`
		Disabled              json.RawMessage                 `json:"disabled"`
		CPAMPSourceFile       bool                            `json:"cpamp_source_file"`
		CPAMPPhysicalName     string                          `json:"cpamp_physical_name"`
		CPAMPRuntimeID        string                          `json:"cpamp_runtime_id"`
		CPAMPProvider         string                          `json:"cpamp_provider"`
		CPAMPAccountID        string                          `json:"cpamp_account_id"`
		CPAMPAccountSnapshot  string                          `json:"cpamp_account_snapshot"`
		CPAMPSourceIdentities []authFileSourceIdentityPayload `json:"cpamp_source_identities"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return authFileOwnershipMutation{}, nil
	}
	fileNames := normalizeFileNames(append(payload.Names, payload.Name))
	physicalName := strings.TrimSpace(payload.CPAMPPhysicalName)
	mutation := authFileOwnershipMutation{
		fileNames: fileNames,
		lockAll:   len(fileNames) > 0 && physicalName == "",
	}
	if statusPath || len(payload.Disabled) > 0 {
		sourceIdentities, sourceIdentityErr := normalizeAuthFileSourceIdentities(payload.CPAMPSourceIdentities)
		if sourceIdentityErr != nil {
			return authFileOwnershipMutation{}, sourceIdentityErr
		}
		if statusPath && payload.CPAMPSourceFile && len(sourceIdentities) == 0 {
			return authFileOwnershipMutation{}, errors.New("auth file source identities are required")
		}
		mutation.statusMutation = &authFileStatusMutation{
			selector:         strings.TrimSpace(payload.Name),
			authIndex:        normalizeJSONScalarString(payload.AuthIndex),
			sourceFile:       statusPath && payload.CPAMPSourceFile,
			sourceIdentities: sourceIdentities,
			physicalName:     physicalName,
			runtimeID:        strings.TrimSpace(payload.CPAMPRuntimeID),
			provider:         strings.TrimSpace(payload.CPAMPProvider),
			accountID:        strings.TrimSpace(payload.CPAMPAccountID),
			accountSnapshot:  strings.TrimSpace(payload.CPAMPAccountSnapshot),
			hasIdentity: strings.TrimSpace(payload.CPAMPProvider) != "" ||
				strings.TrimSpace(payload.CPAMPAccountID) != "" ||
				strings.TrimSpace(payload.CPAMPAccountSnapshot) != "",
		}
		if physicalName != "" || len(sourceIdentities) > 0 {
			mutation.lockAll = false
		}
	}
	return mutation, nil
}

func normalizeAuthFileSourceIdentities(payload []authFileSourceIdentityPayload) ([]cpaauthfiles.Identity, error) {
	identities := make([]cpaauthfiles.Identity, 0, len(payload))
	for _, item := range payload {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return nil, errors.New("auth file source identity name is required")
		}
		runtimeID := strings.TrimSpace(item.RuntimeID)
		if runtimeID == "" {
			return nil, errors.New("auth file source identity runtime_id is required")
		}
		identities = append(identities, cpaauthfiles.Identity{
			AuthFileName:      name,
			RuntimeID:         runtimeID,
			AuthIndex:         normalizeJSONScalarString(item.AuthIndex),
			Provider:          strings.TrimSpace(item.Provider),
			AccountIDSnapshot: strings.TrimSpace(item.AccountID),
			AccountSnapshot:   strings.TrimSpace(item.AccountSnapshot),
		})
	}
	return identities, nil
}

func normalizeJSONScalarString(raw json.RawMessage) string {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return ""
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	case json.Number:
		return strings.TrimSpace(typed.String())
	default:
		return ""
	}
}

func rewriteAuthFileStatusMutationRequest(r *http.Request, target cpaauthfiles.StatusMutationTarget, selector string) error {
	if r == nil || r.Body == nil {
		return errors.New("auth file status mutation body is required")
	}
	raw, err := readAndRestoreRequestBody(r, maxAuthFileMutationRequestBytes)
	if err != nil {
		return err
	}
	payload := make(map[string]json.RawMessage)
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("decode auth file status mutation: %w", err)
	}
	selector = strings.TrimSpace(selector)
	if selector == "" {
		selector = target.Selector
	}
	payload["name"], _ = json.Marshal(selector)
	delete(payload, "cpamp_source_file")
	delete(payload, "cpamp_physical_name")
	delete(payload, "cpamp_runtime_id")
	delete(payload, "cpamp_provider")
	delete(payload, "cpamp_account_id")
	delete(payload, "cpamp_account_snapshot")
	delete(payload, "cpamp_source_identities")
	if authIndex := strings.TrimSpace(target.File.AuthIndex); authIndex != "" {
		payload["auth_index"], _ = json.Marshal(authIndex)
	} else {
		delete(payload, "auth_index")
	}
	rewritten, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode auth file status mutation: %w", err)
	}
	restoreRequestBody(r, rewritten)
	return nil
}

func rewriteAuthFileFieldsMutationRequest(r *http.Request, selector string) error {
	if r == nil || r.Body == nil {
		return errors.New("auth file fields mutation body is required")
	}
	raw, err := readAndRestoreRequestBody(r, maxAuthFileMutationRequestBytes)
	if err != nil {
		return err
	}
	payload := make(map[string]json.RawMessage)
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("decode auth file fields mutation: %w", err)
	}
	selector = strings.TrimSpace(selector)
	if selector == "" {
		return errors.New("auth file fields mutation selector is required")
	}
	payload["name"], _ = json.Marshal(selector)
	rewritten, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode auth file fields mutation: %w", err)
	}
	restoreRequestBody(r, rewritten)
	return nil
}

func readMultipartAuthFileNames(r *http.Request) ([]string, error) {
	if r.Body == nil {
		return nil, nil
	}
	_, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || params["boundary"] == "" {
		return nil, nil
	}
	raw, err := readAndRestoreRequestBody(r, maxAuthFileMutationRequestBytes)
	if err != nil {
		return nil, err
	}
	reader := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
	fileNames := make([]string, 0)
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		fileNames = append(fileNames, part.FileName())
		_ = part.Close()
	}
	return normalizeFileNames(fileNames), nil
}

func successfulAuthFileOwnershipMutation(response *http.Response, mutation authFileOwnershipMutation) (authFileOwnershipMutation, error) {
	if !mutation.clearAll && len(mutation.fileNames) == 0 && len(mutation.ownershipTargets) == 0 {
		return mutation, nil
	}
	if response == nil || response.Body == nil {
		return mutation, nil
	}
	contentEncoding := strings.ToLower(strings.TrimSpace(response.Header.Get("Content-Encoding")))
	if contentEncoding != "" && contentEncoding != "identity" {
		return mutation, nil
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxAuthFileMutationResponseBytes+1))
	if err != nil {
		return authFileOwnershipMutation{}, err
	}
	if int64(len(raw)) > maxAuthFileMutationResponseBytes {
		return authFileOwnershipMutation{}, errAuthFileMutationBodyTooLarge
	}
	response.Body.Close()
	response.Body = io.NopCloser(bytes.NewReader(raw))
	response.ContentLength = int64(len(raw))

	var payload struct {
		Status   string   `json:"status"`
		OK       *bool    `json:"ok"`
		Success  *bool    `json:"success"`
		Deleted  *int     `json:"deleted"`
		Uploaded *int     `json:"uploaded"`
		Files    []string `json:"files"`
		Failed   []struct {
			Name string `json:"name"`
		} `json:"failed"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return mutation, nil
	}
	status := strings.ToLower(strings.TrimSpace(payload.Status))
	if (payload.OK != nil && !*payload.OK) ||
		(payload.Success != nil && !*payload.Success) ||
		status == "error" || status == "failed" ||
		(payload.Deleted != nil && *payload.Deleted <= 0) ||
		(payload.Uploaded != nil && *payload.Uploaded <= 0) {
		return authFileOwnershipMutation{}, nil
	}
	if fileNames := normalizeFileNames(payload.Files); len(fileNames) > 0 {
		return filterAuthFileOwnershipMutation(mutation, fileNames), nil
	}
	failed := make(map[string]struct{}, len(payload.Failed))
	for _, item := range payload.Failed {
		if fileName := strings.TrimSpace(item.Name); fileName != "" {
			failed[fileName] = struct{}{}
		}
	}
	if len(failed) == 0 {
		if status == "ok" || status == "success" ||
			(payload.OK != nil && *payload.OK) ||
			(payload.Success != nil && *payload.Success) {
			return mutation, nil
		}
		confirmedCount := -1
		if payload.Deleted != nil {
			confirmedCount = *payload.Deleted
		}
		if payload.Uploaded != nil {
			if confirmedCount >= 0 && confirmedCount != *payload.Uploaded {
				return mutation, nil
			}
			confirmedCount = *payload.Uploaded
		}
		if confirmedCount > 0 && confirmedCount == len(normalizeFileNames(mutation.fileNames)) {
			return mutation, nil
		}
		return mutation, nil
	}
	succeeded := make([]string, 0, len(mutation.fileNames))
	for _, fileName := range mutation.fileNames {
		if _, ok := failed[fileName]; !ok {
			succeeded = append(succeeded, fileName)
		}
	}
	return filterAuthFileOwnershipMutation(mutation, succeeded), nil
}

func filterAuthFileOwnershipMutation(mutation authFileOwnershipMutation, fileNames []string) authFileOwnershipMutation {
	normalizedFileNames := normalizeFileNames(fileNames)
	allowed := make(map[string]struct{}, len(normalizedFileNames))
	for _, fileName := range normalizedFileNames {
		allowed[fileName] = struct{}{}
	}
	filteredFileNames := make([]string, 0, len(mutation.fileNames))
	for _, fileName := range mutation.fileNames {
		fileName = strings.TrimSpace(fileName)
		if _, ok := allowed[fileName]; ok {
			filteredFileNames = append(filteredFileNames, fileName)
		}
	}
	ownershipTargets := make([]model.CodexInspectionDisableOwnershipTarget, 0, len(mutation.ownershipTargets))
	for _, target := range mutation.ownershipTargets {
		if _, ok := allowed[strings.TrimSpace(target.FileName)]; ok {
			ownershipTargets = append(ownershipTargets, target)
		}
	}
	return authFileOwnershipMutation{
		fileNames:        filteredFileNames,
		ownershipTargets: ownershipTargets,
		statusMutation:   mutation.statusMutation,
	}
}

func ownershipFileNames(items []store.CodexInspectionDisableOwnership) []string {
	fileNames := make([]string, 0, len(items))
	for _, item := range items {
		fileNames = append(fileNames, item.FileName)
	}
	return normalizeFileNames(fileNames)
}

func ownershipItemsNotMutated(items []store.CodexInspectionDisableOwnership, mutation authFileOwnershipMutation) []store.CodexInspectionDisableOwnership {
	if mutation.clearAll {
		return nil
	}
	result := make([]store.CodexInspectionDisableOwnership, 0, len(items))
	for _, item := range items {
		if !authFileOwnershipMutationMatchesItem(mutation, item) {
			result = append(result, item)
		}
	}
	return result
}

func authFileOwnershipMutationMatchesItem(mutation authFileOwnershipMutation, item store.CodexInspectionDisableOwnership) bool {
	for _, fileName := range mutation.fileNames {
		if item.FileName == fileName {
			return true
		}
	}
	for _, target := range mutation.ownershipTargets {
		if ownershipTargetMatchesItem(target, item) {
			return true
		}
	}
	return false
}

func ownershipTargetMatchesItem(target model.CodexInspectionDisableOwnershipTarget, item store.CodexInspectionDisableOwnership) bool {
	if strings.TrimSpace(target.FileName) != strings.TrimSpace(item.FileName) {
		return false
	}
	if target.Provider != nil {
		itemProvider := strings.TrimSpace(item.Provider)
		if itemProvider != "" && normalizeOwnershipProvider(*target.Provider) != normalizeOwnershipProvider(itemProvider) {
			return false
		}
	}
	if target.AuthIndex != nil {
		authIndex := strings.TrimSpace(*target.AuthIndex)
		itemAuthIndex := strings.TrimSpace(item.AuthIndex)
		if authIndex == "" {
			if itemAuthIndex != "" {
				return false
			}
		} else if itemAuthIndex != "" && itemAuthIndex != authIndex {
			return false
		}
	}
	if target.AccountID != nil {
		accountID := strings.TrimSpace(*target.AccountID)
		itemAccountID := strings.TrimSpace(item.AccountID)
		if accountID == "" {
			if itemAccountID != "" {
				return false
			}
		} else if itemAccountID != "" {
			if itemAccountID != accountID {
				return false
			}
		} else if itemAccountSnapshot := strings.TrimSpace(item.AccountSnapshot); itemAccountSnapshot != "" {
			if target.AccountSnapshot == nil || strings.TrimSpace(*target.AccountSnapshot) != itemAccountSnapshot {
				return false
			}
		}
	}
	if (target.AccountID == nil || strings.TrimSpace(*target.AccountID) == "") && target.AccountSnapshot != nil {
		accountSnapshot := strings.TrimSpace(*target.AccountSnapshot)
		itemAccountSnapshot := strings.TrimSpace(item.AccountSnapshot)
		if accountSnapshot == "" {
			if itemAccountSnapshot != "" {
				return false
			}
		} else if itemAccountSnapshot != "" && itemAccountSnapshot != accountSnapshot {
			return false
		}
	}
	return true
}

func normalizeOwnershipProvider(value string) string {
	provider := strings.ToLower(strings.TrimSpace(value))
	provider = strings.ReplaceAll(provider, "_", "-")
	switch provider {
	case "", "codex":
		return "codex"
	case "x-ai", "grok":
		return "xai"
	default:
		return provider
	}
}

func readAndRestoreRequestBody(r *http.Request, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if errClose := r.Body.Close(); errClose != nil {
		return nil, errClose
	}
	if int64(len(raw)) > limit {
		return nil, errAuthFileMutationBodyTooLarge
	}
	restoreRequestBody(r, raw)
	return raw, nil
}

func normalizeFileNames(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		fileName := strings.TrimSpace(value)
		if fileName == "" {
			continue
		}
		if _, ok := seen[fileName]; ok {
			continue
		}
		seen[fileName] = struct{}{}
		result = append(result, fileName)
	}
	return result
}

func restoreRequestBody(r *http.Request, body []byte) {
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	bodyCopy := append([]byte(nil), body...)
	r.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(bodyCopy)), nil
	}
}

func rewriteCodexInviteOrigin(header http.Header, target *url.URL) {
	if header == nil || target == nil || header.Get(codexInviteOriginHeader) == "" {
		return
	}
	origin := target.Scheme + "://" + target.Host
	if origin == "://" {
		return
	}
	header.Set(codexInviteOriginHeader, origin)
}

func rewritePluginManagementOriginBody(r *http.Request, target *url.URL) error {
	if r == nil || r.Body == nil || target == nil || !isJSONContentType(r.Header.Get("Content-Type")) {
		return nil
	}
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	if errClose := r.Body.Close(); errClose != nil {
		return errClose
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		restoreRequestBody(r, raw)
		return nil
	}

	var payload map[string]json.RawMessage
	if errUnmarshal := json.Unmarshal(raw, &payload); errUnmarshal != nil {
		restoreRequestBody(r, raw)
		return nil
	}
	if _, ok := payload[managementOriginJSONField]; !ok {
		restoreRequestBody(r, raw)
		return nil
	}
	origin := target.Scheme + "://" + target.Host
	if origin == "://" {
		restoreRequestBody(r, raw)
		return nil
	}
	encodedOrigin, errMarshal := json.Marshal(origin)
	if errMarshal != nil {
		restoreRequestBody(r, raw)
		return errMarshal
	}
	payload[managementOriginJSONField] = encodedOrigin
	next, errMarshal := json.Marshal(payload)
	if errMarshal != nil {
		restoreRequestBody(r, raw)
		return errMarshal
	}
	restoreRequestBody(r, next)
	return nil
}

func isJSONContentType(value string) bool {
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(value, ";")[0]))
	return contentType == "application/json" || strings.HasSuffix(contentType, "+json")
}

func (s *Service) ProxyModelList(w http.ResponseWriter, r *http.Request, writeError func(http.ResponseWriter, int, error), methodNotAllowed func(http.ResponseWriter)) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w)
		return
	}
	if !isModelListPath(r.URL.Path) {
		writeError(w, http.StatusNotFound, errors.New("model list proxy path must be /v1/models"))
		return
	}
	setup, ok, err := s.resolveSetup(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if !ok {
		writeError(w, http.StatusPreconditionRequired, errors.New("usage service is not configured"))
		return
	}
	target, err := url.Parse(setup.CPAUpstreamURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	originalDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		originalDirector(req)
		req.URL.Scheme = target.Scheme
		req.URL.Host = target.Host
		req.Host = target.Host
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, err error) {
		writeError(w, http.StatusBadGateway, err)
	}
	proxy.ServeHTTP(w, r)
}

func isModelListPath(path string) bool {
	cleaned := strings.TrimRight(path, "/")
	return cleaned == "/v1/models" || cleaned == "/models"
}

func isManagementPath(path string) bool {
	if isStrictManagementPath(path) {
		return true
	}
	return IsCPAPluginResourcePath(path)
}

func isStrictManagementPath(path string) bool {
	return path == "/v0/management" || strings.HasPrefix(path, "/v0/management/")
}

func IsCPAPluginManagementPath(path string) bool {
	cleaned := strings.TrimRight(path, "/")
	if !strings.HasPrefix(cleaned, cpaManagementPrefix+"/") {
		return false
	}
	rest := strings.TrimPrefix(cleaned, cpaManagementPrefix+"/")
	head, _, _ := strings.Cut(rest, "/")
	if head == "" {
		return false
	}
	_, reserved := cpaBuiltinManagementPathHeads[head]
	return !reserved
}

func IsCPAPluginResourcePath(path string) bool {
	cleaned := strings.TrimRight(path, "/")
	return cleaned == cpaPluginResourcePrefix || strings.HasPrefix(cleaned, cpaPluginResourcePrefix+"/")
}

// IsCPAV8APIKeysConfigPath matches the v8 API-key config subtree on a path
// segment boundary, so siblings such as /config/api-keys-x are excluded.
func IsCPAV8APIKeysConfigPath(path string) bool {
	return path == cpaV8APIKeysConfigPath || strings.HasPrefix(path, cpaV8APIKeysConfigPath+"/")
}

// IsV8PluginConfigCandidate also identifies invalid variants that must not go
// through ServeMux's path-cleaning redirects.
func IsV8PluginConfigCandidate(requestPath string) bool {
	cleaned := path.Clean(requestPath)
	return strings.HasPrefix(requestPath, cpaV8PluginConfigPath) ||
		cleaned == cpaV8PluginConfigPath || strings.HasPrefix(cleaned, cpaV8PluginConfigPath+"/")
}

// IsCPAV8PluginConfigPath allows the exact collection or one plain child key.
func IsCPAV8PluginConfigPath(u *url.URL) bool {
	if !isCanonicalRequestPath(u) || u.EscapedPath() != u.Path {
		return false
	}
	if u.Path == cpaV8PluginConfigPath {
		return true
	}
	child, ok := strings.CutPrefix(u.Path, cpaV8PluginConfigPath+"/")
	return ok && child != "" && !strings.ContainsAny(child, "/\\%")
}

// IsCPAV8CodexReauthPath matches only the exact OAuth start path. Siblings such
// as /oauth/status and trailing-slash aliases stay unreachable.
func IsCPAV8CodexReauthPath(path string) bool {
	return path == cpaV8CodexReauthPath
}

func IsV8InternalStreamingCandidate(requestPath string) bool {
	cleaned := path.Clean(requestPath)
	return strings.HasPrefix(requestPath, cpaV8InternalStreamingPath) ||
		cleaned == cpaV8InternalStreamingPath || cleaned == cpaV8InternalStreamingCachePath
}

func IsCPAV8InternalStreamingPath(u *url.URL) bool {
	return isCanonicalRequestPath(u) && u.EscapedPath() == u.Path &&
		(u.Path == cpaV8InternalStreamingPath || u.Path == cpaV8InternalStreamingCachePath)
}

// isCanonicalRequestPath rejects percent-encoded or dot-segment paths. The
// ServeMux does not clean escaped dot segments, so a prefix check alone would
// let /api-keys/%2e%2e/... resolve to another route upstream.
func isCanonicalRequestPath(u *url.URL) bool {
	if u.RawPath != "" {
		return false
	}
	for _, segment := range strings.Split(u.Path, "/") {
		if segment == "." || segment == ".." {
			return false
		}
	}
	return true
}

func (s *Service) resolveSetup(ctx context.Context) (store.Setup, bool, error) {
	return s.managerConfigService.ResolveSetup(ctx)
}

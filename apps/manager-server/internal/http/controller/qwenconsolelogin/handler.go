package qwenconsolelogin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/app"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/middleware"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
)

const (
	routePath      = "/usage-service/qwen-console-login"
	launchCooldown = 45 * time.Second
)

// Handler requests official QwenCloud or Bailian console login in the interactive Windows session.
type Handler struct {
	App *app.Context

	now   func() time.Time
	start func(context.Context, string) error

	mu     sync.Mutex
	lastAt map[string]time.Time
}

type startResponse struct {
	Started     bool   `json:"started"`
	AlreadyOpen bool   `json:"alreadyOpen,omitempty"`
	ConsoleSite string `json:"consoleSite"`
}

func (h *Handler) Handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if strings.TrimRight(r.URL.Path, "/") != routePath {
		response.MethodNotAllowed(w)
		return
	}
	if !middleware.AuthorizePanel(w, r, h.App.AdminAuthService) {
		return
	}
	if r.Method == http.MethodGet && r.URL.Query().Get("consoleSite") == "qwencloud" {
		h.cloudStatus(w)
		return
	}
	if r.Method != http.MethodPost {
		response.MethodNotAllowed(w)
		return
	}
	if runtime.GOOS != "windows" {
		response.Error(w, http.StatusNotImplemented, errUnsupportedPlatform)
		return
	}

	site := "domestic"
	if r.Body != nil {
		var body struct {
			ConsoleSite string `json:"consoleSite"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch strings.ToLower(strings.TrimSpace(body.ConsoleSite)) {
		case "", "domestic":
		case "qwencloud":
			site = "qwencloud"
		case "international":
			site = "international"
		default:
			response.Error(w, http.StatusBadRequest, errInvalidConsoleSite)
			return
		}
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.clock()
	if last := h.lastAt[site]; !last.IsZero() && now.Sub(last) < launchCooldown {
		w.Header().Set("Cache-Control", "no-store")
		response.JSON(w, http.StatusOK, startResponse{Started: true, AlreadyOpen: true, ConsoleSite: site})
		return
	}

	start := h.start
	if start == nil {
		start = startConsoleLogin
	}
	if err := start(r.Context(), site); err != nil {
		response.Error(w, http.StatusFailedDependency, errTaskUnavailable)
		return
	}
	if h.lastAt == nil {
		h.lastAt = make(map[string]time.Time)
	}
	h.lastAt[site] = now
	w.Header().Set("Cache-Control", "no-store")
	response.JSON(w, http.StatusOK, startResponse{Started: true, ConsoleSite: site})
}

func (h *Handler) clock() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

func startConsoleLogin(ctx context.Context, site string) error {
	var task string
	switch site {
	case "qwencloud":
		task = `\CPA-QwenCloudLogin`
	case "domestic":
		task = `\CPA-QwenConsoleLogin-Domestic`
	case "international":
		task = `\CPA-QwenConsoleLogin-International`
	default:
		return errInvalidConsoleSite
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// A Windows service cannot open a browser in the interactive desktop.
	scheduler := filepath.Join(os.Getenv("SystemRoot"), "System32", "schtasks.exe")
	return exec.CommandContext(ctx, scheduler, "/Run", "/TN", task).Run()
}

var (
	errUnsupportedPlatform = errors.New("qwen_console_login_windows_only")
	errInvalidConsoleSite  = errors.New("qwen_console_login_invalid_site")
	errTaskUnavailable     = errors.New("qwen_console_login_task_unavailable")
)

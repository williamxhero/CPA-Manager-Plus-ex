package qwenconsolelogin

import (
	"encoding/json"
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
	routePath           = "/usage-service/qwen-console-login"
	defaultDeployDir    = `C:\ProgramData\cpa-qwen-quota`
	defaultBlPath       = `C:\ProgramData\bailian-cli\bl.cmd`
	launchCooldown        = 45 * time.Second
)

// Handler starts the official Bailian console browser login for Coding Plan
// quota refresh. Scheduled refresh stays silent; only this interactive path
// opens a browser. Fixed argv only — no shell interpolation of caller input.
type Handler struct {
	App *app.Context

	deployDir string
	blPath    string
	now       func() time.Time
	start     func(blPath, site string) (int, error)

	mu       sync.Mutex
	lastAt   time.Time
	lastPID  int
}

type startResponse struct {
	Started     bool   `json:"started"`
	AlreadyOpen bool   `json:"alreadyOpen,omitempty"`
	PID         int    `json:"pid,omitempty"`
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
			site = "domestic"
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
	if !h.lastAt.IsZero() && now.Sub(h.lastAt) < launchCooldown && h.lastPID > 0 {
		w.Header().Set("Cache-Control", "no-store")
		response.JSON(w, http.StatusOK, startResponse{Started: true, AlreadyOpen: true, PID: h.lastPID, ConsoleSite: site})
		return
	}

	bl := h.resolveBlPath()
	if _, err := os.Stat(bl); err != nil {
		response.Error(w, http.StatusFailedDependency, err)
		return
	}
	start := h.start
	if start == nil {
		start = startConsoleLogin
	}
	pid, err := start(bl, site)
	if err != nil {
		response.Error(w, http.StatusInternalServerError, err)
		return
	}
	h.lastAt = now
	h.lastPID = pid
	w.Header().Set("Cache-Control", "no-store")
	response.JSON(w, http.StatusOK, startResponse{Started: true, PID: pid, ConsoleSite: site})
}

func (h *Handler) clock() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

func (h *Handler) resolveBlPath() string {
	if strings.TrimSpace(h.blPath) != "" {
		return h.blPath
	}
	dir := h.deployDir
	if dir == "" {
		dir = defaultDeployDir
	}
	configPath := filepath.Join(dir, "refresh.config.json")
	raw, err := os.ReadFile(configPath)
	if err == nil {
		var cfg struct {
			BlPath string `json:"blPath"`
		}
		if json.Unmarshal(raw, &cfg) == nil {
			if path := strings.TrimSpace(cfg.BlPath); path != "" {
				return path
			}
		}
	}
	return defaultBlPath
}

func startConsoleLogin(blPath, site string) (int, error) {
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), `System32\cmd.exe`), "/c", blPath, "auth", "login", "--console", "--console-site", site)
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	return cmd.Process.Pid, nil
}

type plainError string

func (e plainError) Error() string { return string(e) }

const (
	errUnsupportedPlatform = plainError("qwen_console_login_windows_only")
	errInvalidConsoleSite  = plainError("qwen_console_login_invalid_site")
)

package qwenconsolelogin

import (
	"encoding/json"
	"errors"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// This is an account observation only. Never feed it to a credential gate.
type cloudWindow struct {
	Edition   string   `json:"edition"`
	Name      string   `json:"name"`
	Unit      string   `json:"unit,omitempty"`
	Used      *float64 `json:"used,omitempty"`
	Total     *float64 `json:"total,omitempty"`
	Remaining *float64 `json:"remaining,omitempty"`
	ResetAt   string   `json:"resetAt,omitempty"`
}
type cloudAccount struct {
	Schema     int           `json:"schemaVersion"`
	Source     string        `json:"source"`
	Scope      string        `json:"scope"`
	Status     string        `json:"status"`
	ObservedAt int64         `json:"observedAtMs"`
	Windows    []cloudWindow `json:"windows"`
}

func (h *Handler) cloudStatus(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	h.mu.Lock()
	started := h.lastAt["qwencloud"]
	h.mu.Unlock()
	starting := !started.IsZero() && h.clock().Sub(started) < 15*time.Second
	f, err := os.Open(filepath.Join(h.App.Config.DataDir, "qwencloud-account.json"))
	if os.IsNotExist(err) && starting {
		response.JSON(w, http.StatusOK, map[string]string{"status": "pending"})
		return
	}
	if os.IsNotExist(err) {
		response.JSON(w, http.StatusOK, map[string]string{"status": "idle"})
		return
	}
	var a cloudAccount
	if err == nil {
		defer f.Close()
		err = json.NewDecoder(io.LimitReader(f, 65536)).Decode(&a)
	}
	if err == nil && a.Schema == 1 && a.Scope == "account" && a.Source == "qianwen_cli" && a.ObservedAt > 0 {
		if starting && a.ObservedAt < started.UnixMilli() {
			response.JSON(w, http.StatusOK, map[string]string{"status": "pending"})
			return
		}
		switch a.Status {
		case "pending", "login_required", "error", "no_plan":
			a.Windows = nil
		case "success":
		default:
			response.Error(w, http.StatusBadGateway, errCloudStatus)
			return
		}
		response.JSON(w, http.StatusOK, a)
		return
	}
	response.Error(w, http.StatusBadGateway, errCloudStatus)
}

var errCloudStatus = errors.New("qwencloud_account_unavailable")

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
	generation string
	Schema     int           `json:"schemaVersion"`
	Source     string        `json:"source"`
	Scope      string        `json:"scope"`
	Status     string        `json:"status"`
	ObservedAt int64         `json:"observedAtMs"`
	Windows    []cloudWindow `json:"windows"`
}

func readCloudAccount(path string) (cloudAccount, error) {
	var a cloudAccount
	f, err := os.Open(path)
	if err != nil {
		return a, err
	}
	defer f.Close()
	disk := struct {
		*cloudAccount
		Generation string `json:"cacheGeneration"`
	}{cloudAccount: &a}
	if json.NewDecoder(io.LimitReader(f, 65536)).Decode(&disk) != nil || a.Schema != 1 || a.Scope != "account" || a.Source != "qianwen_cli" || a.ObservedAt <= 0 {
		return cloudAccount{}, errCloudStatus
	}
	a.generation = disk.Generation
	switch a.Status {
	case "success":
	case "pending", "login_required", "error", "no_plan":
		a.Windows = nil
	default:
		return cloudAccount{}, errCloudStatus
	}
	return a, nil
}

func (h *Handler) cloudStatus(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	h.mu.Lock()
	started := h.lastAt["qwencloud"]
	h.mu.Unlock()
	dir := h.App.Config.DataDir
	a, err := readCloudAccount(filepath.Join(dir, "qwencloud-account.json"))
	if os.IsNotExist(err) {
		a.Status = "idle"
	} else if err != nil {
		response.Error(w, http.StatusBadGateway, errCloudStatus)
		return
	}
	out := struct {
		cloudAccount
		LastSuccess *cloudAccount `json:"lastSuccess"`
	}{cloudAccount: a}
	if !started.IsZero() && h.clock().Sub(started) < 15*time.Second && a.ObservedAt < started.UnixMilli() {
		out.cloudAccount = cloudAccount{Status: "pending", ObservedAt: started.UnixMilli()}
		if a.Status == "success" {
			out.LastSuccess = &a
		}
	}
	if out.Status != "success" && out.Status != "no_plan" && out.LastSuccess == nil {
		if last, e := readCloudAccount(filepath.Join(dir, "qwencloud-account-last-success.json")); e == nil && last.Status == "success" && last.generation == a.generation {
			out.LastSuccess = &last
		}
	}
	response.JSON(w, http.StatusOK, out)
}

var errCloudStatus = errors.New("qwencloud_account_unavailable")

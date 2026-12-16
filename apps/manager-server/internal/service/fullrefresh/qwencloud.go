package fullrefresh

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// One CLI account per Windows session. Keep its clock separate from credential
// jobs: these observations cannot authorize credential recovery.
func (s *Service) scheduleCloudAccount(ctx context.Context, inv Inventory, now int64, interval time.Duration, launch func(context.Context) error) {
	if interval <= 0 || ctx.Err() != nil {
		return
	}
	const key = "qwencloud-account:last-launch"
	for _, source := range inv.Sources {
		if source.Reason != "qwencloud_quota_unsupported" || source.Request.Kind != Credential {
			continue
		}
		last, err := s.Store.FullRefreshDue(ctx, key)
		if err != nil || (last > 0 && now-last < interval.Milliseconds()) {
			return
		}
		if launch(ctx) == nil {
			_ = s.Store.SaveFullRefreshDue(ctx, key, now)
		}
		return
	}
}
func startCloudAccountRefresh(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "schtasks.exe"), "/Run", "/TN", `\CPA-QwenCloudRefresh`).Run()
}

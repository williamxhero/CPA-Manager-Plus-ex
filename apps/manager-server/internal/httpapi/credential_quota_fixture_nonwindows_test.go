//go:build !windows

package httpapi

import "os/exec"

func hideQuotaCoreFixture(_ *exec.Cmd) {}

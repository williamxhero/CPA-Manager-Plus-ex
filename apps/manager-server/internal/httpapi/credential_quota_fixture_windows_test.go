package httpapi

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func hideQuotaCoreFixture(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}

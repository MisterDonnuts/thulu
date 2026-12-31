//go:build unix

package execagent

import (
	"errors"
	"os/exec"
	"syscall"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

func ownProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			return apperr.Wrap(err, "execagent.errors.kill_group")
		}
		return nil
	}
}

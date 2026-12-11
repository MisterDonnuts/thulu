//go:build unix

package execagent

import (
	"errors"
	"os/exec"
	"syscall"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// A group of its own lets timeout or cancel kill a bash -lc's children, which would survive
// reparented to PID 1. setsid children (init_run's script) are never touched.
func ownProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
			return apperr.Wrap(err, "execagent.errors.kill_group")
		}
		return nil
	}
}

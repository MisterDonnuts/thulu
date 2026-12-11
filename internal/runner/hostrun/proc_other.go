//go:build !unix

package hostrun

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"syscall"
)

const processControl = false

func setProcessGroup(*exec.Cmd) {}

func terminate(cmd *exec.Cmd) { kill(cmd) }

func kill(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
}

func commandLine(context.Context, int) (string, error) {
	return "", errors.ErrUnsupported
}

func groupHasMembers(context.Context, int) bool { return false }

func signalPid(int, syscall.Signal) error { return errors.ErrUnsupported }

func procDetails(context.Context) (map[int]procDetail, map[int][]string) { return nil, nil }

func killRun(context.Context, *runTracker, io.Writer) []procInfo { return nil }

func ownGroup() int { return 0 }

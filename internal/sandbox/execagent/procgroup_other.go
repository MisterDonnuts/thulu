//go:build !unix

package execagent

import "os/exec"

func ownProcessGroup(*exec.Cmd) {}

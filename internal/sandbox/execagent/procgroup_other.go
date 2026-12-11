//go:build !unix

package execagent

import "os/exec"

// No-op: the exec agent runs only in Linux sandboxes.
func ownProcessGroup(*exec.Cmd) {}

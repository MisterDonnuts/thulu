package hostrun

import (
	"os"
	"syscall"
)

// SIGHUP comes when the runner's terminal closes; Go's default would end the runner on the spot
// with every run still running.
var StopSignals = []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}

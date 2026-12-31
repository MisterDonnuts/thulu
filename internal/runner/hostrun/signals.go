package hostrun

import (
	"os"
	"syscall"
)

var StopSignals = []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}

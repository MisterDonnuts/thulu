//go:build !darwin && !linux

package hostrun

import (
	"context"
	"errors"
	"time"
)

const procTableSupported = false

func listProcs() ([]procInfo, error) { return nil, errors.ErrUnsupported }

func lookupProc(int) (procInfo, bool) { return procInfo{}, false }

func procEnv(int) ([]string, error) { return nil, errors.ErrUnsupported }

func procCwds(context.Context, []int) map[int]string { return nil }

func machineBootTime() (time.Time, bool) { return time.Time{}, false }

func startUnits(time.Time) int64 { return 0 }

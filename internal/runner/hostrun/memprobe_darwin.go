package hostrun

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

type hostMemory struct{}

func (hostMemory) AvailableMB() (int64, error) {
	level, err := unix.SysctlUint32("kern.memorystatus_level")
	if err != nil {
		return 0, apperr.Wrap(err, "hostrun.errors.memory_probe")
	}
	total, err := unix.SysctlUint64("hw.memsize")
	if err != nil {
		return 0, apperr.Wrap(err, "hostrun.errors.memory_probe")
	}
	return int64(total/100*uint64(level)) >> 20, nil //nolint:gosec // G115: a percent of the machine's memory fits
}

var footprintEvery = 10 * time.Second

type darwinSampler struct {
	lastTop time.Time
	top     map[procKey]int64
}

func newHostSampler() memSampler { return &darwinSampler{top: map[procKey]int64{}} }

var procMemory = rusageMemory

func (s *darwinSampler) sample(ctx context.Context, procs []procInfo) map[procKey]int64 {
	if len(procs) == 0 {
		return nil
	}
	held := make(map[procKey]int64, len(procs))
	var rest []procInfo
	for _, p := range procs {
		resident, footprint, err := procMemory(p.PID)
		if errors.Is(err, syscall.ESRCH) {
			continue
		}
		if err != nil {
			rest = append(rest, p)
			continue
		}
		held[p.key()] = max(resident, footprint)
	}
	if len(rest) > 0 {
		for k, kb := range s.fallback(ctx, rest) {
			held[k] = kb
		}
	}
	return held
}

func (s *darwinSampler) fallback(ctx context.Context, procs []procInfo) map[procKey]int64 {
	ctx, cancel := context.WithTimeout(ctx, detailsTimeout)
	defer cancel()
	list := pidList(procs)
	out, err := exec.CommandContext(ctx, "ps", "-o", "pid=,rss=", "-p", strings.Join(list, ",")).Output() //nolint:gosec // see above
	if err != nil && len(out) == 0 {
		logx.Warn(apperr.Wrap(err, "hostrun.errors.ps_all"), "hostrun.log.memory_sample_failed")
	}
	rss := parsePSRSS(out)
	if time.Since(s.lastTop) >= footprintEvery {
		s.lastTop = time.Now()
		args := make([]string, 0, 6+2*len(list))
		args = append(args, "-l", "1", "-s", "0", "-stats", "pid,mem")
		for _, pid := range list {
			args = append(args, "-pid", pid)
		}
		top, err := exec.CommandContext(ctx, "top", args...).Output() //nolint:gosec // see above
		if err != nil {
			logx.Warn(apperr.Wrap(err, "hostrun.errors.top"), "hostrun.log.memory_sample_failed")
		}
		fresh := parseTopMem(top)
		clear(s.top)
		for _, p := range procs {
			if kb, ok := fresh[p.PID]; ok {
				s.top[p.key()] = kb
			}
		}
	}
	held := make(map[procKey]int64, len(procs))
	for _, p := range procs {
		held[p.key()] = max(rss[p.PID], s.top[p.key()])
	}
	return held
}

//go:cgo_import_dynamic libproc_proc_pid_rusage proc_pid_rusage "/usr/lib/libSystem.B.dylib"

var libprocProcPidRusageTrampolineAddr uintptr

//go:linkname syscallSyscall syscall.syscall
func syscallSyscall(fn, a1, a2, a3 uintptr) (r1, r2 uintptr, err syscall.Errno)

const (
	rusageInfoV0          = 0
	rusageInfoV0Size      = 96
	rusageResidentOffset  = 16 + 6*8
	rusageFootprintOffset = 16 + 7*8
)

func rusageMemory(pid int) (resident, footprint int64, err error) {
	var buf [rusageInfoV0Size]byte
	_, _, errno := syscallSyscall(libprocProcPidRusageTrampolineAddr, uintptr(pid), rusageInfoV0,
		uintptr(unsafe.Pointer(&buf[0]))) //nolint:gosec // see above
	if errno != 0 {
		return 0, 0, errno
	}
	return kbOf(binary.LittleEndian.Uint64(buf[rusageResidentOffset:])),
		kbOf(binary.LittleEndian.Uint64(buf[rusageFootprintOffset:])), nil
}

func kbOf(b uint64) int64 {
	kb := b >> 10
	if kb > math.MaxInt64 {
		return math.MaxInt64
	}
	return int64(kb)
}

func pidList(procs []procInfo) []string {
	out := make([]string, 0, len(procs))
	for _, p := range procs {
		out = append(out, strconv.Itoa(p.PID))
	}
	return out
}

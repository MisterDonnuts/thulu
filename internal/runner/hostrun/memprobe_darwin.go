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

// hostMemory reads the machine's available memory: kern.memorystatus_level is the percent of memory
// macOS counts as available (free, inactive, purgeable), of hw.memsize.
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

// How often at most the fallback asks top for the footprint of the processes the kernel call could
// not read; ps runs at every check of the fallback.
var footprintEvery = 10 * time.Second

// darwinSampler takes, for each process, the larger of its resident size and its physical footprint.
// The resident size leaves out the pages macOS compressed or swapped out: a dev server that sits idle
// under memory pressure keeps a small resident size and gigabytes in the compressor, which is how the
// ng serve of the 2026-11-25 incident grew to 7.5 GB. The resident size can still be the larger one,
// because it counts clean and shared pages the footprint leaves out (a VS Code renderer: RSS 607 MB,
// footprint 378 MB), hence the max.
//
// Both come from the kernel through proc_pid_rusage, one call per process and no program started.
// The sampler used to run ps and top for them, and on 2026-12-03 that is what failed: with the disk
// full and the memory gone, ps was killed and top timed out, so the run's cap read nothing and the
// machine panicked. ps and top stay as the fallback for a process the call cannot read.
//
// Checked against top on this kind of machine before relying on it (macOS 27, 16 GB, 2026-12-04):
// Slack's renderer, footprint 394 MB by the call and MEM 395M by top; Chrome's helper, 97 MB and 98M.
type darwinSampler struct {
	lastTop time.Time
	top     map[procKey]int64
}

func newHostSampler() memSampler { return &darwinSampler{top: map[procKey]int64{}} }

// procMemory reads one process's resident size and physical footprint in KB; a test swaps it.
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
			// It ended between the process list and this read: it holds nothing now, and ps would
			// only fail on it.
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

// fallback reads with ps and top the processes the kernel call could not read.
func (s *darwinSampler) fallback(ctx context.Context, procs []procInfo) map[procKey]int64 {
	ctx, cancel := context.WithTimeout(ctx, detailsTimeout)
	defer cancel()
	list := pidList(procs)
	// ps exits 1 when one of the pids is gone; it still prints the others. G204: a fixed program and
	// numbers.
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
		// G204: a fixed program; the arguments are flags and pids.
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

// proc_pid_rusage(3) from libSystem, reached the way golang.org/x/sys reaches libc without cgo (the
// runner builds with CGO_ENABLED=0): the linker imports the symbol, a trampoline in
// memprobe_darwin.s jumps to it, and the runtime's syscall.syscall calls the trampoline on the system
// stack and reads errno when it returns -1.
//
//go:cgo_import_dynamic libproc_proc_pid_rusage proc_pid_rusage "/usr/lib/libSystem.B.dylib"

// The trampoline's address, set in memprobe_darwin.s.
var libprocProcPidRusageTrampolineAddr uintptr

//go:linkname syscallSyscall syscall.syscall
func syscallSyscall(fn, a1, a2, a3 uintptr) (r1, r2 uintptr, err syscall.Errno)

// RUSAGE_INFO_V0, and the offsets of ri_resident_size and ri_phys_footprint in struct
// rusage_info_v0 (sys/resource.h): a 16-byte uuid, then uint64 fields.
const (
	rusageInfoV0          = 0
	rusageInfoV0Size      = 96
	rusageResidentOffset  = 16 + 6*8
	rusageFootprintOffset = 16 + 7*8
)

// rusageMemory is proc_pid_rusage(pid, RUSAGE_INFO_V0). Another user's process (the runner's are
// its own) answers EPERM, a process that ended ESRCH.
func rusageMemory(pid int) (resident, footprint int64, err error) {
	var buf [rusageInfoV0Size]byte
	// G103: the kernel fills buf, which outlives the call; the pointer is not kept.
	_, _, errno := syscallSyscall(libprocProcPidRusageTrampolineAddr, uintptr(pid), rusageInfoV0,
		uintptr(unsafe.Pointer(&buf[0]))) //nolint:gosec // see above
	if errno != 0 {
		return 0, 0, errno
	}
	return kbOf(binary.LittleEndian.Uint64(buf[rusageResidentOffset:])),
		kbOf(binary.LittleEndian.Uint64(buf[rusageFootprintOffset:])), nil
}

// kbOf turns a byte count into KB.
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

package hostrun

import (
	"bytes"
	"context"
	"encoding/binary"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type procInfo struct {
	PID, PPID, PGID int
	SID             int
	Start           int64
	Comm            string
	Zombie          bool
}

type procKey struct {
	PID   int
	Start int64
}

func (p procInfo) key() procKey { return procKey{PID: p.PID, Start: p.Start} }

type procDetail struct {
	RSSKB   int64
	Command string
}

type procOS struct {
	list    func() ([]procInfo, error)
	lookup  func(pid int) (procInfo, bool)
	env     func(pid int) ([]string, error)
	signal  func(pid int, sig syscall.Signal) error
	details func(ctx context.Context) (map[int]procDetail, map[int][]string)
	cwds    func(ctx context.Context, pids []int) map[int]string
	forks   func() (forkWatch, error)
	boot    func() (time.Time, bool)
	startAt func(time.Time) int64
}

type forkWatch interface {
	events() <-chan struct{}
	sync(members []procInfo) int
	close()
}

var hostProcs = procOS{list: listProcs, lookup: lookupProc, env: procEnv, signal: signalPid, details: procDetails,
	cwds: procCwds, forks: newForkWatch, boot: machineBootTime, startAt: startUnits}

func parseProcArgs(b []byte) (argv, env []string, err error) {
	var argc int32
	if len(b) < 4 {
		return nil, nil, apperr.Invalid("hostrun.errors.procargs")
	}
	if rerr := binary.Read(bytes.NewReader(b[:4]), binary.NativeEndian, &argc); rerr != nil {
		return nil, nil, apperr.Wrap(rerr, "hostrun.errors.procargs")
	}
	rest := b[4:]
	i := bytes.IndexByte(rest, 0)
	if i < 0 {
		return nil, nil, apperr.Invalid("hostrun.errors.procargs")
	}
	rest = bytes.TrimLeft(rest[i:], "\x00")
	fields := bytes.Split(rest, []byte{0})
	n := 0
	for ; n < len(fields) && n < int(argc); n++ {
		argv = append(argv, string(fields[n]))
	}
	for _, f := range fields[n:] {
		if len(f) == 0 {
			break
		}
		env = append(env, string(f))
	}
	return argv, env, nil
}

// The command in parentheses may hold spaces and parentheses, so fields count from the last ')'.
func parseProcStat(b []byte) (procInfo, error) {
	s := string(b)
	open, closing := strings.IndexByte(s, '('), strings.LastIndexByte(s, ')')
	if open < 0 || closing < open {
		return procInfo{}, apperr.Invalid("hostrun.errors.proc_stat")
	}
	pid, err := strconv.Atoi(strings.TrimSpace(s[:open]))
	if err != nil {
		return procInfo{}, apperr.Wrap(err, "hostrun.errors.proc_stat")
	}
	f := strings.Fields(s[closing+1:])
	const state, ppid, pgrp, session, start = 0, 1, 2, 3, 19
	if len(f) <= start {
		return procInfo{}, apperr.Invalid("hostrun.errors.proc_stat")
	}
	p := procInfo{PID: pid, Comm: s[open+1 : closing], Zombie: f[state] == "Z" || f[state] == "X"}
	nums := []*int{&p.PPID, &p.PGID, &p.SID}
	for i, idx := range []int{ppid, pgrp, session} {
		if *nums[i], err = strconv.Atoi(f[idx]); err != nil {
			return procInfo{}, apperr.Wrap(err, "hostrun.errors.proc_stat")
		}
	}
	if p.Start, err = strconv.ParseInt(f[start], 10, 64); err != nil {
		return procInfo{}, apperr.Wrap(err, "hostrun.errors.proc_stat")
	}
	return p, nil
}

func parsePS(out []byte) map[int]procDetail {
	m := map[int]procDetail{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		pid, perr := strconv.Atoi(f[0])
		rss, rerr := strconv.ParseInt(f[1], 10, 64)
		if perr != nil || rerr != nil {
			continue
		}
		m[pid] = procDetail{RSSKB: rss, Command: strings.Join(f[2:], " ")}
	}
	return m
}

func parseLsof(out []byte) map[int][]string {
	m := map[int][]string{}
	pid := 0
	for line := range strings.SplitSeq(string(out), "\n") {
		if line == "" {
			continue
		}
		switch line[0] {
		case 'p':
			pid = 0
			if n, err := strconv.Atoi(line[1:]); err == nil {
				pid = n
			}
		case 'n':
			if pid > 0 {
				m[pid] = append(m[pid], line[1:])
			}
		}
	}
	return m
}

func envValue(env []string, key string) string {
	for _, kv := range env {
		if k, v, ok := strings.Cut(kv, "="); ok && k == key {
			return v
		}
	}
	return ""
}

func envHas(env []string, key, value string) bool {
	want := key + "=" + value
	for _, kv := range env {
		if kv == want {
			return true
		}
	}
	return false
}

func parsePSRSS(out []byte) map[int]int64 {
	m := map[int]int64{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		pid, perr := strconv.Atoi(f[0])
		kb, kerr := strconv.ParseInt(f[1], 10, 64)
		if perr == nil && kerr == nil {
			m[pid] = kb
		}
	}
	return m
}

func parseTopMem(out []byte) map[int]int64 {
	m := map[int]int64{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		pid, err := strconv.Atoi(f[0])
		if err != nil {
			continue
		}
		if kb, ok := parseSize(strings.TrimRight(f[1], "+-")); ok {
			m[pid] = kb
		}
	}
	return m
}

func parseSize(s string) (int64, bool) {
	if len(s) < 2 {
		return 0, false
	}
	n, err := strconv.ParseFloat(s[:len(s)-1], 64)
	if err != nil || n < 0 {
		return 0, false
	}
	switch s[len(s)-1] {
	case 'B':
		n /= 1024
	case 'K':
	case 'M':
		n *= 1024
	case 'G':
		n *= 1024 * 1024
	case 'T':
		n *= 1024 * 1024 * 1024
	default:
		return 0, false
	}
	return int64(n), true
}

func parseMeminfo(b []byte, key string) (int64, bool) {
	for line := range strings.SplitSeq(string(b), "\n") {
		k, rest, ok := strings.Cut(line, ":")
		if !ok || k != key {
			continue
		}
		f := strings.Fields(rest)
		if len(f) == 0 {
			return 0, false
		}
		kb, err := strconv.ParseInt(f[0], 10, 64)
		return kb, err == nil
	}
	return 0, false
}

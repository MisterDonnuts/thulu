package hostrun

import (
	"context"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

type scopeSupport struct {
	ok     bool
	reason error
}

const scopeTimeout = 10 * time.Second

var cgroupRoot = "/sys/fs/cgroup"

// probeScopes checks once, when the runner starts, that a scope with MemoryMax can be made, and that
// the user's systemd manager has the memory controller (without it MemoryMax is accepted and ignored).
var probeScopes = sync.OnceValue(func() scopeSupport {
	if _, err := exec.LookPath("systemd-run"); err != nil {
		return scopeSupport{reason: apperr.Precondition("hostrun.errors.scope_no_systemd")}
	}
	ctx, cancel := context.WithTimeout(context.Background(), scopeTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "systemd-run", "--user", "--scope", "--quiet", "-p", "MemoryMax=64M", "true").CombinedOutput()
	if err != nil {
		return scopeSupport{reason: apperr.Precondition("hostrun.errors.scope_failed", "err", strings.TrimSpace(string(out)))}
	}
	uid := strconv.Itoa(os.Getuid())
	file := filepath.Join(cgroupRoot, "user.slice", "user-"+uid+".slice", "user@"+uid+".service", "cgroup.controllers")
	b, err := os.ReadFile(file) //nolint:gosec // G304: a fixed path under /sys/fs/cgroup
	if err != nil || !hasWord(string(b), "memory") {
		return scopeSupport{reason: apperr.Precondition("hostrun.errors.scope_no_memory", "path", file)}
	}
	return scopeSupport{ok: true}
})

func hasWord(s, w string) bool {
	for _, f := range strings.Fields(s) {
		if f == w {
			return true
		}
	}
	return false
}

type runScope struct {
	unit   string
	leader int

	mu     sync.Mutex
	cgroup string
}

func newRunScope(job string) *runScope {
	return &runScope{unit: "thulu-run-" + unsafeName.ReplaceAllString(job, "_") + ".scope"}
}

// systemd-run --scope execs the script, so the started pid and its group stay the script's. No
// --collect: from systemd 253 OOMPolicy=stop removes the scope's cgroup before the next check, and
// the failed unit (Result=oom-kill) is what still says why.
func (s *runScope) command(bash, entry string, limitMB int64) (string, []string) {
	mb := strconv.FormatInt(limitMB, 10)
	return "systemd-run", []string{"--user", "--scope", "--quiet",
		"--unit=" + strings.TrimSuffix(s.unit, ".scope"), "-p", "MemoryMax=" + mb + "M", "-p", "MemorySwapMax=0",
		"--", bash, entry}
}

func (s *runScope) started(pid int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.leader = pid
}

func (s *runScope) dir() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cgroup != "" || s.leader <= 0 {
		return s.cgroup
	}
	b, err := fs.ReadFile(procFS, strconv.Itoa(s.leader)+"/cgroup")
	if err != nil {
		return ""
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		if p, ok := strings.CutPrefix(line, "0::"); ok && strings.HasSuffix(p, "/"+s.unit) {
			s.cgroup = filepath.Join(cgroupRoot, filepath.Clean("/"+p))
		}
	}
	return s.cgroup
}

func (s *runScope) oomKills() int64 {
	dir := s.dir()
	if dir == "" {
		return 0
	}
	b, err := os.ReadFile(filepath.Join(dir, "memory.events")) //nolint:gosec // G304: the scope's own cgroup
	if err != nil {
		return 0
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		if v, ok := strings.CutPrefix(line, "oom_kill "); ok {
			if n, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
				return n
			}
		}
	}
	return 0
}

func (s *runScope) currentKB() int64 {
	dir := s.dir()
	if dir == "" {
		return 0
	}
	var total int64
	for _, f := range []string{"memory.current", "memory.swap.current"} {
		b, err := os.ReadFile(filepath.Join(dir, f)) //nolint:gosec // G304: the scope's own cgroup
		if err != nil {
			continue
		}
		if n, err := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64); err == nil {
			total += n / 1024
		}
	}
	return total
}

func (s *runScope) killedForMemory(ctx context.Context) bool {
	if s.oomKills() > 0 {
		return true
	}
	ctx, cancel := context.WithTimeout(ctx, scopeTimeout)
	defer cancel()
	out, err := s.systemctl(ctx, "show", "-p", "Result", "--value").Output() //i18n:ignore a systemd property name
	return err == nil && strings.TrimSpace(string(out)) == "oom-kill"
}

// dropFailed unloads the scope if it ended failed (systemd stopped it for memory): without
// --collect a failed unit stays listed until someone resets it.
func (s *runScope) dropFailed(ctx context.Context) {
	state, err := s.systemctl(ctx, "show", "-p", "ActiveState", "--value").Output()
	if err != nil || strings.TrimSpace(string(state)) != "failed" {
		return
	}
	if out, err := s.systemctl(ctx, "reset-failed").CombinedOutput(); err != nil {
		logx.Warn(apperr.Wrap(err, "hostrun.errors.scope_reset", "unit", s.unit, "out", strings.TrimSpace(string(out))),
			"hostrun.log.scope_reset_failed", "unit", s.unit)
	}
}

func (s *runScope) systemctl(ctx context.Context, args ...string) *exec.Cmd {
	// G204: a fixed program, fixed verbs and the unit name the runner made.
	return exec.CommandContext(ctx, "systemctl", append(append([]string{"--user"}, args...), s.unit)...) //nolint:gosec // see above
}

// systemctl kill fails when the scope is already gone, the normal case at a run's end.
func (s *runScope) kill(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, scopeTimeout)
	defer cancel()
	out, err := s.systemctl(ctx, "kill", "--signal=SIGKILL").CombinedOutput()
	defer s.dropFailed(ctx)
	if err == nil {
		return
	}
	if dir := s.dir(); dir != "" {
		if _, serr := os.Stat(dir); serr == nil {
			logx.Warn(apperr.Wrap(err, "hostrun.errors.scope_kill", "unit", s.unit, "out", strings.TrimSpace(string(out))),
				"hostrun.log.scope_kill_failed", "unit", s.unit)
		}
	}
}

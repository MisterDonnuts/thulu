package hostrun

import (
	"cmp"
	"context"
	"io"
	"log"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

const (
	DefaultRunMemoryLimitMB = 4096
	DefaultMinFreeMemoryMB  = 2048
	DefaultMachineFloorMB   = 768
)

var memEvery = 2 * time.Second

const memoryExitCode = 137

func orDefault(v, def int) int64 {
	if v == 0 {
		return int64(def)
	}
	return int64(v)
}

func (c *Config) minFreeMB() int64 { return orDefault(c.MinFreeMemoryMB, DefaultMinFreeMemoryMB) }

func (c *Config) machineFloorMB() int64 {
	return orDefault(c.MachineMemoryFloorMB, DefaultMachineFloorMB)
}

func (c *Config) runMemoryLimitMB(spec *runner.JobSpec) int64 {
	var project int64
	for i := range spec.Projects {
		p := &spec.Projects[i]
		v := int64(c.ProjectMemoryLimitMB[p.ID])
		if v < 0 {
			return -1
		}
		project = max(project, v)
	}
	if project > 0 {
		return project
	}
	machine := orDefault(c.RunMemoryLimitMB, DefaultRunMemoryLimitMB)
	if machine > 0 && spec.MemoryLimitMB > 0 {
		return min(machine, int64(spec.MemoryLimitMB))
	}
	return machine
}

func withHeapCap(opts string, limitMB int64) string {
	if limitMB <= 0 || strings.Contains(opts, "--max-old-space-size") || strings.Contains(opts, "--max_old_space_size") {
		return opts
	}
	heap := max(512, limitMB*3/4)
	return strings.TrimSpace(opts + " --max-old-space-size=" + strconv.FormatInt(heap, 10))
}

type MemoryLimits struct {
	RunMB, MinFreeMB, FloorMB int64
	Projects                  map[string]int
}

func (c *Config) MemoryLimits() MemoryLimits {
	return MemoryLimits{RunMB: orDefault(c.RunMemoryLimitMB, DefaultRunMemoryLimitMB), MinFreeMB: c.minFreeMB(),
		FloorMB: c.machineFloorMB(), Projects: c.ProjectMemoryLimitMB}
}

func SizeText(mb int64) string { return sizeText(mb) }

func sizeText(mb int64) string {
	if mb < 1024 {
		return strconv.FormatInt(mb, 10) + " MB" //i18n:ignore a unit, the same in every language
	}
	gb := math.Round(float64(mb)/1024*10) / 10
	return strconv.FormatFloat(gb, 'f', -1, 64) + " GB" //i18n:ignore a unit, the same in every language
}

type memoryProbe interface {
	AvailableMB() (int64, error)
}

func (r *Runner) memory() memoryProbe {
	if r.mem == nil {
		return hostMemory{}
	}
	return r.mem
}

type memSampler interface {
	sample(ctx context.Context, procs []procInfo) map[procKey]int64
}

func (r *Runner) sampler() memSampler {
	if r.newSampler == nil {
		return newHostSampler()
	}
	return r.newSampler()
}

type memStop struct {
	reason string
	err    error
}

type memWatch struct {
	job     string
	limitMB int64
	every   time.Duration
	sampler memSampler
	tracker *runTracker
	scope   *runScope
	out     io.Writer

	usedKB  atomic.Int64
	ended   atomic.Bool
	stopReq chan memStop

	mu      sync.Mutex
	stopped *memStop

	quit     chan struct{}
	quitOnce sync.Once
	done     chan struct{}
}

func newMemWatch(job string, limitMB int64, t *runTracker, s memSampler, scope *runScope) *memWatch {
	return &memWatch{job: job, limitMB: limitMB, every: memEvery, sampler: s, tracker: t, scope: scope,
		stopReq: make(chan memStop, 1), quit: make(chan struct{}), done: make(chan struct{})}
}

func (w *memWatch) start(ctx context.Context) {
	go func() {
		defer close(w.done)
		tick := time.NewTicker(w.every)
		defer tick.Stop()
		for {
			select {
			case <-w.quit:
				return
			case s := <-w.stopReq:
				w.kill(ctx, s)
				return
			case <-tick.C:
			}
			if s, over := w.check(ctx); over {
				w.kill(ctx, s)
				return
			}
		}
	}()
}

func (w *memWatch) stop() {
	w.quitOnce.Do(func() { close(w.quit) })
	<-w.done
}

func (w *memWatch) request(s memStop) bool {
	if !w.ended.CompareAndSwap(false, true) {
		return false
	}
	w.stopReq <- s
	return true
}

func (w *memWatch) ending() bool { return w.ended.Load() }

func (w *memWatch) usedMB() int64 { return w.usedKB.Load() / 1024 }

func (w *memWatch) result() *memStop {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.stopped
}

func (w *memWatch) check(ctx context.Context) (memStop, bool) {
	if w.scope != nil {
		w.usedKB.Store(w.scope.currentKB())
		if w.scope.oomKills() > 0 {
			return memStop{reason: runner.StopMemoryLimit,
				err: apperr.Precondition("hostrun.errors.memory_limit_kernel", "limit", sizeText(w.limitMB))}, true
		}
		return memStop{}, false
	}
	members := w.tracker.Members()
	held := w.sampler.sample(ctx, members)
	var sum, top int64
	var largest procInfo
	for _, m := range members {
		kb := held[m.key()]
		sum += kb
		if kb > top {
			top, largest = kb, m
		}
	}
	w.usedKB.Store(sum)
	if w.limitMB <= 0 || sum <= w.limitMB*1024 {
		return memStop{}, false
	}
	details, _ := w.tracker.procs.details(ctx)
	return memStop{reason: runner.StopMemoryLimit, err: apperr.Precondition("hostrun.errors.memory_limit",
		"limit", sizeText(w.limitMB), "command", commandOf(details, largest), "used", sizeText(top/1024),
		"total", sizeText(sum/1024), "programs", byProgram(members, held))}, true
}

const programsShown = 4

func byProgram(members []procInfo, held map[procKey]int64) string {
	type program struct {
		name  string
		count int
		kb    int64
	}
	at := map[string]int{}
	var all []program
	for _, m := range members {
		name := filepath.Base(m.Comm)
		i, ok := at[name]
		if !ok {
			i = len(all)
			at[name] = i
			all = append(all, program{name: name})
		}
		all[i].count++
		all[i].kb += held[m.key()]
	}
	slices.SortStableFunc(all, func(a, b program) int { return cmp.Compare(b.kb, a.kb) })
	out := make([]string, 0, programsShown)
	for _, p := range all[:min(len(all), programsShown)] {
		out = append(out, logx.Safe(p.name)+" ×"+strconv.Itoa(p.count)+" "+sizeText(p.kb/1024))
	}
	return strings.Join(out, ", ")
}

func (w *memWatch) noteKernelKill(ctx context.Context) {
	if w.scope == nil || w.result() != nil || !w.scope.killedForMemory(ctx) {
		return
	}
	s := memStop{reason: runner.StopMemoryLimit,
		err: apperr.Precondition("hostrun.errors.memory_limit_kernel", "limit", sizeText(w.limitMB))}
	w.ended.Store(true)
	w.mu.Lock()
	w.stopped = &s
	w.mu.Unlock()
	log.Printf("[runner] %s", i18n.Log("hostrun.log.memory_stop", "job", w.job, "reason", apperr.Text(s.err)))
}

func (w *memWatch) kill(ctx context.Context, s memStop) {
	w.ended.Store(true)
	w.mu.Lock()
	w.stopped = &s
	w.mu.Unlock()
	log.Printf("[runner] %s", i18n.Log("hostrun.log.memory_stop", "job", w.job, "reason", apperr.Text(s.err)))
	killRun(ctx, w.tracker, w.out)
	if w.scope != nil {
		w.scope.kill(ctx)
	}
}

func (j *job) watchMemory(ctx context.Context, scope *runScope, out io.Writer) *memWatch {
	w := newMemWatch(j.spec.ID, j.memLimit, j.tracker, j.r.sampler(), scope)
	w.out = out
	j.memRef.Store(w)
	w.start(context.WithoutCancel(ctx))
	return w
}

func (r *Runner) memoryFloor(ctx context.Context, every time.Duration) {
	if r.cfg.machineFloorMB() <= 0 {
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		r.checkFloor()
	}
}

func (r *Runner) checkFloor() {
	floor := r.cfg.machineFloorMB()
	if floor <= 0 {
		return
	}
	var largest *memWatch
	for _, j := range r.runningJobs() {
		w := j.memRef.Load()
		if w == nil {
			continue
		}
		if w.ending() {
			return
		}
		if largest == nil || w.usedMB() > largest.usedMB() {
			largest = w
		}
	}
	if largest == nil {
		return
	}
	avail, err := r.memory().AvailableMB()
	if err != nil || avail >= floor {
		return
	}
	log.Printf("[runner] %s", i18n.Log("hostrun.log.machine_low_memory", "available", avail, "floor", floor,
		"job", largest.job, "used", sizeText(largest.usedMB())))
	largest.request(memStop{reason: runner.StopMachineLowMemory, err: apperr.Precondition(
		"hostrun.errors.machine_low_memory", "available", sizeText(avail), "floor", sizeText(floor),
		"used", sizeText(largest.usedMB()))})
}

type admission struct {
	mu              sync.Mutex
	known           bool
	paused          bool
	disk            bool
	availableMB     int64
	minFreeMB       int64
	since           time.Time
	probeFailed     bool
	diskProbeFailed bool
}

func (r *Runner) admit() bool {
	if short, free, minDisk := r.diskShort(); short {
		r.noteAdmission(true, true, free, minDisk)
		return false
	}
	minFree := r.cfg.minFreeMB()
	if minFree <= 0 {
		r.adm.mu.Lock()
		diskPaused := r.adm.paused && r.adm.disk
		r.adm.mu.Unlock()
		if diskPaused {
			r.noteAdmission(false, true, 0, 0)
		}
		return true
	}
	avail, err := r.memory().AvailableMB()
	if err != nil {
		r.adm.mu.Lock()
		first := !r.adm.probeFailed
		r.adm.probeFailed = true
		r.adm.mu.Unlock()
		if first {
			logx.Warn(err, "hostrun.log.memory_probe_failed")
		}
		return true
	}
	paused := avail < minFree
	r.noteAdmission(paused, false, avail, minFree)
	return !paused
}

func (r *Runner) noteAdmission(paused, disk bool, avail, minFree int64) {
	r.adm.mu.Lock()
	wasDisk := r.adm.disk
	changed := !r.adm.known || r.adm.paused != paused || (paused && r.adm.disk != disk)
	tell := changed && (paused || r.adm.known)
	r.adm.availableMB, r.adm.minFreeMB = avail, minFree
	if changed {
		r.adm.since = time.Now().UTC()
	}
	r.adm.known, r.adm.paused, r.adm.disk = true, paused, paused && disk
	r.adm.mu.Unlock()
	if !tell {
		return
	}
	switch {
	case paused && disk:
		log.Printf("[runner] %s", i18n.Log("hostrun.log.admission_paused_disk", "free", sizeText(avail), "min", sizeText(minFree)))
	case paused:
		log.Printf("[runner] %s", i18n.Log("hostrun.log.admission_paused", "available", sizeText(avail), "min", sizeText(minFree)))
	case wasDisk:
		log.Printf("[runner] %s", i18n.Log("hostrun.log.admission_resumed_disk"))
	default:
		log.Printf("[runner] %s", i18n.Log("hostrun.log.admission_resumed", "available", sizeText(avail), "min", sizeText(minFree)))
	}
	r.kickInventory()
}

func (r *Runner) kickInventory() {
	select {
	case r.pushInv <- struct{}{}:
	default:
	}
}

func (r *Runner) admissionState() *runner.AdmissionState {
	r.adm.mu.Lock()
	defer r.adm.mu.Unlock()
	if !r.adm.known {
		return nil
	}
	st := &runner.AdmissionState{State: runner.AdmissionAccepting, AvailableMB: r.adm.availableMB,
		MinFreeMB: r.adm.minFreeMB, Since: r.adm.since}
	switch {
	case r.adm.paused && r.adm.disk:
		st.State = runner.AdmissionPausedLowDisk
	case r.adm.paused:
		st.State = runner.AdmissionPausedLowMemory
	}
	return st
}

func (r *Runner) logMemory() {
	limit := orDefault(r.cfg.RunMemoryLimitMB, DefaultRunMemoryLimitMB)
	checks := []struct {
		setting string
		value   int64
	}{
		{"run_memory_limit_mb", limit},
		{"min_free_memory_mb", r.cfg.minFreeMB()},
		{"machine_memory_floor_mb", r.cfg.machineFloorMB()},
		{"min_free_disk_mb", r.cfg.minFreeDiskMB()},
		{"machine_disk_floor_mb", r.cfg.machineDiskFloorMB()},
	}
	for _, c := range checks {
		if c.value < 0 {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.memory_check_off", "setting", c.setting))
		}
	}
	if limit > 0 {
		if r.scope.ok {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.memory_cap_cgroup", "limit", sizeText(limit)))
		} else {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.memory_cap_watcher", "limit", sizeText(limit),
				"reason", apperr.Text(r.scope.reason)))
		}
	}
}

func stillRunning(procs procOS, left []procInfo) []procInfo {
	var out []procInfo
	for _, p := range left {
		if cur, ok := procs.lookup(p.PID); ok && cur.Start == p.Start && !cur.Zombie {
			out = append(out, p)
		}
	}
	return out
}

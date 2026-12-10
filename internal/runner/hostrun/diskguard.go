package hostrun

import (
	"context"
	"log"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// Disk on a runner's machine. On 2026-12-03 one run filled a 460 GB disk: each
// `ng test --include=<spec>` of an Angular app keeps its own webpack cache, up to 2.3 GB, and the
// run made 26 of them, 28 GB in an hour, while the build cache was trimmed only when a run ended.
// With the disk full macOS could not grow its swap, the run's two test builds held 8.7 GB, and the
// machine panicked. Now, while runs run, the runner trims their build caches, claims no new run
// under min_free_disk_mb, and stops its runs under machine_disk_floor_mb: with the disk full no run
// can write its commit or its log anyway.

// The defaults of the disk settings in runner.json, in MB.
const (
	DefaultMinFreeDiskMB      = 10240
	DefaultMachineDiskFloorMB = 4096
)

// How often the runner reads the free disk and trims the build caches of its runs.
var diskEvery = 30 * time.Second

// A cache written more recently than this is in use: a build may be writing it, and removing it
// under the build breaks that build. Only a disk under min_free_disk_mb removes it anyway.
var cacheQuietFor = 2 * time.Minute

func (c *Config) minFreeDiskMB() int64 { return orDefault(c.MinFreeDiskMB, DefaultMinFreeDiskMB) }

func (c *Config) machineDiskFloorMB() int64 {
	return orDefault(c.MachineDiskFloorMB, DefaultMachineDiskFloorMB)
}

// diskProbe reads the free space of the disk that holds the runner's work folder, in MB
// (diskfree_*.go); a test swaps it.
type diskProbe interface {
	FreeMB(path string) (int64, error)
}

func (r *Runner) disk() diskProbe {
	if r.diskp == nil {
		return hostDisk{}
	}
	return r.diskp
}

// diskGuard trims the build caches of the running runs and holds the disk floor, until ctx ends.
func (r *Runner) diskGuard(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		r.checkDisk()
	}
}

// checkDisk trims the caches of the started runs, then stops them all when the disk is still under
// its floor.
func (r *Runner) checkDisk() {
	cfg := r.cfg.current()
	short := false
	minFree := cfg.minFreeDiskMB()
	free, err := r.disk().FreeMB(cfg.WorkDir)
	if err == nil && minFree > 0 && free < minFree {
		short = true
	}
	var started []*job
	for _, j := range r.runningJobs() {
		// memRef is set once the run's command started, after prepare filled j.wts.
		if j.memRef.Load() != nil {
			started = append(started, j)
		}
	}
	for _, j := range started {
		j.trimBuildCaches(true, short)
	}
	floor := cfg.machineDiskFloorMB()
	if err != nil || floor <= 0 || !short {
		return
	}
	if free, err = r.disk().FreeMB(cfg.WorkDir); err != nil || free >= floor {
		return
	}
	for _, j := range started {
		w := j.memRef.Load()
		if w == nil {
			continue
		}
		if w.request(memStop{reason: runner.StopMachineLowDisk, err: apperr.Precondition(
			"hostrun.errors.machine_low_disk", "free", sizeText(free), "floor", sizeText(floor))}) {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.machine_low_disk", "free", sizeText(free),
				"floor", sizeText(floor), "job", j.spec.ID))
		}
	}
}

// diskShort tells whether the disk has less free than min_free_disk_mb, with what it read; false
// when the check is off or the disk cannot be read.
func (r *Runner) diskShort() (short bool, freeMB, minMB int64) {
	cfg := r.cfg.current()
	minMB = cfg.minFreeDiskMB()
	if minMB <= 0 {
		return false, 0, minMB
	}
	free, err := r.disk().FreeMB(cfg.WorkDir)
	if err != nil {
		r.adm.mu.Lock()
		first := !r.adm.diskProbeFailed
		r.adm.diskProbeFailed = true
		r.adm.mu.Unlock()
		if first {
			logx.Warn(err, "hostrun.log.disk_probe_failed")
		}
		return false, 0, minMB
	}
	return free < minMB, free, minMB
}

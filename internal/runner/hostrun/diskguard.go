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

const (
	DefaultMinFreeDiskMB      = 10240
	DefaultMachineDiskFloorMB = 4096
)

var diskEvery = 30 * time.Second

// A cache written more recently than this is in use: a build may be writing it, and removing it
// under the build breaks that build. Only a disk under min_free_disk_mb removes it anyway.
var cacheQuietFor = 2 * time.Minute

func (c *Config) minFreeDiskMB() int64 { return orDefault(c.MinFreeDiskMB, DefaultMinFreeDiskMB) }

func (c *Config) machineDiskFloorMB() int64 {
	return orDefault(c.MachineDiskFloorMB, DefaultMachineDiskFloorMB)
}

type diskProbe interface {
	FreeMB(path string) (int64, error)
}

func (r *Runner) disk() diskProbe {
	if r.diskp == nil {
		return hostDisk{}
	}
	return r.diskp
}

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

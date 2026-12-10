package hostrun

import (
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

type fakeDisk struct{ mb atomic.Int64 }

func (f *fakeDisk) FreeMB(string) (int64, error) { return f.mb.Load(), nil }

func newFakeDisk(mb int64) *fakeDisk {
	f := &fakeDisk{}
	f.mb.Store(mb)
	return f
}

// writeCache leaves a build cache of sizeMB in the worktree, last written age ago.
func writeCache(t *testing.T, wt string, sizeMB int, age time.Duration) string {
	t.Helper()
	path := filepath.Join(wt, ".angular", "cache", "20.3", "angular-webpack", "key", "0.pack")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, make([]byte, sizeMB<<20), 0o600); err != nil {
		t.Fatal(err)
	}
	when := time.Now().Add(-age)
	if err := os.Chtimes(path, when, when); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(wt, ".angular", "cache")
}

// startedRun is a job whose command started: its watcher is set and its worktree known.
func startedRun(r *Runner, id, wt string) (*job, *memWatch) {
	j := &job{r: r, spec: &runner.JobSpec{ID: id}, wts: map[string]string{"p1": wt}}
	w := newMemWatch(id, 0, nil, nil, nil)
	j.memRef.Store(w)
	r.addJob(j)
	return j, w
}

// While a run runs, a cache over the limit goes once nothing wrote it for a while; one a build is
// writing stays, unless the disk is short.
func TestBuildCacheTrimmedDuringTheRun(t *testing.T) {
	logs := captureLog(t)
	r := &Runner{cfg: &Config{BuildCacheMaxMB: 1}, diskp: newFakeDisk(100 << 10)}

	quiet := t.TempDir()
	quietCache := writeCache(t, quiet, 2, 10*time.Minute)
	busy := t.TempDir()
	busyCache := writeCache(t, busy, 2, 0)
	small := t.TempDir()
	smallCache := writeCache(t, small, 0, 10*time.Minute)
	startedRun(r, "quiet", quiet)
	startedRun(r, "busy", busy)
	startedRun(r, "small", small)

	r.checkDisk()
	mustBeGone(t, quietCache)
	mustExist(t, busyCache)
	mustExist(t, smallCache)
	if !strings.Contains(logs.String(), "while the run ran") {
		t.Errorf("log = %q, want the trim during the run", logs.String())
	}

	// Under min_free_disk_mb the cache a build writes goes too.
	r.diskp = newFakeDisk(DefaultMinFreeDiskMB - 1)
	r.checkDisk()
	mustBeGone(t, busyCache)
	mustExist(t, smallCache)
}

// A run whose command has not started yet is left alone: its worktrees may still be on their way.
func TestDiskGuardSkipsRunsNotStarted(t *testing.T) {
	r := &Runner{cfg: &Config{BuildCacheMaxMB: 1}, diskp: newFakeDisk(1)}
	wt := t.TempDir()
	cache := writeCache(t, wt, 2, 10*time.Minute)
	r.addJob(&job{r: r, spec: &runner.JobSpec{ID: "preparing"}, wts: map[string]string{"p1": wt}})
	r.checkDisk()
	mustExist(t, cache)
}

// Under machine_disk_floor_mb, after the trim, every started run stops with the disk as its reason.
func TestDiskFloorStopsEveryRun(t *testing.T) {
	logs := captureLog(t)
	r := &Runner{cfg: &Config{}, diskp: newFakeDisk(1000)}
	_, a := startedRun(r, "a", t.TempDir())
	_, b := startedRun(r, "b", t.TempDir())
	r.checkDisk()
	for _, w := range []*memWatch{a, b} {
		select {
		case s := <-w.stopReq:
			if s.reason != runner.StopMachineLowDisk {
				t.Errorf("reason = %q, want %q", s.reason, runner.StopMachineLowDisk)
			}
			if msg := apperr.Text(s.err); !strings.Contains(msg, "1000 MB") || !strings.Contains(msg, "4 GB") {
				t.Errorf("message = %q, want the free disk and the floor", msg)
			}
		default:
			t.Fatalf("run %s was not stopped", w.job)
		}
	}
	if !strings.Contains(logs.String(), "stopping run a") || !strings.Contains(logs.String(), "stopping run b") {
		t.Errorf("log = %q, want a line per stopped run", logs.String())
	}

	// Between the minimum and the floor the runs go on; a negative floor turns the stop off.
	for _, r := range []*Runner{
		{cfg: &Config{}, diskp: newFakeDisk(DefaultMachineDiskFloorMB + 1)},
		{cfg: &Config{MachineDiskFloorMB: -1}, diskp: newFakeDisk(1)},
	} {
		_, w := startedRun(r, "c", t.TempDir())
		r.checkDisk()
		if w.ending() {
			t.Errorf("a run was stopped with floor %d and %d MB free", r.cfg.MachineDiskFloorMB, r.diskp.(*fakeDisk).mb.Load())
		}
	}
}

// Under min_free_disk_mb the runner claims nothing, says why once, and says so again when the disk
// comes back.
func TestAdmissionPausesForTheDisk(t *testing.T) {
	logs := captureLog(t)
	disk := newFakeDisk(2000)
	r := &Runner{cfg: &Config{}, diskp: disk, mem: newFakeMemory(8192), pushInv: make(chan struct{}, 1)}
	if r.admit() || r.admit() {
		t.Fatal("admit = true with the disk under min_free_disk_mb")
	}
	if n := strings.Count(logs.String(), "of disk free"); n != 1 {
		t.Errorf("the pause was logged %d times, want once: %q", n, logs.String())
	}
	if st := r.admissionState(); st == nil || st.State != runner.AdmissionPausedLowDisk || st.AvailableMB != 2000 {
		t.Errorf("admission = %+v, want paused_low_disk with 2000 MB", st)
	}
	disk.mb.Store(50 << 10)
	if !r.admit() {
		t.Fatal("admit = false with the disk back")
	}
	if !strings.Contains(logs.String(), "the disk has room") {
		t.Errorf("log = %q, want the resume", logs.String())
	}
	if st := r.admissionState(); st == nil || st.State != runner.AdmissionAccepting {
		t.Errorf("admission = %+v, want accepting", st)
	}
}

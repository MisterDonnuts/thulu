package task

import (
	"context"
	"sync"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

var ErrRunInFlight error = apperr.Conflict("task.errors.run_in_flight")

var errLaunchStale error = apperr.New("task.errors.launch_stale")

// launchFence orders stage launches against movers outside the dispatcher. A launch claims the task
// right before its container starts, only while the task sits where the launch was decided, until
// the run is recorded running; a fenced move refuses a claimed or running task. Both checks run
// under one lock.
type launchFence struct {
	mu         sync.Mutex
	claims     map[string]int
	claimStage map[string]Stage
}

// Call release once the run is recorded running or the launch gives up. A run of another stage
// still working on the task, or still starting, refuses the claim with errRunBusy: two agents must
// never share the task's branch.
func (d *Dispatcher) claimLaunch(ctx context.Context, t *Task) (release func(), err error) {
	f := &d.fence
	f.mu.Lock()
	defer f.mu.Unlock()
	cur, err := d.store.GetRow(ctx, t.ID)
	if err != nil {
		return nil, err
	}
	if cur.Stage != t.Stage {
		return nil, errLaunchStale
	}
	if f.claims[t.ID] > 0 && f.claimStage[t.ID] != t.Stage {
		return nil, &errRunBusy{Stage: f.claimStage[t.ID]}
	}
	if err := d.busyRun(cur, t.Stage); err != nil {
		return nil, err
	}
	if f.claims == nil {
		f.claims = map[string]int{}
		f.claimStage = map[string]Stage{}
	}
	f.claims[t.ID]++
	f.claimStage[t.ID] = t.Stage
	var once sync.Once
	return func() {
		once.Do(func() {
			f.mu.Lock()
			defer f.mu.Unlock()
			f.claims[t.ID]--
			if f.claims[t.ID] <= 0 {
				delete(f.claims, t.ID)
				delete(f.claimStage, t.ID)
			}
		})
	}, nil
}

func (d *Dispatcher) RunInFlight(taskID string) bool {
	d.fence.mu.Lock()
	defer d.fence.mu.Unlock()
	return d.fence.claims[taskID] > 0
}

func (d *Dispatcher) UpdateIfStageFenced(ctx context.Context, id string, stage Stage, p Patch) (*Task, error) {
	f := &d.fence
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.claims[id] > 0 {
		return nil, ErrRunInFlight
	}
	// Read under the lock: the only write of running is recordRunStarted, made while its claim
	// holds, so the status cannot turn running between this read and the update.
	cur, err := d.store.GetRow(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur.Status == StatusRunning {
		return nil, ErrRunInFlight
	}
	return d.store.UpdateIfStage(ctx, id, stage, p)
}

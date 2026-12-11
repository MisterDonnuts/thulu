package task

import (
	"context"
	"slices"
	"strings"
	"sync"

	"github.com/MisterDonnuts/thulu/internal/runner"
)

func (d *Dispatcher) RunnerTestLock(ctx context.Context, t *Task, stage Stage) *runner.TestLock {
	if t == nil || d.projects == nil || len(t.ProjectIDs) == 0 {
		return nil
	}
	info, _ := d.stagesFor(t).Get(stage)
	if info.ReleaseResources {
		return nil
	}
	var onRunner []string
	for _, pid := range t.ProjectIDs {
		if d.projectRunsOnRunner(ctx, pid) {
			onRunner = append(onRunner, pid)
		}
	}
	if len(onRunner) == 0 {
		return nil
	}
	if info.LockTests {
		return &runner.TestLock{Lock: onRunner}
	}
	byProject, err := d.lockedByOtherStages(ctx, t.ID, stage)
	if err != nil {
		return nil
	}
	check := map[string][]string{}
	for _, pid := range onRunner {
		for i := range byProject[pid] {
			check[pid] = append(check[pid], byProject[pid][i].Path)
		}
	}
	if len(check) == 0 {
		return nil
	}
	return &runner.TestLock{Check: check}
}

func (d *Dispatcher) lockRunnerTests(ctx context.Context, t *Task, run *lockRun, pid string, files runner.TestFiles) int {
	var tests []string
	blobs := map[string]string{}
	for _, p := range files.Changed {
		if !IsTestPath(p) {
			continue
		}
		tests = append(tests, p)
		if b, ok := files.Blobs[p]; ok {
			blobs[p] = b
		}
	}
	listed := map[string]string{}
	for p, b := range files.Listed {
		if underListed(p, run.listed) {
			listed[p] = b
		}
	}
	ref := ""
	if files.Head != "" {
		ref = pid + "@" + files.Head
	}
	return d.storeLocks(ctx, t, run, pid, lockFiles{tests: tests, blobs: blobs, listed: listed, base: files.Base, ref: ref})
}

func underListed(p string, listed []string) bool {
	return slices.ContainsFunc(listed, func(l string) bool { return p == l || strings.HasPrefix(p, l+"/") })
}

func runnerTestChanges(pid string, list []LockedFile, files runner.TestFiles) ([]testChange, bool) {
	complete := true
	var changes []testChange
	for i := range list {
		f := &list[i]
		if !slices.Contains(files.Checked, f.Path) {
			complete = false
			continue
		}
		if now := files.Blobs[f.Path]; now != f.BlobSHA {
			changes = append(changes, testChange{Project: pid, Path: f.Path, Locked: f.BlobSHA, Now: now})
		}
	}
	return changes, complete
}

type runnerTestStash struct {
	mu    sync.Mutex
	byRun map[string][]runner.TestFiles
	order []string
}

const runnerTestStashMax = 256

func (s *runnerTestStash) put(instance string, files []runner.TestFiles) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byRun == nil {
		s.byRun = map[string][]runner.TestFiles{}
	}
	if _, ok := s.byRun[instance]; !ok {
		s.order = append(s.order, instance)
	}
	s.byRun[instance] = files
	for len(s.order) > runnerTestStashMax {
		delete(s.byRun, s.order[0])
		s.order = s.order[1:]
	}
}

func (s *runnerTestStash) take(instance string) map[string]runner.TestFiles {
	s.mu.Lock()
	defer s.mu.Unlock()
	files, ok := s.byRun[instance]
	if !ok {
		return nil
	}
	delete(s.byRun, instance)
	s.order = slices.DeleteFunc(s.order, func(id string) bool { return id == instance })
	out := make(map[string]runner.TestFiles, len(files))
	for _, f := range files {
		out[f.ProjectID] = f
	}
	return out
}

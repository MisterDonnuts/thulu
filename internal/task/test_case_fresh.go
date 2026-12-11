package task

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

var testCaseRunHeadsMigration = migrate.Migration{ID: 61, SQL: `ALTER TABLE test_case_runs
	ADD COLUMN IF NOT EXISTS heads JSONB NOT NULL DEFAULT '{}'::jsonb`}

func encodeHeads(h map[string]RepoHead) (string, error) {
	if len(h) == 0 {
		return "{}", nil
	}
	b, err := json.Marshal(h)
	if err != nil {
		return "", apperr.Wrap(err, "task.errors.encode_heads")
	}
	return string(b), nil
}

func (d *Dispatcher) CodeHeads(ctx context.Context, t *Task) map[string]RepoHead {
	if t == nil || len(t.ProjectIDs) == 0 {
		return nil
	}
	out := map[string]RepoHead{}
	var reported map[string]RepoHead
	reportedRead := false
	owner := t.SandboxRootID()
	for _, pid := range t.ProjectIDs {
		if h, ok := d.worktreeHead(ctx, pid, owner); ok {
			out[pid] = h
			continue
		}
		if !reportedRead {
			reported, reportedRead = d.store.LatestHeads(ctx, t.ID), true
		}
		if h, ok := reported[pid]; ok && h.Commit != "" {
			out[pid] = h
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (d *Dispatcher) worktreeHead(ctx context.Context, pid, owner string) (RepoHead, bool) {
	if d.projects == nil {
		return RepoHead{}, false
	}
	if p, err := d.projects.Get(ctx, pid); err != nil || p.CodeOnRunner() {
		return RepoHead{}, false
	}
	wg, err := d.projects.HostWorktreeGit(ctx, pid, owner)
	if err != nil {
		return RepoHead{}, false
	}
	commit, err := wg.Exec.Output(wg.Dir, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return RepoHead{}, false
	}
	tree, _ := wg.Exec.Output(wg.Dir, "rev-parse", "--verify", "HEAD^{tree}") //nolint:errcheck // a missing tree falls back to the commit
	return RepoHead{Commit: strings.TrimSpace(commit), Tree: strings.TrimSpace(tree)}, true
}

func MarkCurrentRuns(cases []TestCase, cur map[string]RepoHead) {
	for i := range cases {
		runs := cases[i].Runs
		for j := range runs {
			runs[j].Current = nil
			if same, known := SameCode(runs[j].Heads, cur); known {
				runs[j].Current = &same
			}
		}
	}
}

func (d *Dispatcher) MarkCurrent(ctx context.Context, t *Task) {
	if t == nil || len(t.TestCases) == 0 {
		return
	}
	MarkCurrentRuns(t.TestCases, d.CodeHeads(ctx, t))
}

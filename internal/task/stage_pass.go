package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// A stage's last pass is what its latest finished run saw: the commit and tree of each repository
// once the run's work was committed, and how it ended. The heads travel in the run's
// agent_run_finished payload, so a pass needs no table of its own. A stage reads its own last pass
// to review only what changed since, and the flow reads every control column's pass to tell
// whether it saw the code the task now has (recheckTarget).

// RepoHead is one repository's branch at the end of a run, by project id in a heads map.
type RepoHead struct {
	Commit string `json:"commit"`
	// Two commits with the same tree are the same code.
	Tree string `json:"tree,omitempty"`
}

// StagePass is a stage's latest finished run.
type StagePass struct {
	Stage    Stage     `json:"stage"`
	Agent    string    `json:"agent"`
	Instance string    `json:"instance"`
	At       time.Time `json:"at"`
	Exit     int       `json:"exit"`
	// Empty when the run could not read its branches (a runner from before heads, no project).
	Heads map[string]RepoHead `json:"heads,omitempty"`
	// The stage agent's own verdict for that run, when it wrote one.
	Verdict  string `json:"verdict,omitempty"`
	Headline string `json:"headline,omitempty"`
	Next     string `json:"next,omitempty"`
}

type finishedPayload struct {
	InstanceID string              `json:"instance_id"`
	Agent      string              `json:"agent"`
	Stage      string              `json:"stage"`
	Exit       int                 `json:"exit"`
	Heads      map[string]RepoHead `json:"heads"`
}

// LastStagePass is the stage's latest finished run; false when it never ran.
func (s *Store) LastStagePass(ctx context.Context, taskID string, stage Stage) (StagePass, bool) {
	var raw string
	var at time.Time
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT payload, created_at FROM workflow_events
		  WHERE task_id = ? AND kind = ? AND (payload::jsonb ->> 'stage') = ?
		  ORDER BY created_at DESC LIMIT 1`),
		taskID, EventAgentRunFinished, string(stage)).Scan(&raw, &at)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logx.Warn(err, "task.log.stage_pass_read", "task", taskID, "stage", stage)
		}
		return StagePass{}, false
	}
	var p finishedPayload
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		logx.Warn(err, "task.log.stage_pass_read", "task", taskID, "stage", stage)
		return StagePass{}, false
	}
	pass := StagePass{Stage: stage, Agent: p.Agent, Instance: p.InstanceID, At: at.UTC(), Exit: p.Exit, Heads: p.Heads}
	if v := s.instanceVerdict(ctx, taskID, p.InstanceID); v.Verdict != "" {
		pass.Verdict, pass.Headline, pass.Next = v.Verdict, string(v.Headline), string(v.Next)
	}
	return pass, true
}

// LatestHeads are the heads the task's latest finished run left: the code the task has now, as far
// as Thulu knows. nil when no run reported them.
func (s *Store) LatestHeads(ctx context.Context, taskID string) map[string]RepoHead {
	var raw string
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT payload FROM workflow_events
		  WHERE task_id = ? AND kind = ? AND (payload::jsonb -> 'heads') IS NOT NULL
		  ORDER BY created_at DESC LIMIT 1`),
		taskID, EventAgentRunFinished).Scan(&raw)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logx.Warn(err, "task.log.stage_pass_read", "task", taskID, "stage", "")
		}
		return nil
	}
	var p finishedPayload
	if json.Unmarshal([]byte(raw), &p) != nil || len(p.Heads) == 0 {
		return nil
	}
	return p.Heads
}

func (s *Store) instanceVerdict(ctx context.Context, taskID, instanceID string) stageVerdict {
	if instanceID == "" {
		return stageVerdict{}
	}
	var body string
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT body FROM task_reports WHERE task_id = ? AND kind = ? AND instance_id = ?
		  ORDER BY created_at DESC LIMIT 1`),
		taskID, ReportKindStageVerdict, instanceID).Scan(&body)
	if err != nil {
		return stageVerdict{}
	}
	return parseVerdict(body)
}

// SameCode reports whether a pass saw the code cur holds: every repository of cur has the same tree
// (or, without trees, the same commit) in seen. known is false when either side has no heads, so the
// caller cannot tell.
func SameCode(seen, cur map[string]RepoHead) (same, known bool) {
	if len(seen) == 0 || len(cur) == 0 {
		return false, false
	}
	for pid, now := range cur {
		was, ok := seen[pid]
		if !ok {
			return false, true
		}
		if now.Tree != "" && was.Tree != "" {
			if now.Tree != was.Tree {
				return false, true
			}
			continue
		}
		if now.Commit != was.Commit {
			return false, true
		}
	}
	return true, true
}

// runHeads is what the run left on each project: the runner's report for a machine's code, else the
// daemon's own worktree, read after commitAndPushWorktrees integrated the run. base names the commit
// a return lane started from, by project; the diff against it comes back in returnDiff.
func (d *Dispatcher) runHeads(ctx context.Context, t *Task, instanceID string, base map[string]string) (
	heads map[string]RepoHead, returnDiff map[string][]runner.DiffStat, diffErr string,
) {
	heads, returnDiff = map[string]RepoHead{}, map[string][]runner.DiffStat{}
	for _, h := range d.runnerHeads.take(instanceID) {
		heads[h.ProjectID] = RepoHead{Commit: h.Commit, Tree: h.Tree}
		if base[h.ProjectID] != "" {
			returnDiff[h.ProjectID] = h.ReturnDiff
			if h.ReturnDiffError != "" && diffErr == "" {
				diffErr = h.ReturnDiffError
			}
		}
	}
	if t == nil || d.projects == nil {
		return heads, returnDiff, diffErr
	}
	owner := t.SandboxRootID()
	for _, pid := range t.ProjectIDs {
		if _, ok := heads[pid]; ok {
			continue
		}
		h, diff, readErr, ok := d.hostHead(ctx, pid, owner, base[pid])
		if !ok {
			continue
		}
		heads[pid] = h
		switch {
		case readErr != "":
			if diffErr == "" {
				diffErr = readErr
			}
		case base[pid] != "":
			returnDiff[pid] = diff
		}
	}
	return heads, returnDiff, diffErr
}

// hostHead reads a daemon-hosted worktree's head and, with a base, the diff since it. ok is false
// when the project has no worktree here or no commit yet; diffErr says why the diff could not be read.
func (d *Dispatcher) hostHead(ctx context.Context, pid, owner, base string) (h RepoHead, diff []runner.DiffStat, diffErr string, ok bool) {
	wg, err := d.projects.HostWorktreeGit(ctx, pid, owner)
	if err != nil {
		return RepoHead{}, nil, "", false
	}
	commit, err := wg.Exec.Output(wg.Dir, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return RepoHead{}, nil, "", false
	}
	h.Commit = strings.TrimSpace(commit)
	// A missing tree falls back to comparing commits (SameCode).
	if tree, treeErr := wg.Exec.Output(wg.Dir, "rev-parse", "--verify", "HEAD^{tree}"); treeErr == nil {
		h.Tree = strings.TrimSpace(tree)
	}
	if base == "" {
		return h, nil, "", true
	}
	stat, err := wg.Exec.Output(wg.Dir, "diff", "--numstat", "--no-renames", "-z", base, h.Commit, "--")
	if err != nil {
		return h, nil, apperr.Text(err), true
	}
	return h, runner.ParseNumstat(stat), "", true
}

// productionLines counts the lines a diff adds or removes outside test files.
func productionLines(diff map[string][]runner.DiffStat) int {
	n := 0
	for _, files := range diff {
		for _, f := range files {
			if !IsTestPath(f.Path) {
				n += f.Added + f.Deleted
			}
		}
	}
	return n
}

// runStash keeps what a runner reported about a run until the run's post-run takes it.
type runStash[T any] struct {
	mu    sync.Mutex
	byRun map[string]T
	order []string
}

func (s *runStash[T]) put(instance string, v T) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byRun == nil {
		s.byRun = map[string]T{}
	}
	if _, ok := s.byRun[instance]; !ok {
		s.order = append(s.order, instance)
	}
	s.byRun[instance] = v
	for len(s.order) > runnerTestStashMax {
		delete(s.byRun, s.order[0])
		s.order = s.order[1:]
	}
}

// take returns the run's report and forgets it; the zero value when there is none.
func (s *runStash[T]) take(instance string) T {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.byRun[instance]
	delete(s.byRun, instance)
	s.order = slices.DeleteFunc(s.order, func(id string) bool { return id == instance })
	return v
}

// addHeads puts what the run left on its branches into its agent_run_finished payload: the heads
// its stage pass reads and, in a return lane, the production lines the fix changed since the lane
// started (or why they could not be read).
func addHeads(payload map[string]any, heads map[string]RepoHead, base map[string]string,
	diff map[string][]runner.DiffStat, diffErr string,
) {
	if len(heads) > 0 {
		payload["heads"] = heads
	}
	if len(base) == 0 {
		return
	}
	if diffErr == "" {
		for pid := range base {
			if _, ok := diff[pid]; !ok {
				diffErr = apperr.Text(apperr.New("task.errors.return_lane_no_diff"))
				break
			}
		}
	}
	if diffErr != "" {
		payload["return_diff_error"] = diffErr
		return
	}
	payload["return_lines"] = productionLines(diff)
}

// stagesBetween lists the board's columns strictly between a and b, in order.
func (d *Dispatcher) stagesBetween(t *Task, a, b Stage) []Stage {
	var out []Stage
	all := d.stagesFor(t).List()
	for i := range all {
		if id := all[i].ID; d.stageBefore(t, a, id) && d.stageBefore(t, id, b) {
			out = append(out, id)
		}
	}
	return out
}

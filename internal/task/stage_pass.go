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

type RepoHead struct {
	Commit string `json:"commit"`
	Tree   string `json:"tree,omitempty"`
}

type StagePass struct {
	Stage    Stage               `json:"stage"`
	Agent    string              `json:"agent"`
	Instance string              `json:"instance"`
	At       time.Time           `json:"at"`
	Exit     int                 `json:"exit"`
	Heads    map[string]RepoHead `json:"heads,omitempty"`
	Verdict  string              `json:"verdict,omitempty"`
	Headline string              `json:"headline,omitempty"`
	Next     string              `json:"next,omitempty"`
}

type finishedPayload struct {
	InstanceID string              `json:"instance_id"`
	Agent      string              `json:"agent"`
	Stage      string              `json:"stage"`
	Exit       int                 `json:"exit"`
	Heads      map[string]RepoHead `json:"heads"`
}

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

func (s *runStash[T]) take(instance string) T {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.byRun[instance]
	delete(s.byRun, instance)
	s.order = slices.DeleteFunc(s.order, func(id string) bool { return id == instance })
	return v
}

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

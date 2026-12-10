package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/migrate"
	"github.com/MisterDonnuts/thulu/internal/types"
)

// A return lane sends a task back for a quick fix and brings it straight back: a stage agent's
// verdict with `return: here`, or a person's send-back with "come back here", stores the column the
// task returns to. When the column the task was sent to ends its run with continue, the task jumps
// back there instead of walking every column in between, unless the fix grew: the agent said
// `scope: grew`, or the diff since the lane started passes the returning column's
// return_max_lines. The columns the jump passed over are not lost: before the task leaves the
// control columns (recheck), each must have seen the code it now has (recheckTarget).
//
// A lane belongs to the stay it was set for: entering any column other than the one the task was
// sent to drops it.

// Shares the task store's single sequence with Migrations. Expand only: a binary from before it
// never reads the table, and every task walks the board as before.
var returnLaneMigration = migrate.Migration{ID: 60, SQL: `CREATE TABLE IF NOT EXISTS task_return_lanes (
		task_id    TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
		sent_to    TEXT NOT NULL,
		return_to  TEXT NOT NULL,
		by_actor   TEXT NOT NULL DEFAULT '',
		reason     TEXT NOT NULL DEFAULT '',
		base       TEXT NOT NULL DEFAULT '{}',
		recheck    BOOLEAN NOT NULL DEFAULT FALSE,
		created_at TIMESTAMPTZ NOT NULL
	)`}

// ReturnLane is a task's pending return.
type ReturnLane struct {
	// The column the task was sent to, where the fix happens.
	SentTo Stage `json:"sent_to"`
	// The column it comes back to.
	ReturnTo Stage `json:"return_to"`
	// auth.Author.Label() of who asked: "agent:evidence", a person, "octopus" for a
	// recheck.
	By     string `json:"by"`
	Reason string `json:"reason,omitempty"`
	// By project id, the commit the fix starts from.
	Base map[string]string `json:"base,omitempty"`
	// Set by the flow before the task leaves the control columns: the column runs once more on what
	// changed since its last pass.
	Recheck bool      `json:"recheck,omitempty"`
	At      time.Time `json:"at"`
}

const maxLaneReason = 500

func (s *Store) SetReturnLane(ctx context.Context, taskID string, l ReturnLane) error {
	base, err := json.Marshal(l.Base)
	if err != nil {
		return apperr.Wrap(err, "task.errors.marshal_column", "column", "base")
	}
	if l.At.IsZero() {
		l.At = time.Now().UTC()
	}
	_, err = s.db.ExecContext(ctx, s.rb(
		`INSERT INTO task_return_lanes (task_id, sent_to, return_to, by_actor, reason, base, recheck, created_at)
		 VALUES (?,?,?,?,?,?,?,?)
		 ON CONFLICT (task_id) DO UPDATE SET sent_to = EXCLUDED.sent_to, return_to = EXCLUDED.return_to,
		   by_actor = EXCLUDED.by_actor, reason = EXCLUDED.reason, base = EXCLUDED.base,
		   recheck = EXCLUDED.recheck, created_at = EXCLUDED.created_at`),
		taskID, string(l.SentTo), string(l.ReturnTo), l.By, clipRunes(strings.TrimSpace(l.Reason), maxLaneReason),
		string(base), l.Recheck, l.At)
	return err
}

// GetReturnLane is the task's pending return; nil when there is none.
func (s *Store) GetReturnLane(ctx context.Context, taskID string) *ReturnLane {
	var l ReturnLane
	var sentTo, returnTo, base string
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT sent_to, return_to, by_actor, reason, base, recheck, created_at
		   FROM task_return_lanes WHERE task_id = ?`), taskID).
		Scan(&sentTo, &returnTo, &l.By, &l.Reason, &base, &l.Recheck, &l.At)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logx.Warn(err, "task.log.return_lane_read", "task", taskID)
		}
		return nil
	}
	l.SentTo, l.ReturnTo, l.At = Stage(sentTo), Stage(returnTo), l.At.UTC()
	if err := json.Unmarshal([]byte(base), &l.Base); err != nil {
		logx.Warn(err, "task.log.return_lane_read", "task", taskID)
	}
	return &l
}

func (s *Store) ClearReturnLane(ctx context.Context, taskID string) {
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM task_return_lanes WHERE task_id = ?`), taskID)
	logx.Warn(err, "task.log.return_lane_clear", "task", taskID)
}

// dropStaleReturnLane forgets a lane once the task is anywhere but the column it was sent to.
func (s *Store) dropStaleReturnLane(ctx context.Context, taskID string, now Stage) {
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM task_return_lanes WHERE task_id = ? AND sent_to <> ?`),
		taskID, string(now))
	logx.Warn(err, "task.log.return_lane_clear", "task", taskID)
}

func clipRunes(s string, limit int) string {
	r := []rune(s)
	if len(r) <= limit {
		return s
	}
	return string(r[:limit])
}

// The return lane values a stage verdict may carry.
const (
	VerdictReturnHere = "here"
	VerdictScopeGrew  = "grew"
)

// ReturnLaneFor is the task's lane while it sits in the column the lane sent it to; nil otherwise.
func (d *Dispatcher) ReturnLaneFor(ctx context.Context, t *Task) *ReturnLane {
	if t == nil {
		return nil
	}
	l := d.store.GetReturnLane(ctx, t.ID)
	if l == nil || l.SentTo != t.Stage {
		return nil
	}
	return l
}

// RunnerReturnBase is the commit each project's fix starts from, sent with a machine's job so its
// end reports the diff since (runner.JobSpec.ReturnBase); nil outside a return lane.
func (d *Dispatcher) RunnerReturnBase(ctx context.Context, t *Task, stage Stage) map[string]string {
	l := d.store.GetReturnLane(ctx, t.ID)
	if l == nil || l.SentTo != stage || len(l.Base) == 0 {
		return nil
	}
	return l.Base
}

// laneBase is where a fix starts: the heads the stage asking for it last saw, else the latest heads
// any run reported.
func (d *Dispatcher) laneBase(ctx context.Context, t *Task, from Stage) map[string]string {
	heads := map[string]RepoHead(nil)
	if pass, ok := d.store.LastStagePass(ctx, t.ID, from); ok && len(pass.Heads) > 0 {
		heads = pass.Heads
	} else {
		heads = d.store.LatestHeads(ctx, t.ID)
	}
	out := map[string]string{}
	for pid, h := range heads {
		if h.Commit != "" {
			out[pid] = h.Commit
		}
	}
	return out
}

// OpenReturnLane stores a lane before the send-back that uses it moves the task, so the run the
// move launches already knows it returns. The caller drops it when the move does not happen.
func (d *Dispatcher) OpenReturnLane(ctx context.Context, t *Task, from, to Stage, by, reason string) bool {
	if t == nil || !d.stageBefore(t, to, from) {
		return false
	}
	l := ReturnLane{SentTo: to, ReturnTo: from, By: by, Reason: reason, Base: d.laneBase(ctx, t, from)}
	if err := d.store.SetReturnLane(ctx, t.ID, l); err != nil {
		logx.Warn(err, "task.log.return_lane_write", "task", t.ID)
		return false
	}
	return true
}

// AfterReturnSendBack drops a lane whose send-back did not move the task where it was meant to go,
// and says where the task returns when it did.
func (d *Dispatcher) AfterReturnSendBack(ctx context.Context, t *Task, to, back Stage) {
	if cur, err := d.store.GetRow(ctx, t.ID); err != nil || cur.Stage != to {
		d.store.ClearReturnLane(ctx, t.ID)
		return
	}
	d.systemComment(ctx, t.ID, NoteOf("task.comments.return_lane_opened",
		"stage", d.stageNote(t, to), "back", d.stageNote(t, back)))
}

// laneJump decides where a run that ended cleanly in the column a lane sent the task to goes: the
// lane's column when the fix stayed small, else "" and the board's own walk. It posts the note that
// says which and why, and forgets the lane either way.
func (d *Dispatcher) laneJump(ctx context.Context, t *Task, stage Stage, run auditedRun, next Stage) Stage {
	l := d.ReturnLaneFor(ctx, t)
	if l == nil {
		return ""
	}
	defer d.store.ClearReturnLane(ctx, t.ID)
	// The run's end held for approvals and their settling moves the task now.
	if run.Instance == "" {
		if pass, ok := d.store.LastStagePass(ctx, t.ID, stage); ok {
			run.Instance, run.Agent = pass.Instance, pass.Agent
		}
	}
	stages := d.stagesFor(t)
	back, ok := stages.Get(l.ReturnTo)
	if !ok || back.Virtual || back.Terminal || !d.stageBefore(t, stage, l.ReturnTo) {
		return ""
	}
	// The walk already lands there (or past it): nothing to jump.
	if next == "" || !d.stageBefore(t, next, l.ReturnTo) {
		return ""
	}
	if v := d.agentVerdict(ctx, t.ID, run.Instance, run.OutputDir); strings.EqualFold(strings.TrimSpace(v.Scope), VerdictScopeGrew) {
		d.systemComment(ctx, t.ID, NoteOf("task.comments.return_lane_grew",
			"stage", d.stageNote(t, l.ReturnTo), "agent", run.Agent))
		return ""
	}
	if !l.Recheck && len(l.Base) > 0 {
		limit := back.ReturnMaxLines
		if limit <= 0 {
			limit = types.DefaultReturnMaxLines
		}
		diff, diffErr := d.laneDiff(ctx, run.Instance)
		switch {
		case diffErr != "":
			d.systemComment(ctx, t.ID, NoteOf("task.comments.return_lane_unmeasured",
				"stage", d.stageNote(t, l.ReturnTo), "err", diffErr))
			return ""
		case diff > limit:
			d.systemComment(ctx, t.ID, NoteOf("task.comments.return_lane_too_big",
				"stage", d.stageNote(t, l.ReturnTo), "lines", diff, "max", limit))
			return ""
		}
	}
	if l.Recheck {
		// Nothing was fixed and the task never stood in the lane's column: the control column only
		// saw what changed, and the task goes on.
		d.systemComment(ctx, t.ID, NoteOf("task.comments.recheck_passed",
			"checked", d.stageNote(t, stage), "stage", d.stageNote(t, l.ReturnTo)))
		return l.ReturnTo
	}
	d.systemComment(ctx, t.ID, NoteOf("task.comments.return_lane_back",
		"stage", d.stageNote(t, l.ReturnTo)))
	return l.ReturnTo
}

// laneDiff is the production lines the run's branch changed since the lane's base, from the diff the
// post-run kept on the run's finished event.
func (d *Dispatcher) laneDiff(ctx context.Context, instance string) (lines int, diffErr string) {
	raw, ok := d.store.EventPayloadForInstance(ctx, EventAgentRunFinished, instance)
	if !ok {
		return 0, d.noHeadsError()
	}
	var p struct {
		ReturnLines    *int   `json:"return_lines"`
		ReturnDiffFail string `json:"return_diff_error"`
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return 0, apperr.Text(err)
	}
	if p.ReturnDiffFail != "" {
		return 0, p.ReturnDiffFail
	}
	if p.ReturnLines == nil {
		return 0, d.noHeadsError()
	}
	return *p.ReturnLines, ""
}

func (d *Dispatcher) noHeadsError() string {
	return apperr.Text(apperr.New("task.errors.return_lane_no_diff"))
}

// recheckTarget is the first control column (recheck) that has not seen the code the task now has,
// when the task is about to enter next past the last of them; "" when every one saw it, when next is
// not past them, or when the heads to compare are missing (a runner from before heads), so nothing
// loops on what it cannot tell.
func (d *Dispatcher) recheckTarget(ctx context.Context, t *Task, next Stage) Stage {
	if t == nil || next == "" {
		return ""
	}
	stages := d.stagesFor(t)
	nextInfo, ok := stages.Get(next)
	if !ok {
		return ""
	}
	var controls []types.StageInfo
	last := -1
	all := stages.List()
	for i := range all {
		if st := &all[i]; st.Recheck && !st.Virtual && !st.Terminal {
			controls = append(controls, *st)
			last = max(last, st.Position)
		}
	}
	if len(controls) == 0 || nextInfo.Position <= last {
		return ""
	}
	cur := d.store.LatestHeads(ctx, t.ID)
	if len(cur) == 0 {
		return ""
	}
	for i := range controls {
		st := controls[i]
		if _, byTask := activeSkip(t, st); byTask || !stageRunsFor(st, t.FlowFlags) {
			continue
		}
		pass, ok := d.store.LastStagePass(ctx, t.ID, st.ID)
		if !ok {
			continue
		}
		if same, known := SameCode(pass.Heads, cur); known && !same {
			return st.ID
		}
	}
	return ""
}

// recheckMove sends the task to a control column that has not seen its code, with a lane back to
// where it was going. Not a send-back: it does not count against the board's max_kick_backs.
func (d *Dispatcher) recheckMove(ctx context.Context, t *Task, from, control, next Stage) bool {
	l := ReturnLane{SentTo: control, ReturnTo: next, By: "octopus", Recheck: true,
		Base: d.laneBase(ctx, t, control)}
	if err := d.store.SetReturnLane(ctx, t.ID, l); err != nil {
		logx.Warn(err, "task.log.return_lane_write", "task", t.ID)
		return false
	}
	d.setStatus(ctx, t.ID, StatusIdle)
	updated, err := d.store.UpdateIfStage(ctx, t.ID, from, Patch{Stage: &control})
	if err != nil {
		d.store.ClearReturnLane(ctx, t.ID)
		logx.Warn(err, "task.log.recheck_advance_failed", "task", t.ID)
		return true
	}
	d.systemComment(ctx, t.ID, NoteOf("task.comments.recheck_before_leaving",
		"stage", d.stageNote(t, control), "next", d.stageNote(t, next)))
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventStageEntered, "", "octopus",
		fmt.Sprintf("%s → %s", from, control), //i18n:ignore timeline arrow
		map[string]any{"from": string(from), "to": string(control), "via": ViaRecheck, "return_to": string(next)}),
		"task.log.record_auto_advance", "task", t.ID)
	d.stageMoved(updated, from)
	d.HandleStageEntered(ctx, updated, from)
	return true
}

package project

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

// The Cambios tab of a project whose code lives on a runner's machine (CodeOnRunner). The daemon has
// no clone of it, so at the end of every run the runner reads the task's diff from its own mirror with
// the code below, the same readTaskDiff the daemon runs on its clones, and uploads it. The daemon keeps
// it as a snapshot tied to the run's head commit and answers GET /tasks/{id}/diff from it.
//
// It stores code on the Thulu server, so it is a per-project choice (show_changes): on by default in a
// self-hosted install, off in SaaS mode. The daemon tells the runner per project whether to send it
// (runner.JobProject.DiffSnapshot); with it off the runner reads and sends nothing.

// The stored values of show_changes; "" leaves it to the install (showChangesFor).
const (
	ShowChangesOn  = "on"
	ShowChangesOff = "off"
)

var showChangesMigration = migrate.Migration{ID: 35, SQL: `ALTER TABLE projects
	ADD COLUMN IF NOT EXISTS show_changes TEXT NOT NULL DEFAULT ''`}

// One row per upload. task_id is the root task: a subtask works on its root's branch.
var diffSnapshotMigration = migrate.Migration{ID: 36, SQL: `
	CREATE TABLE IF NOT EXISTS task_diff_snapshots (
		id           TEXT PRIMARY KEY,
		workspace_id TEXT NOT NULL DEFAULT '',
		task_id      TEXT NOT NULL,
		project_id   TEXT NOT NULL,
		job_id       TEXT NOT NULL DEFAULT '',
		instance_id  TEXT NOT NULL DEFAULT '',
		from_ref     TEXT NOT NULL DEFAULT '',
		head_sha     TEXT NOT NULL,
		base_sha     TEXT NOT NULL,
		created_at   TIMESTAMP NOT NULL,
		payload      BYTEA NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_task_diff_snapshots_task
		ON task_diff_snapshots(task_id, project_id, from_ref, created_at);
	CREATE INDEX IF NOT EXISTS idx_task_diff_snapshots_project ON task_diff_snapshots(project_id);
	CREATE INDEX IF NOT EXISTS idx_task_diff_snapshots_created ON task_diff_snapshots(created_at)`}

// showChangesFor is the effective choice: a stored one wins; without one a SaaS daemon keeps nobody's
// code and a self-hosted one shows the changes.
func showChangesFor(stored string) bool {
	switch stored {
	case ShowChangesOn:
		return true
	case ShowChangesOff:
		return false
	}
	return !saasMode()
}

// applyShowChangesPatch records the choice and reports whether it turns showing off.
func (p *Project) applyShowChangesPatch(v *bool) (stopsShowing bool) {
	if v == nil {
		return false
	}
	was := p.ShowChanges
	p.showChanges = ShowChangesOff
	if *v {
		p.showChanges = ShowChangesOn
	}
	p.ShowChanges = *v
	return was && !*v
}

// Commitish reports whether s reads as a commit id (7 to 64 lowercase hex digits).
func Commitish(s string) bool { return commitish(s) }

// SnapshotsChanges reports whether the runner sends this project's changes: only a project whose code
// lives on the machine needs it, and only with show_changes on.
func (p *Project) SnapshotsChanges() bool { return p.CodeOnRunner() && p.ShowChanges }

const (
	// Per snapshot, history included, beyond the latest one of each range.
	diffSnapshotHistory = 20
	// What the patches full mode leaves out or cuts may add up to, on top of the response's own
	// budget: "Mostrar diff" and "Cargar el resto" read them from here.
	diffExtraBytes = 3 << 20
	// The extras are read a few files per git call: their diffs are the large ones.
	diffExtraPerCall = 20
	// The largest snapshot a runner sends, as JSON before gzip.
	MaxDiffSnapshotBytes = 8 << 20
)

// OmittedOnMachine: a file of a snapshot whose whole patch only the machine has (too large to keep).
const OmittedOnMachine = "on_machine"

// DiffSnapshot is what a runner uploads: one project's diff, read once with full mode's caps, plus
// the patches path mode would add.
type DiffSnapshot struct {
	ProjectID string `json:"project_id"`
	Branch    string `json:"branch"`
	// The commit the range starts from (runner.JobProject.DiffFrom); "" for the whole branch.
	From        string         `json:"from,omitempty"`
	BaseBranch  string         `json:"base_branch"`
	BaseSHA     string         `json:"base_sha"`
	HeadSHA     string         `json:"head_sha"`
	DefaultSHA  string         `json:"default_sha"`
	HeadAt      time.Time      `json:"head_at"`
	FromRebased bool           `json:"from_rebased,omitempty"`
	Commits     int            `json:"commits"`
	Added       int            `json:"added"`
	Deleted     int            `json:"deleted"`
	Truncated   bool           `json:"truncated,omitempty"`
	Files       []TaskDiffFile `json:"files"`
	// By path: the patch path mode would read for a file full mode folded (generated, deleted), left
	// out for the budget or cut at the per-file cap, while diffExtraBytes lasts.
	Extra map[string]SnapshotPatch `json:"extra,omitempty"`
}

type SnapshotPatch struct {
	Patch      string `json:"patch"`
	ShownLines int    `json:"shown_lines"`
	Truncated  bool   `json:"truncated,omitempty"`
}

// ReadDiffSnapshot reads branch against its merge base with defaultBranch, or from the commit from,
// in the clone at dir (a runner's mirror), with the same git and caps as the daemon's Cambios tab.
func ReadDiffSnapshot(ctx context.Context, dir, branch, defaultBranch, from string) (DiffSnapshot, error) {
	if err := ValidateBranchName(branch); err != nil {
		return DiffSnapshot{}, err
	}
	if from != "" && !commitish(from) {
		return DiffSnapshot{}, apperr.Invalid("project.errors.bad_commit")
	}
	g := repoGit(dir)
	refs, err := resolveBranchRefs(ctx, g, dir, branch, defaultBranch)
	if err != nil {
		return DiffSnapshot{}, err
	}
	if from != "" {
		if _, cerr := g.OutputContext(ctx, dir, "cat-file", "-e", from+"^{commit}"); cerr != nil {
			return DiffSnapshot{}, apperr.NotFound("project.errors.snapshot_from_missing", "commit", from)
		}
	}
	d, err := readTaskDiff(ctx, g, dir, refs, TaskDiffOpts{Mode: DiffFull, From: from, Budget: NewDiffBudget()})
	if err != nil {
		return DiffSnapshot{}, err
	}
	snap := DiffSnapshot{
		Branch: branch, From: from, BaseBranch: defaultBranch, BaseSHA: refs.Base, HeadSHA: refs.Head,
		DefaultSHA: refs.Default, HeadAt: d.HeadAt, FromRebased: d.FromRebased, Commits: d.Commits,
		Added: d.Added, Deleted: d.Deleted, Truncated: d.Truncated, Files: d.Files,
	}
	left := refs.Base
	if from != "" {
		left = from
	}
	snap.Extra, err = readExtras(ctxGit{ctx: ctx, g: g}, dir, left, refs.Head, d.Files)
	return snap, err
}

// wantsExtra: a file full mode left without its whole patch that path mode would show. A file over
// diffHugeFileLines stays on the machine, and a binary has nothing to show.
func wantsExtra(f *TaskDiffFile) bool {
	switch f.Omitted {
	case OmittedGenerated, OmittedDeleted, OmittedBudget:
		return true
	case "":
		return f.Patch != "" && f.Truncated
	}
	return false
}

func readExtras(g ctxGit, dir, left, head string, files []TaskDiffFile) (map[string]SnapshotPatch, error) {
	var paths []string
	for i := range files {
		if wantsExtra(&files[i]) {
			paths = append(paths, files[i].Path)
		}
	}
	out := map[string]SnapshotPatch{}
	room := diffExtraBytes
	for start := 0; start < len(paths) && room > 0; start += diffExtraPerCall {
		chunk := paths[start:min(start+diffExtraPerCall, len(paths))]
		patches, err := diffPatches(g, dir, left, head, chunk)
		if err != nil {
			return nil, err
		}
		for _, p := range chunk {
			patch, shown, truncated := capPatch(patches[p], math.MaxInt, diffTotalMaxBytes)
			if patch == "" || len(patch) > room {
				continue
			}
			room -= len(patch)
			out[p] = SnapshotPatch{Patch: patch, ShownLines: shown, Truncated: truncated}
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// FitDiffSnapshot keeps a snapshot within max bytes of JSON, as the outputs upload keeps a run's files
// within its budget: the extras go first, largest first, then patches, largest first, each file
// staying listed with omitted "budget". It returns the JSON and false when even the list does not
// fit.
func FitDiffSnapshot(s *DiffSnapshot, limit int) ([]byte, bool) {
	for {
		b, err := json.Marshal(s)
		if err != nil {
			return nil, false
		}
		if len(b) <= limit {
			return b, true
		}
		if !dropLargestExtra(s) && !dropLargestPatch(s) {
			return nil, false
		}
	}
}

func dropLargestExtra(s *DiffSnapshot) bool {
	best, size := "", -1
	for p, e := range s.Extra {
		if len(e.Patch) > size {
			best, size = p, len(e.Patch)
		}
	}
	if size < 0 {
		return false
	}
	delete(s.Extra, best)
	return true
}

func dropLargestPatch(s *DiffSnapshot) bool {
	best, size := -1, 0
	for i := range s.Files {
		if n := len(s.Files[i].Patch); n > size {
			best, size = i, n
		}
	}
	if best < 0 {
		return false
	}
	f := &s.Files[best]
	f.Patch, f.ShownLines, f.Truncated, f.Omitted = "", 0, true, OmittedBudget
	s.Truncated = true
	return true
}

// TaskDiff answers one request from the snapshot as readTaskDiff answers it from a clone: the
// task's locks applied, full mode's patches walked against the response's budget, and path mode
// reading the extras.
func (s *DiffSnapshot) TaskDiff(opts TaskDiffOpts) TaskDiff {
	d := TaskDiff{
		BaseBranch: s.BaseBranch, BaseSHA: s.BaseSHA, HeadSHA: s.HeadSHA, HeadAt: s.HeadAt, FromSHA: s.From,
		FromRebased: s.FromRebased, Commits: s.Commits, Added: s.Added, Deleted: s.Deleted,
		Truncated: s.Truncated, Files: make([]TaskDiffFile, 0, len(s.Files)),
	}
	for i := range s.Files {
		f := s.Files[i]
		f.Locked, f.LockedStage, f.LockedChanged = false, "", false
		if lock, ok := opts.Locked[f.Path]; ok {
			f.Locked, f.LockedStage, f.LockedChanged = true, lock.Stage, f.Blob != lock.BlobSHA
		}
		d.Files = append(d.Files, f)
	}
	switch opts.Mode {
	case DiffStat:
		for i := range d.Files {
			f := &d.Files[i]
			f.Patch, f.ShownLines, f.Truncated, f.Omitted = "", 0, false, ""
		}
	case DiffPath:
		return s.onePath(d, opts.Path)
	default:
		budget := opts.Budget
		if budget == nil {
			budget = NewDiffBudget()
		}
		for i := range d.Files {
			f := &d.Files[i]
			if f.Patch == "" {
				continue
			}
			if budget.Files <= 0 || len(f.Patch) > budget.Bytes {
				dropToBudget(&d, i)
				continue
			}
			budget.Files--
			budget.Bytes -= len(f.Patch)
		}
	}
	return d
}

// onePath is path mode on a snapshot: the extra when there is one, the full-mode patch when it was
// whole, and otherwise the file with omitted OmittedOnMachine. A path outside the range has no files.
func (s *DiffSnapshot) onePath(d TaskDiff, path string) TaskDiff {
	files := d.Files
	d.Files = []TaskDiffFile{}
	d.Truncated = false
	for i := range files {
		f := files[i]
		if f.Path != path {
			continue
		}
		d.Added, d.Deleted = f.Added, f.Deleted
		f.Omitted = ""
		switch extra, ok := s.Extra[path]; {
		case f.Binary:
			f.Patch, f.ShownLines, f.Omitted = "", 0, OmittedBinary
		case ok:
			f.Patch, f.ShownLines, f.Truncated = extra.Patch, extra.ShownLines, extra.Truncated
		case f.Patch != "" && !f.Truncated:
		default:
			f.Patch, f.ShownLines, f.Truncated, f.Omitted = "", 0, true, OmittedOnMachine
		}
		d.Truncated = f.Truncated
		d.Files = []TaskDiffFile{f}
		return d
	}
	return d
}

// DiffSnapshotMeta is a stored snapshot without its payload: what the ETag and the tab's line need.
type DiffSnapshotMeta struct {
	ID          string    `json:"id"`
	WorkspaceID string    `json:"-"`
	TaskID      string    `json:"task_id"`
	ProjectID   string    `json:"project_id"`
	JobID       string    `json:"job_id"`
	InstanceID  string    `json:"instance_id"`
	From        string    `json:"from"`
	HeadSHA     string    `json:"head_sha"`
	BaseSHA     string    `json:"base_sha"`
	CreatedAt   time.Time `json:"created_at"`
}

// SaveDiffSnapshot stores snap for the root task m.TaskID and drops what falls out of the history:
// beyond the newest diffSnapshotHistory of the task's project, except each range's latest.
//
// A snapshot of the same commits as the range's latest (a run that committed nothing) adds no row:
// the latest takes this run's time, job and instance, so the tab still dates the changes to the
// last run's end, and the history keeps runs that changed something.
func (s *Store) SaveDiffSnapshot(ctx context.Context, m DiffSnapshotMeta, snap DiffSnapshot) (DiffSnapshotMeta, error) {
	if err := validateTaskID(m.TaskID); err != nil {
		return DiffSnapshotMeta{}, err
	}
	if !commitish(snap.HeadSHA) || !commitish(snap.BaseSHA) || snap.From != "" && !commitish(snap.From) {
		return DiffSnapshotMeta{}, apperr.Invalid("project.errors.bad_commit")
	}
	m.ProjectID, m.From, m.HeadSHA, m.BaseSHA = snap.ProjectID, snap.From, snap.HeadSHA, snap.BaseSHA
	if m.CreatedAt.IsZero() {
		m.CreatedAt = time.Now().UTC()
	}
	prev, ok, err := s.LatestDiffSnapshot(ctx, m.TaskID, m.ProjectID, m.From)
	if err != nil {
		return DiffSnapshotMeta{}, err
	}
	if ok && prev.HeadSHA == m.HeadSHA && prev.BaseSHA == m.BaseSHA {
		return s.touchDiffSnapshot(ctx, prev, m)
	}
	payload, err := gzipJSON(snap)
	if err != nil {
		return DiffSnapshotMeta{}, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	m.ID = newSnapshotID()
	if _, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO task_diff_snapshots
		    (id, workspace_id, task_id, project_id, job_id, instance_id, from_ref, head_sha, base_sha, created_at, payload)
		 VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
		m.ID, m.WorkspaceID, m.TaskID, m.ProjectID, m.JobID, m.InstanceID, m.From, m.HeadSHA, m.BaseSHA,
		m.CreatedAt, payload); err != nil {
		return DiffSnapshotMeta{}, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	if _, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM task_diff_snapshots WHERE id IN (
		    SELECT id FROM (
		        SELECT id,
		               ROW_NUMBER() OVER (ORDER BY created_at DESC, id DESC) AS n,
		               ROW_NUMBER() OVER (PARTITION BY from_ref ORDER BY created_at DESC, id DESC) AS nf
		          FROM task_diff_snapshots WHERE task_id = ? AND project_id = ?) r
		     WHERE r.n > ? AND r.nf > 1)`),
		m.TaskID, m.ProjectID, diffSnapshotHistory); err != nil {
		return m, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	return m, nil
}

// touchDiffSnapshot moves the stored snapshot prev to the run that sent the same commits again.
// Its payload stays: the same head and base read the same diff.
func (s *Store) touchDiffSnapshot(ctx context.Context, prev, m DiffSnapshotMeta) (DiffSnapshotMeta, error) {
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE task_diff_snapshots
		   SET created_at = ?, job_id = ?, instance_id = ?
		 WHERE id = ?`), m.CreatedAt, m.JobID, m.InstanceID, prev.ID); err != nil {
		return DiffSnapshotMeta{}, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	prev.CreatedAt, prev.JobID, prev.InstanceID = m.CreatedAt.UTC(), m.JobID, m.InstanceID
	return prev, nil
}

// LatestDiffSnapshot is the newest snapshot of the root task's project for the range from ("" for
// the whole branch); false when there is none.
func (s *Store) LatestDiffSnapshot(ctx context.Context, taskID, projectID, from string) (DiffSnapshotMeta, bool, error) {
	var m DiffSnapshotMeta
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT id, workspace_id, task_id, project_id, job_id, instance_id,
		    from_ref, head_sha, base_sha, created_at
		  FROM task_diff_snapshots WHERE task_id = ? AND project_id = ? AND from_ref = ?
		 ORDER BY created_at DESC, id DESC LIMIT 1`), taskID, projectID, from).
		Scan(&m.ID, &m.WorkspaceID, &m.TaskID, &m.ProjectID, &m.JobID, &m.InstanceID, &m.From, &m.HeadSHA,
			&m.BaseSHA, &m.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return DiffSnapshotMeta{}, false, nil
	}
	if err != nil {
		return DiffSnapshotMeta{}, false, apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	m.CreatedAt = m.CreatedAt.UTC()
	return m, true, nil
}

// DiffSnapshotHistory lists the root task's snapshots of a project, newest first, without payloads.
func (s *Store) DiffSnapshotHistory(ctx context.Context, taskID, projectID string) ([]DiffSnapshotMeta, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT id, workspace_id, task_id, project_id, job_id, instance_id,
		    from_ref, head_sha, base_sha, created_at
		  FROM task_diff_snapshots WHERE task_id = ? AND project_id = ?
		 ORDER BY created_at DESC, id DESC`), taskID, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	defer rows.Close()
	var out []DiffSnapshotMeta
	for rows.Next() {
		var m DiffSnapshotMeta
		if err := rows.Scan(&m.ID, &m.WorkspaceID, &m.TaskID, &m.ProjectID, &m.JobID, &m.InstanceID, &m.From,
			&m.HeadSHA, &m.BaseSHA, &m.CreatedAt); err != nil {
			return nil, apperr.Wrap(err, "project.errors.snapshot_read_failed")
		}
		m.CreatedAt = m.CreatedAt.UTC()
		out = append(out, m)
	}
	return out, rows.Err()
}

// DiffSnapshotPayload reads a stored snapshot's diff.
func (s *Store) DiffSnapshotPayload(ctx context.Context, id string) (DiffSnapshot, error) {
	var payload []byte
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT payload FROM task_diff_snapshots WHERE id = ?`), id).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return DiffSnapshot{}, apperr.NotFound("project.errors.snapshot_not_found", "id", id)
	}
	if err != nil {
		return DiffSnapshot{}, apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	var snap DiffSnapshot
	if err := gunzipJSON(payload, &snap); err != nil {
		return DiffSnapshot{}, apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	return snap, nil
}

// DeleteTaskDiffSnapshots drops a root task's snapshots (the task's teardown).
func (s *Store) DeleteTaskDiffSnapshots(ctx context.Context, taskID string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM task_diff_snapshots WHERE task_id = ?`), taskID)
	return apperr.Wrap(err, "project.errors.snapshot_delete_failed")
}

// DeleteProjectDiffSnapshots drops every snapshot of a project: show_changes went off, or the project
// went away.
func (s *Store) DeleteProjectDiffSnapshots(ctx context.Context, projectID string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM task_diff_snapshots WHERE project_id = ?`), projectID)
	return apperr.Wrap(err, "project.errors.snapshot_delete_failed")
}

// PruneDiffSnapshots drops snapshots older than cutoff and those of tasks or projects that no longer
// exist (a teardown that failed half way, a project deleted from another daemon version).
func (s *Store) PruneDiffSnapshots(ctx context.Context, cutoff time.Time) (int64, error) {
	q := `DELETE FROM task_diff_snapshots
		 WHERE created_at < ?
		    OR NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = task_diff_snapshots.project_id)`
	// The task store migrates after this one; a database without its table has no tasks to miss.
	var hasTasks bool
	if err := s.db.QueryRowContext(ctx, `SELECT to_regclass('tasks') IS NOT NULL`).Scan(&hasTasks); err != nil {
		return 0, apperr.Wrap(err, "project.errors.snapshot_delete_failed")
	}
	if hasTasks {
		q += `
		    OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = task_diff_snapshots.task_id)`
	}
	res, err := s.db.ExecContext(ctx, s.rb(q), cutoff)
	if err != nil {
		return 0, apperr.Wrap(err, "project.errors.snapshot_delete_failed")
	}
	return res.RowsAffected()
}

func newSnapshotID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return "ds_" + hex.EncodeToString(b)
}

func gzipJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if err := json.NewEncoder(zw).Encode(v); err != nil {
		return nil, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	if err := zw.Close(); err != nil {
		return nil, apperr.Wrap(err, "project.errors.snapshot_save_failed")
	}
	return buf.Bytes(), nil
}

// gunzipJSON reads what gzipJSON wrote, with a ceiling: a stored payload never outgrows what an
// upload may carry.
func gunzipJSON(b []byte, v any) error {
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	defer logx.Close(zr, "diff snapshot gzip") //i18n:ignore resource name in a log line
	dec := json.NewDecoder(io.LimitReader(zr, 2*MaxDiffSnapshotBytes))
	if err := dec.Decode(v); err != nil {
		return apperr.Wrap(err, "project.errors.snapshot_read_failed")
	}
	return nil
}

// DecodeDiffSnapshot reads an upload: gzip JSON within MaxDiffSnapshotBytes once inflated.
func DecodeDiffSnapshot(r io.Reader) (DiffSnapshot, error) {
	zr, err := gzip.NewReader(r)
	if err != nil {
		return DiffSnapshot{}, apperr.Invalid("project.errors.snapshot_bad_upload")
	}
	defer logx.Close(zr, "diff snapshot gzip") //i18n:ignore resource name in a log line
	raw, err := io.ReadAll(io.LimitReader(zr, MaxDiffSnapshotBytes+1))
	if err != nil || len(raw) > MaxDiffSnapshotBytes {
		return DiffSnapshot{}, apperr.Invalid("project.errors.snapshot_bad_upload")
	}
	var snap DiffSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return DiffSnapshot{}, apperr.Invalid("project.errors.snapshot_bad_upload")
	}
	snap.Branch = strings.TrimSpace(snap.Branch)
	return snap, nil
}

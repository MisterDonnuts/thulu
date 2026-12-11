package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const maxDiffPath = 4096

type diffRefView struct {
	Branch string `json:"branch"`
	SHA    string `json:"sha"`
}

type diffHeadView struct {
	Branch string     `json:"branch"`
	SHA    string     `json:"sha"`
	At     *time.Time `json:"at"`
}

type diffFromView struct {
	ApprovalID string `json:"approval_id"`
	SHA        string `json:"sha"`
}

type diffProjectView struct {
	ProjectID       string            `json:"project_id"`
	Name            string            `json:"name"`
	Base            diffRefView       `json:"base"`
	Head            diffHeadView      `json:"head"`
	OnRunner        bool              `json:"on_runner"`
	From            *diffFromView     `json:"from"`
	FromMissing     bool              `json:"from_missing"`
	FromRebased     bool              `json:"from_rebased"`
	Commits         int               `json:"commits"`
	Added           int               `json:"added"`
	Deleted         int               `json:"deleted"`
	Truncated       bool              `json:"truncated"`
	Error           *apperr.Body      `json:"error"`
	Files           any               `json:"files"`
	Snapshot        *diffSnapshotView `json:"snapshot,omitempty"`
	FromUnavailable bool              `json:"from_unavailable,omitempty"`
	CanEditProject  bool              `json:"can_edit_project,omitempty"`
	Runner          string            `json:"runner,omitempty"`
}

type diffSnapshotView struct {
	At     time.Time `json:"at"`
	Commit string    `json:"commit"`
	Latest string    `json:"latest,omitempty"`
}

type diffFileStat struct {
	Path          string `json:"path"`
	Status        string `json:"status"`
	Added         int    `json:"added"`
	Deleted       int    `json:"deleted"`
	Blob          string `json:"blob"`
	Binary        bool   `json:"binary"`
	OldSize       int64  `json:"old_size"`
	NewSize       int64  `json:"new_size"`
	Generated     bool   `json:"generated"`
	Locked        bool   `json:"locked"`
	LockedStage   string `json:"locked_stage,omitempty"`
	LockedChanged bool   `json:"locked_changed"`
}

type diffMineView struct {
	ApprovalID string     `json:"approval_id"`
	Label      string     `json:"label"`
	DecidedAt  *time.Time `json:"decided_at"`
	Files      int        `json:"files"`
	Rebased    bool       `json:"rebased"`
}

type diffTarget struct {
	pid             string
	proj            *project.Project
	refs            project.DiffRefs
	err             error
	from            string
	fromMissing     bool
	locked          map[string]project.LockedPath
	lockSig         string
	onMachine       bool
	snap            *project.DiffSnapshotMeta
	fromUnavailable bool
	latest          string
	runnerName      string
}

var (
	errSnapshotsOff    = apperr.Precondition("api.diff.errors.snapshots_off", "project", "")
	errSnapshotPending = apperr.Precondition("api.diff.errors.snapshot_pending", "project", "")
	errRunnerOutdated  = apperr.Precondition("api.diff.errors.runner_outdated", "project", "", "runner", "")
)

type diffQuery struct {
	pid, path, from string
	mode            project.TaskDiffMode
}

func parseDiffQuery(r *http.Request, t *task.Task) (q diffQuery, errKey string) {
	v := r.URL.Query()
	stat := v.Get("stat")
	q = diffQuery{pid: v.Get("project"), path: v.Get("path"), from: v.Get("from"), mode: project.DiffFull}
	switch {
	case stat != "" && stat != "1", stat != "" && q.path != "",
		len(q.path) > maxDiffPath, strings.ContainsRune(q.path, 0):
		return q, "api.diff.errors.bad_query"
	case q.path != "" && q.pid == "":
		return q, "api.diff.errors.path_requires_project"
	case q.pid != "" && !slices.Contains(t.ProjectIDs, q.pid):
		return q, "api.diff.errors.project_not_in_task"
	}
	switch {
	case stat == "1":
		q.mode = project.DiffStat
	case q.path != "":
		q.mode = project.DiffPath
	}
	return q, ""
}

func diffFrom(r *http.Request, approvals []task.Approval, from string) (a *task.Approval, ok bool) {
	switch from {
	case "":
		return nil, true
	case "mine":
		return mineApproval(r, approvals), true
	}
	i := slices.IndexFunc(approvals, func(a task.Approval) bool { return a.ID == from })
	if i < 0 || approvals[i].Status != task.ApprovalApproved || approvals[i].ApprovedAtRef == "" {
		return nil, false
	}
	return &approvals[i], true
}

func (s *Server) handleTaskDiff(w http.ResponseWriter, r *http.Request) {
	if s.projectStore == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.diff.errors.unavailable")
		return
	}
	t, ok := s.taskForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	q, errKey := parseDiffQuery(r, t)
	if errKey == "api.diff.errors.project_not_in_task" {
		writeErrKey(w, r, http.StatusBadRequest, errKey, "project", q.pid)
		return
	}
	if errKey != "" {
		writeErrKey(w, r, http.StatusBadRequest, errKey)
		return
	}
	ctx := r.Context()
	approvals, err := s.taskStore.ListApprovals(ctx, t.ID)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	from, ok := diffFrom(r, approvals, q.from)
	if !ok {
		writeErrKey(w, r, http.StatusNotFound, "api.diff.errors.from_not_found", "from", q.from)
		return
	}
	pids := t.ProjectIDs
	if q.pid != "" {
		pids = []string{q.pid}
	}
	locks, err := s.diffLocks(ctx, t)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	heads := s.diffLatestHeads(ctx, t)
	targets := s.diffTargets(ctx, t, pids, from, locks, heads)
	var mine *task.Approval
	var mineTargets []diffTarget
	if q.mode == project.DiffStat {
		mine, mineTargets = s.mineTargets(ctx, r, t, pids, approvals, locks, heads)
	}

	etag := diffETag(targets, mineTargets, mine, q.mode, q.path, i18n.RequestLocale(r), mayEditProjects(r))
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache") //i18n:ignore header value
	if inm := r.Header.Get("If-None-Match"); inm != "" && etagMatches(inm, strings.TrimPrefix(etag, "W/")) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	diffs, err := s.computeDiffs(ctx, t, targets, q.mode, q.path)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	if q.mode == project.DiffPath {
		if d, ok := diffs[0].(project.TaskDiff); ok && len(d.Files) == 0 {
			writeErrKey(w, r, http.StatusNotFound, "api.diff.errors.path_not_in_range", "path", q.path)
			return
		}
	}
	views := make([]diffProjectView, 0, len(targets))
	for i := range targets {
		views = append(views, s.diffView(r, t, &targets[i], from, diffs[i], q.mode))
	}
	out := map[string]any{"projects": views}
	if q.mode == project.DiffStat {
		mv, err := s.mineView(ctx, t, mine, mineTargets)
		if err != nil {
			writeError(w, r, 0, err)
			return
		}
		out["mine"] = mv
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) diffTargets(ctx context.Context, t *task.Task, pids []string, from *task.Approval,
	locks map[string]map[string]project.LockedPath, heads map[string]task.RepoHead) []diffTarget {
	root := t.SandboxRootID()
	targets := make([]diffTarget, 0, len(pids))
	for _, pid := range pids {
		tg := s.diffTarget(ctx, pid, root, from, locks[pid])
		if tg.onMachine {
			s.snapshotTarget(ctx, &tg, root, from, heads)
		}
		targets = append(targets, tg)
	}
	return targets
}

func (s *Server) diffLatestHeads(ctx context.Context, t *task.Task) map[string]task.RepoHead {
	if heads := s.taskStore.LatestHeads(ctx, t.ID); heads != nil {
		return heads
	}
	if root := t.SandboxRootID(); root != t.ID {
		return s.taskStore.LatestHeads(ctx, root)
	}
	return nil
}

func (s *Server) snapshotTarget(ctx context.Context, tg *diffTarget, root string, from *task.Approval,
	heads map[string]task.RepoHead) {
	if !tg.proj.ShowChanges {
		tg.err = errSnapshotsOff
		return
	}
	meta, ok, err := s.projectStore.LatestDiffSnapshot(ctx, root, tg.pid, "")
	switch {
	case err != nil:
		tg.err = err
		return
	case !ok:
		tg.err = s.noSnapshotState(ctx, tg)
		return
	}
	tg.useSnapshot(meta)
	if head := heads[tg.pid].Commit; head != "" && head != meta.HeadSHA {
		tg.latest = head
	}
	if from == nil {
		return
	}
	sha := parseApprovalRef(from.ApprovedAtRef)[tg.pid]
	if sha == "" {
		tg.fromMissing = true
		return
	}
	ranged, ok, err := s.projectStore.LatestDiffSnapshot(ctx, root, tg.pid, sha)
	if err != nil || !ok {
		tg.fromMissing, tg.fromUnavailable = true, true
		return
	}
	tg.useSnapshot(ranged)
	tg.from = sha
}

func (tg *diffTarget) useSnapshot(m project.DiffSnapshotMeta) {
	tg.snap = &m
	tg.refs = project.DiffRefs{Head: m.HeadSHA, Base: m.BaseSHA}
}

func (s *Server) noSnapshotState(ctx context.Context, tg *diffTarget) error {
	if s.runnerStore == nil || tg.proj.RunnerID == "" {
		return errSnapshotPending
	}
	rn, err := s.runnerStore.Get(ctx, tg.proj.WorkspaceID, tg.proj.RunnerID)
	if err != nil {
		return errSnapshotPending
	}
	tg.runnerName = rn.Name
	// Protocol zero means the runner has not called since protocols were recorded, so it cannot be
	// told apart.
	if rn.Protocol > 0 && rn.Protocol < runner.ProtocolDiffSnapshot {
		return errRunnerOutdated
	}
	return errSnapshotPending
}

func mayEditProjects(r *http.Request) bool {
	ctx := r.Context()
	return auth.CallerRole(ctx).AtLeast(auth.RoleAdmin) && !auth.APIKeyRunScope(ctx).IsRun()
}

func (s *Server) mineTargets(ctx context.Context, r *http.Request, t *task.Task, pids []string,
	approvals []task.Approval, locks map[string]map[string]project.LockedPath,
	heads map[string]task.RepoHead) (*task.Approval, []diffTarget) {
	mine := mineApproval(r, approvals)
	if mine == nil {
		return nil, nil
	}
	all := s.diffTargets(ctx, t, pids, mine, locks, heads)
	out := slices.DeleteFunc(all, func(tg diffTarget) bool { return tg.err != nil || tg.from == "" })
	if len(out) == 0 {
		return nil, nil
	}
	return mine, out
}

func (s *Server) mineView(ctx context.Context, t *task.Task, mine *task.Approval, targets []diffTarget) (*diffMineView, error) {
	if mine == nil {
		return nil, nil
	}
	diffs, err := s.computeDiffs(ctx, t, targets, project.DiffStat, "")
	if err != nil {
		return nil, err
	}
	mv := &diffMineView{ApprovalID: mine.ID, Label: mine.Label, DecidedAt: mine.DecidedAt}
	for _, v := range diffs {
		if d, ok := v.(project.TaskDiff); ok {
			mv.Files += len(d.Files)
			mv.Rebased = mv.Rebased || d.FromRebased
		}
	}
	return mv, nil
}

func mineApproval(r *http.Request, approvals []task.Approval) *task.Approval {
	author, err := auth.AuthorFromRequest(r)
	if err != nil || author.Agent || author.Name == "" {
		return nil
	}
	var best *task.Approval
	for i := range approvals {
		a := &approvals[i]
		if a.Status != task.ApprovalApproved || a.ApprovedAtRef == "" || a.DecidedBy != author.Name || a.DecidedAt == nil {
			continue
		}
		if best == nil || a.DecidedAt.After(*best.DecidedAt) {
			best = a
		}
	}
	return best
}

func (s *Server) diffLocks(ctx context.Context, t *task.Task) (map[string]map[string]project.LockedPath, error) {
	out := map[string]map[string]project.LockedPath{}
	ids := []string{t.ID}
	if root := t.SandboxRootID(); root != t.ID {
		ids = []string{root, t.ID}
	}
	for _, id := range ids {
		files, err := s.taskStore.ListLockedFiles(ctx, id)
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			if out[f.ProjectID] == nil {
				out[f.ProjectID] = map[string]project.LockedPath{}
			}
			out[f.ProjectID][f.Path] = project.LockedPath{Stage: string(f.Stage), BlobSHA: f.BlobSHA}
		}
	}
	return out, nil
}

func (s *Server) diffTarget(ctx context.Context, pid, root string, from *task.Approval, locked map[string]project.LockedPath) diffTarget {
	tg := diffTarget{pid: pid, locked: locked, lockSig: lockSignature(locked)}
	proj, err := s.projectStore.Get(ctx, pid)
	if err != nil {
		tg.err = err
		return tg
	}
	tg.proj = proj
	if proj.CodeOnRunner() {
		tg.onMachine = true
		return tg
	}
	tg.refs, tg.err = s.projectStore.TaskDiffRefs(ctx, pid, root)
	if tg.err != nil || from == nil {
		return tg
	}
	sha := parseApprovalRef(from.ApprovedAtRef)[pid]
	if sha == "" || !s.projectStore.CommitExists(ctx, pid, sha) {
		tg.fromMissing = true
		return tg
	}
	tg.from = sha
	return tg
}

func parseApprovalRef(ref string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(ref, ",") {
		pid, sha, ok := strings.Cut(strings.TrimSpace(part), "@")
		if ok && pid != "" && sha != "" {
			out[pid] = sha
		}
	}
	return out
}

func lockSignature(locked map[string]project.LockedPath) string {
	if len(locked) == 0 {
		return ""
	}
	paths := make([]string, 0, len(locked))
	for p := range locked {
		paths = append(paths, p)
	}
	slices.Sort(paths)
	h := sha256.New()
	for _, p := range paths {
		l := locked[p]
		h.Write([]byte(p + "\x00" + l.Stage + "\x00" + l.BlobSHA + "\x00"))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func modeName(m project.TaskDiffMode) string {
	switch m {
	case project.DiffStat:
		return "stat"
	case project.DiffPath:
		return "path"
	default:
		return "full"
	}
}

func (tg diffTarget) cacheKey(mode project.TaskDiffMode, path string) string {
	if tg.snap != nil {
		return strings.Join([]string{tg.pid, modeName(mode), "snap:" + tg.snap.ID, path, tg.lockSig}, "|")
	}
	return strings.Join([]string{tg.pid, modeName(mode), tg.refs.Base, tg.refs.Head, tg.from, path, tg.lockSig}, "|")
}

// The snapshot's id and time: a run that sends the same commits again moves the stored row to its
// own end (project.SaveDiffSnapshot), so the id alone would answer 304 with the older time.
func (tg diffTarget) snapshotSig() string {
	if tg.snap == nil {
		return ""
	}
	return tg.snap.ID + "@" + tg.snap.CreatedAt.UTC().Format(time.RFC3339Nano)
}

// Every input of the response goes in: the locale because error text is localized, and mayEdit
// because an on-machine notice links the setting only for those who may.
func diffETag(targets, mineTargets []diffTarget, mine *task.Approval, mode project.TaskDiffMode,
	path, locale string, mayEdit bool) string {
	h := sha256.New()
	write := func(parts ...string) {
		h.Write([]byte(strings.Join(parts, ":") + "\n"))
	}
	for i := range targets {
		tg := &targets[i]
		errCode := ""
		if tg.err != nil {
			errCode = diffErrorKey(tg.err)
		}
		write(tg.pid, tg.refs.Base, tg.refs.Head, tg.from, strconv.FormatBool(tg.fromMissing), tg.lockSig, errCode,
			tg.snapshotSig(), tg.latest, strconv.FormatBool(tg.fromUnavailable), tg.runnerName)
	}
	if mine != nil {
		write("mine", mine.ID)
		for i := range mineTargets {
			tg := &mineTargets[i]
			write(tg.pid, tg.refs.Base, tg.refs.Head, tg.from, tg.lockSig, tg.snapshotSig())
		}
	}
	write(modeName(mode), path, locale, strconv.FormatBool(mayEdit))
	return `W/"d1-` + hex.EncodeToString(h.Sum(nil))[:32] + `"`
}

func (s *Server) computeDiffs(ctx context.Context, t *task.Task, targets []diffTarget, mode project.TaskDiffMode,
	path string) ([]any, error) {
	cache := s.taskDiffs()
	out, keys, missing := cachedDiffs(cache, targets, mode, path)
	if !missing {
		return out, nil
	}
	return cache.compute(ctx, strings.Join(keys, "\n"), func(runCtx context.Context) ([]any, error) {
		return s.readDiffs(runCtx, cache, t.SandboxRootID(), targets, mode, path), nil
	})
}

func cachedDiffs(cache *taskDiffCache, targets []diffTarget, mode project.TaskDiffMode, path string) (out []any, keys []string, missing bool) {
	out = make([]any, len(targets))
	keys = make([]string, 0, len(targets))
	for i := range targets {
		tg := &targets[i]
		if tg.err != nil {
			out[i] = tg.err
			continue
		}
		key := tg.cacheKey(mode, path)
		keys = append(keys, key)
		if d, ok := cache.get(key); ok {
			out[i] = d
			continue
		}
		missing = true
	}
	return out, keys, missing
}

func (s *Server) readDiffs(ctx context.Context, cache *taskDiffCache, root string, targets []diffTarget,
	mode project.TaskDiffMode, path string) []any {
	out := make([]any, len(targets))
	var budget *project.DiffBudget
	if mode == project.DiffFull {
		budget = project.NewDiffBudget()
	}
	for i := range targets {
		tg := &targets[i]
		if tg.err != nil {
			out[i] = tg.err
			continue
		}
		key := tg.cacheKey(mode, path)
		if mode != project.DiffFull {
			if d, ok := cache.get(key); ok {
				out[i] = d
				continue
			}
		}
		opts := project.TaskDiffOpts{Mode: mode, From: tg.from, Path: path, Locked: tg.locked, Budget: budget}
		var d project.TaskDiff
		var err error
		if tg.snap != nil {
			d, err = s.snapshotDiff(ctx, tg, opts)
		} else {
			d, err = s.projectStore.TaskDiff(ctx, tg.pid, root, tg.refs, opts)
		}
		if err != nil {
			out[i] = err
			continue
		}
		cache.put(key, d)
		out[i] = d
	}
	return out
}

func (s *Server) snapshotDiff(ctx context.Context, tg *diffTarget, opts project.TaskDiffOpts) (project.TaskDiff, error) {
	snap, err := s.projectStore.DiffSnapshotPayload(ctx, tg.snap.ID)
	if err != nil {
		return project.TaskDiff{}, err
	}
	d := snap.TaskDiff(opts)
	if d.BaseBranch == "" {
		d.BaseBranch = tg.proj.DefaultBranch
	}
	return d, nil
}

func diffErrorKey(err error) string {
	if errors.Is(err, project.ErrCodeOnRunner) {
		return "api.diff.errors.code_on_runner"
	}
	switch code := apperr.Code(err); code {
	case "api.diff.errors.snapshots_off", "api.diff.errors.snapshot_pending", "api.diff.errors.runner_outdated":
		return code
	case "project.errors.branch_not_found":
		return "api.diff.errors.branch_missing"
	case "project.errors.no_default_commit":
		return "api.diff.errors.no_default_commit"
	case "project.errors.not_found", "project.errors.on_runner", "project.errors.clone_pending",
		"project.errors.clone_failed", "project.errors.clone_missing":
		return "api.diff.errors.repo_missing"
	}
	return "api.diff.errors.git_failed"
}

func (s *Server) diffView(r *http.Request, t *task.Task, tg *diffTarget, from *task.Approval, res any,
	mode project.TaskDiffMode) diffProjectView {
	root := t.SandboxRootID()
	v := diffProjectView{
		ProjectID:   tg.pid,
		Head:        diffHeadView{Branch: project.TaskBranchName(root), SHA: tg.refs.Head},
		Base:        diffRefView{SHA: tg.refs.Base},
		FromMissing: tg.fromMissing,
		Files:       []diffFileStat{},
	}
	name := tg.pid
	if tg.proj != nil {
		name = tg.proj.Name
		v.Name = tg.proj.Name
		v.Base.Branch = tg.proj.DefaultBranch
		v.OnRunner = tg.proj.RunnerID != ""
	}
	if tg.onMachine {
		v.CanEditProject = mayEditProjects(r)
		v.Runner = tg.runnerName
		v.FromUnavailable = tg.fromUnavailable
		if tg.snap != nil {
			v.Snapshot = &diffSnapshotView{At: tg.snap.CreatedAt, Commit: tg.snap.HeadSHA, Latest: tg.latest}
		}
	}
	if tg.from != "" && from != nil {
		v.From = &diffFromView{ApprovalID: from.ID, SHA: tg.from}
	}
	switch d := res.(type) {
	case error:
		key := diffErrorKey(d)
		if key == "api.diff.errors.git_failed" {
			logx.Warn(d, "api.diff.log.git_failed", "task", t.ID, "project", name)
		}
		args := []any{"project", name}
		if key == "api.diff.errors.runner_outdated" {
			args = append(args, "runner", tg.runnerName)
		}
		body := apperr.BodyFor(r, apperr.New(key, args...))
		v.Error = &body
	case project.TaskDiff:
		v.FromRebased = d.FromRebased
		v.Commits, v.Added, v.Deleted = d.Commits, d.Added, d.Deleted
		if !d.HeadAt.IsZero() {
			at := d.HeadAt
			v.Head.At = &at
		}
		if mode == project.DiffStat {
			files := make([]diffFileStat, 0, len(d.Files))
			for i := range d.Files {
				f := &d.Files[i]
				files = append(files, diffFileStat{
					Path: f.Path, Status: f.Status, Added: f.Added, Deleted: f.Deleted, Blob: f.Blob,
					Binary: f.Binary, OldSize: f.OldSize, NewSize: f.NewSize, Generated: f.Generated,
					Locked: f.Locked, LockedStage: f.LockedStage, LockedChanged: f.LockedChanged,
				})
			}
			v.Files = files
		} else {
			v.Truncated = d.Truncated
			v.Files = d.Files
		}
	}
	return v
}

package api

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const maxDiffUpload = project.MaxDiffSnapshotBytes

func (s *Server) handleRunnerDiff(w http.ResponseWriter, r *http.Request) {
	j, err := s.runnerStore.Held(r.Context(), callingRunner(r).ID, r.PathValue("id"))
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	snap, err := project.DecodeDiffSnapshot(http.MaxBytesReader(w, r.Body, maxDiffUpload))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, err)
		return
	}
	meta, err := s.checkRunnerDiff(r.Context(), j, &snap)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	if _, err := s.projectStore.SaveDiffSnapshot(r.Context(), meta, snap); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) checkRunnerDiff(ctx context.Context, j *runner.Job, snap *project.DiffSnapshot) (project.DiffSnapshotMeta, error) {
	i := slices.IndexFunc(j.Spec.Projects, func(p runner.JobProject) bool { return p.ID == snap.ProjectID })
	if i < 0 || !j.Spec.Projects[i].DiffSnapshot {
		return project.DiffSnapshotMeta{}, apperr.Forbidden("api.runners.errors.diff_not_asked", "project", snap.ProjectID)
	}
	jp := j.Spec.Projects[i]
	if snap.Branch != jp.Branch || snap.From != "" && !slices.Contains(jp.DiffFrom, snap.From) {
		return project.DiffSnapshotMeta{}, apperr.Invalid("api.runners.errors.diff_wrong_range", "project", jp.Name)
	}
	proj, err := s.projectStore.Get(ctx, jp.ID)
	if err != nil {
		return project.DiffSnapshotMeta{}, err
	}
	if proj.WorkspaceID != j.WorkspaceID || !proj.SnapshotsChanges() {
		return project.DiffSnapshotMeta{}, apperr.Forbidden("api.runners.errors.diff_off", "project", proj.Name)
	}
	t, err := s.taskStore.GetRow(ctx, j.TaskID)
	if err != nil {
		return project.DiffSnapshotMeta{}, err
	}
	root := t.SandboxRootID()
	if jp.Branch != project.TaskBranchName(root) {
		return project.DiffSnapshotMeta{}, apperr.Invalid("api.runners.errors.diff_wrong_range", "project", jp.Name)
	}
	snap.BaseBranch = proj.DefaultBranch
	return project.DiffSnapshotMeta{WorkspaceID: j.WorkspaceID, TaskID: root, JobID: j.ID,
		InstanceID: j.InstanceID, CreatedAt: time.Now().UTC()}, nil
}

func (s *Server) approvalDiffFroms(ctx context.Context, t *task.Task) map[string][]string {
	ids := []string{t.ID}
	if root := t.SandboxRootID(); root != t.ID {
		ids = append(ids, root)
	}
	var all []task.Approval
	for _, id := range ids {
		list, err := s.taskStore.ListApprovals(ctx, id)
		if err != nil {
			return nil
		}
		all = append(all, list...)
	}
	slices.SortStableFunc(all, func(a, b task.Approval) int {
		switch {
		case a.DecidedAt == nil || b.DecidedAt == nil:
			return 0
		case a.DecidedAt.After(*b.DecidedAt):
			return -1
		case b.DecidedAt.After(*a.DecidedAt):
			return 1
		}
		return 0
	})
	out := map[string][]string{}
	for i := range all {
		a := &all[i]
		if a.Status != task.ApprovalApproved || a.ApprovedAtRef == "" {
			continue
		}
		for pid, sha := range parseApprovalRef(a.ApprovedAtRef) {
			if len(out[pid]) < runner.MaxDiffFrom && !slices.Contains(out[pid], sha) && project.Commitish(sha) {
				out[pid] = append(out[pid], sha)
			}
		}
	}
	return out
}

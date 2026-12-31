package task

import (
	"context"
	"path/filepath"

	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func ReadOnlyCode(ctx context.Context, t *Task, projects *project.Store) map[string]types.CodeView {
	out := map[string]types.CodeView{}
	if projects == nil {
		return out
	}
	for _, projectID := range t.ProjectIDs {
		proj, err := projects.Get(ctx, projectID)
		if err != nil || proj == nil || proj.Path == "" || proj.CodeOnRunner() {
			continue
		}
		view := types.CodeView{Path: proj.Path}
		if wt := t.WorktreePaths[projectID]; wt != "" {
			view = types.CodeView{Path: wt, Branch: t.BranchName}
		}
		out[filepath.Base(proj.Path)] = view
	}
	return out
}

type CodeSource struct {
	Project *project.Project
	Name    string
	Branch  string
}

func (c CodeSource) OnMachine() bool { return c.Project.RunsOnRunner() }

func CodeSources(ctx context.Context, t *Task, projects *project.Store, readOnly bool) ([]CodeSource, error) {
	branch := project.TaskBranchName(t.SandboxRootID())
	out := make([]CodeSource, 0, len(t.ProjectIDs))
	for _, id := range t.ProjectIDs {
		p, err := projects.ForTask(ctx, id, t.ID)
		if err != nil {
			return nil, err
		}
		src := CodeSource{Project: p, Name: filepath.Base(p.Path), Branch: branch}
		if !src.OnMachine() && t.WorktreePaths[id] == "" {
			if !readOnly {
				continue
			}
			src.Branch = ""
		}
		out = append(out, src)
	}
	return out, nil
}

func (t *Task) BranchAt(path string) string {
	for _, wt := range t.WorktreePaths {
		if wt != "" && wt == path {
			return t.BranchName
		}
	}
	return ""
}

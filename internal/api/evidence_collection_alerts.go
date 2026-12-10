package api

import (
	"context"
	"net/url"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/automation"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// collectionAlert opens a task when a collection with on_fail=task fails on an environment, or notes
// the failure on the task it opened before while that task is still open. App-unavailable runs are
// not_run, not fail, so they never open one.
func (s *Server) collectionAlert(ctx context.Context, b *evidence.Batch) {
	if b.Failed == 0 || s.taskStore == nil || s.boards == nil {
		return
	}
	col, err := s.evidenceStore.GetCollection(ctx, b.WorkspaceID, b.CollectionID)
	if err != nil || col.OnFail != evidence.OnFailTask {
		return
	}
	keys, err := s.evidenceStore.FailedKeysOf(ctx, b)
	if err != nil {
		logx.Warn(err, "api.evidence.log.alert_failed", "batch", b.ID)
		return
	}
	env := b.EnvironmentLabel
	links := make([]string, 0, len(keys))
	for _, k := range keys {
		links = append(links, "- ["+k+"](/tests/?project="+url.QueryEscape(col.ProjectID)+"#case-"+url.QueryEscape(k)+")")
	}
	list := strings.Join(links, "\n")
	if prev := s.evidenceStore.CollectionAlert(ctx, col.ID, b.EnvironmentID); prev != "" {
		if t, gerr := s.taskStore.GetRow(ctx, prev); gerr == nil && t != nil {
			if info, _ := s.stagesFor(t).Get(t.Stage); !info.Terminal {
				_, err = s.taskStore.AddNote(ctx, t.ID, "", task.SourceSystem, "octopus",
					task.NoteOf("api.evidence.comments.collection_failed_again", "collection", col.Name, "env", env,
						"failed", b.Failed, "total", b.Total, "cases", list, "batch", b.ID))
				logx.Warn(err, "api.evidence.log.alert_failed", "batch", b.ID)
				return
			}
		}
	}
	var projects []string
	if col.ProjectID != "" {
		projects = []string{col.ProjectID}
	}
	id, _, err := (&automationTasks{s}).createTask(ctx, automation.NewTask{
		WorkspaceID: b.WorkspaceID,
		BoardID:     s.boards.DefaultBoardIDFor(b.WorkspaceID),
		Title:       i18n.Text("api.evidence.tasks.collection_failed_title", "collection", col.Name, "env", env),
		Body: i18n.Text("api.evidence.tasks.collection_failed_body", "collection", col.Name, "env", env,
			"failed", b.Failed, "total", b.Total, "cases", list, "batch", b.ID),
		ProjectIDs: projects,
		Tags:       []string{"tests"},
	})
	if err != nil {
		logx.Warn(err, "api.evidence.log.alert_failed", "batch", b.ID)
		return
	}
	logx.Warn(s.evidenceStore.SetCollectionAlert(ctx, col.ID, b.EnvironmentID, id), "api.evidence.log.alert_failed", "batch", b.ID)
}

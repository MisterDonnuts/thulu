package api

import (
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// The stage agent files its verdict as JSON for its current run (octopus-api's verdict_submit). It
// lands as the same stage_verdict report a pod's upload of verdict.md does, so the post-run reads it
// the same way; what differs is that a malformed verdict is refused here, while the run can still
// fix it, instead of blocking the task after the run ended.
func (s *Server) handleSubmitStageVerdict(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	t, ok := s.taskForCaller(w, r, id)
	if !ok {
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	if !author.Agent || author.IsAuditor() {
		writeErrKey(w, r, http.StatusForbidden, "api.tasks.errors.stage_verdict_agent_only")
		return
	}
	// The run the key was minted for must be the stage's current run: a verdict for an older run
	// of the stage, or from a run of another stage, would decide a run it did not see.
	scope := auth.APIKeyRunScope(r.Context())
	if scope.TaskID != t.ID || scope.Stage != string(t.Stage) ||
		!task.IsStageInstanceFor(t.CurrentInstance, t.ID, scope.Stage) ||
		(scope.Instance != "" && scope.Instance != t.CurrentInstance) {
		writeErrKey(w, r, http.StatusBadRequest, "api.tasks.errors.verdict_not_current_run", "stage", t.Stage)
		return
	}
	reg := s.briefBoard(t)
	if info, _ := reg.Get(t.Stage); !info.AgentVerdict {
		writeErrKey(w, r, http.StatusBadRequest, "api.tasks.errors.verdict_stage_takes_none", "stage", t.Stage)
		return
	}
	var in task.StageVerdictInput
	if !decodeBody(w, r, &in) {
		return
	}
	if problems := in.Check(reg, t.Stage); len(problems) > 0 {
		locale := i18n.RequestLocale(r)
		lines := make([]string, len(problems))
		for i, p := range problems {
			lines[i] = "- " + p.Render(locale)
		}
		writeErrKey(w, r, http.StatusBadRequest, "api.tasks.errors.verdict_invalid", "problems", strings.Join(lines, "\n"))
		return
	}
	md, err := in.Markdown()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	if len(md) > maxReportBody {
		writeErrKey(w, r, http.StatusRequestEntityTooLarge, "api.tasks.errors.feedback_too_large", "max", maxReportBody)
		return
	}
	rep, err := s.taskStore.AddReport(r.Context(), id, task.SourceAgent, author.Name, task.ReportKindStageVerdict,
		"", md, t.CurrentInstance)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"report": rep, "verdict": task.VerdictMetaOf(md)})
}

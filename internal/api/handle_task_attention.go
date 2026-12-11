package api

import (
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type taskDetail struct {
	*task.Task
	Attention         *task.Attention         `json:"attention"`
	UpcomingApprovals []task.UpcomingApproval `json:"upcoming_approvals"`
	Waiting           task.Waiting            `json:"waiting"`
}

func (s *Server) taskWithAttention(r *http.Request, t *task.Task) taskDetail {
	out := taskDetail{Task: t, UpcomingApprovals: []task.UpcomingApproval{},
		Waiting: task.Waiting{Approvals: []string{}, Questions: []string{}}}
	if s.taskDispatcher == nil {
		return out
	}
	att, upcoming := s.taskDispatcher.Attention(r.Context(), t)
	out.Attention = att
	out.Waiting = s.taskDispatcher.WaitingFor(t)
	if upcoming != nil {
		out.UpcomingApprovals = upcoming
	}
	return out
}

func waiverByPerson(w http.ResponseWriter, r *http.Request, author string) bool {
	return personOnly(w, r, author, "api.tasks.errors.waive_person_only")
}

func personOnly(w http.ResponseWriter, r *http.Request, author, key string) bool {
	if auth.APIKeyRunScope(r.Context()).IsRun() || author == "" || strings.HasPrefix(author, "agent:") {
		writeErrKey(w, r, http.StatusForbidden, key)
		return false
	}
	return true
}

func signedInPersonOnly(w http.ResponseWriter, r *http.Request, author, key string) bool {
	if auth.IsAPIKeyAuthed(r.Context()) {
		writeErrKey(w, r, http.StatusForbidden, key)
		return false
	}
	return personOnly(w, r, author, key)
}

func (s *Server) handleWaiveTestCases(w http.ResponseWriter, r *http.Request) {
	t, author, ok := s.testCaseWriteFor(w, r)
	if !ok || !waiverByPerson(w, r, author) {
		return
	}
	var body struct {
		Cases  []string `json:"cases"`
		Reason string   `json:"reason"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if s.taskDispatcher == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.server.errors.dispatcher_unavailable")
		return
	}
	// Read before the waiver: settling the cases or moving the task on resolves the stop the
	// decision answers.
	stop := s.openStop(r.Context(), t.ID)
	res, err := s.taskDispatcher.WaiveTestCases(r.Context(), t, body.Cases, author, body.Reason)
	if err != nil {
		writeTestCaseErr(w, r, err)
		return
	}
	if a, authErr := auth.AuthorFromRequest(r); authErr == nil {
		s.postDecision(r.Context(), t.ID, stop, a, strings.TrimSpace(body.Reason), task.CommentMeta{
			Action: task.DecisionWaive, FromStage: t.Stage, ToStage: res.Stage, Cases: res.Cases,
		})
	}
	writeJSON(w, http.StatusOK, res)
}

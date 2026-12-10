package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

// A delegated chat administers boards and decides for its person, but the writes below wait for
// that person's "Confirmar" in the chat (holdForConfirmation). Confirming replays the request with
// the person's session, so the handler sees the person as author and the person-only checks pass.

const boardTypesRoute = "/boards/{id}/types"

// What personOnlyWrite refuses every other run, plus the two Testing decisions their handlers keep
// to a signed-in person. A task's conversation and project uploads stay refused.
var heldDecisionRoutes = map[string]bool{
	"/tasks/{id}/approvals/{aid}/decide":     true,
	"/tasks/{id}/approvals/{aid}":            true,
	"/tasks/{id}/flags/{flagId}":             true,
	"/tasks/{id}/questions/{qid}/answer":     true,
	"/tasks/{id}/questions/{qid}/cancel":     true,
	"/tasks/{id}/threads/{threadId}/apply":   true,
	"/tasks/{id}/threads/{threadId}/resolve": true,
	"/tasks/{id}/merge":                      true,
	"/tasks/{id}/criteria/approve":           true,
	"/tasks/{id}/test-cases/waive":           true,
}

// heldFlowsWrite covers deletes that drop a board, a column or an automation, and every write to an
// agent definition: those change what runs on every task. method is never a read.
func heldFlowsWrite(method, route string) bool {
	switch {
	case method == http.MethodDelete && (route == "/boards/{id}" || route == "/stages/{id}" || route == "/automations/{id}"):
		return true
	case route == "/types" || strings.HasPrefix(route, "/types/"):
		return true
	}
	return false
}

// boardTypesHeld holds a change of a board's task types only when it moves tasks to another type or
// column. It reads the body and puts it back for the handler or holdAction.
func (s *Server) boardTypesHeld(w http.ResponseWriter, r *http.Request) (held, ok bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHeldBody))
	if err != nil {
		writeErrKey(w, r, http.StatusRequestEntityTooLarge, "api.chats.errors.held_body_too_large")
		return false, false
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	return s.boardTypesMoves(r, body) > 0, true
}

// boardTypesMoves counts the tasks PUT /boards/{id}/types would move. It answers 0 when the request
// moves none, or when the handler will refuse it anyway (unknown board, bad body, a removed type
// that holds tasks with no ?move_to).
func (s *Server) boardTypesMoves(r *http.Request, body []byte) int {
	id := r.PathValue("id")
	if s.boards == nil || s.taskStore == nil || !s.boardVisibleToCaller(r, id) {
		return 0
	}
	var req SetBoardTypesRequest
	if json.Unmarshal(body, &req) != nil {
		return 0
	}
	plan, _, _, ok := s.planTypeRelocations(id, req.Types, r)
	if !ok {
		return 0
	}
	n := 0
	for i := range plan {
		n += len(plan[i].tasks)
	}
	return n
}

func (s *Server) describeHeldFlows(w http.ResponseWriter, r *http.Request, route string, body []byte) (string, bool) {
	switch route {
	case "/boards/{id}":
		b, ok := s.boardForCaller(w, r, r.PathValue("id"))
		if !ok {
			return "", false
		}
		return i18n.Text("api.chats.labels.held_delete_board", "board", b.Label), true
	case boardTypesRoute:
		b, ok := s.boardForCaller(w, r, r.PathValue("id"))
		if !ok {
			return "", false
		}
		return i18n.Text("api.chats.labels.held_board_types", "board", b.Label, "count", s.boardTypesMoves(r, body)), true
	case "/stages/{id}":
		return s.describeHeldStageDelete(w, r)
	case "/automations/{id}":
		if !s.automationsAvailable(w, r) {
			return "", false
		}
		a, ok := s.automationForCaller(w, r)
		if !ok {
			return "", false
		}
		return i18n.Text("api.chats.labels.held_delete_automation", "name", a.Name), true
	}
	return describeHeldAgent(w, r, route, body)
}

func (s *Server) describeHeldStageDelete(w http.ResponseWriter, r *http.Request) (string, bool) {
	if !s.stageAdminOK(w, r) {
		return "", false
	}
	boardID, ok := s.boardParam(w, r)
	if !ok {
		return "", false
	}
	id := types.Stage(r.PathValue("id"))
	board := s.boards.Board(boardID).List()
	idx, found := lookupStage(board, id)
	if !found {
		writeErrKey(w, r, http.StatusNotFound, "api.stages.errors.stage_not_on_board", "stage", id, "board", boardID)
		return "", false
	}
	label := stagepkg.LocalizeSeeded([]types.StageInfo{board[idx]}, i18n.FromContext(r.Context()))[0].Label
	b, _ := s.boardInfo(boardID)
	return i18n.Text("api.chats.labels.held_delete_stage", "stage", label, "board", b.Label), true
}

func describeHeldAgent(w http.ResponseWriter, r *http.Request, route string, body []byte) (string, bool) {
	agent := r.PathValue("name")
	switch route {
	case "/types":
		var in struct {
			Name string `json:"name"`
		}
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		in.Name = strings.TrimSpace(in.Name)
		if in.Name == "" || strings.ContainsAny(in.Name, "/\\ ") {
			writeErrKey(w, r, http.StatusBadRequest, "api.agents.errors.invalid_agent_name")
			return "", false
		}
		return i18n.Text("api.chats.labels.held_agent_create", "agent", in.Name), true
	case "/types/{name}":
		return i18n.Text("api.chats.labels.held_agent_delete", "agent", agent), true
	case "/types/{name}/files/{path...}":
		if r.Method == http.MethodDelete {
			return i18n.Text("api.chats.labels.held_agent_file_delete", "path", r.PathValue("path"), "agent", agent), true
		}
		return i18n.Text("api.chats.labels.held_agent_file_write", "path", r.PathValue("path"), "agent", agent), true
	case "/types/{name}/settings":
		return i18n.Text("api.chats.labels.held_agent_settings", "agent", agent), true
	case "/types/{name}/settings/prune-stages":
		return i18n.Text("api.chats.labels.held_agent_prune_stages", "agent", agent), true
	case "/types/{name}/revisions/{id}/restore":
		return i18n.Text("api.chats.labels.held_agent_restore_files", "revision", r.PathValue("id"), "agent", agent), true
	case "/types/{name}/definition-revisions/{id}/restore":
		return i18n.Text("api.chats.labels.held_agent_restore_definition", "revision", r.PathValue("id"), "agent", agent), true
	}
	return r.Method + " " + r.URL.Path, true
}

func (s *Server) describeHeldDecision(w http.ResponseWriter, r *http.Request, route string, t *task.Task, body []byte) (string, bool) {
	switch route {
	case "/tasks/{id}/approvals/{aid}/decide":
		return s.describeHeldApprovalDecision(w, r, t, body)
	case "/tasks/{id}/approvals/{aid}":
		a, ok := s.heldApproval(w, r, t, r.PathValue("aid"))
		if !ok {
			return "", false
		}
		return i18n.Text("api.chats.labels.held_approval_delete", "approval", a.Label, "title", t.Title), true
	case "/tasks/{id}/flags/{flagId}":
		return s.describeHeldFlag(w, r, t, body)
	case "/tasks/{id}/questions/{qid}/answer", "/tasks/{id}/questions/{qid}/cancel":
		q, err := s.taskStore.GetQuestion(r.Context(), t.ID, r.PathValue("qid"))
		if err != nil {
			writeError(w, r, apperr.Status(err), err)
			return "", false
		}
		if strings.HasSuffix(route, "/cancel") {
			return i18n.Text("api.chats.labels.held_question_cancel", "agent", q.Agent, "title", t.Title), true
		}
		return i18n.Text("api.chats.labels.held_question_answer", "agent", q.Agent, "title", t.Title), true
	case "/tasks/{id}/threads/{threadId}/apply", "/tasks/{id}/threads/{threadId}/resolve":
		return s.describeHeldThread(w, r, route, t, body)
	case "/tasks/{id}/merge":
		var in struct {
			Target string `json:"target"`
		}
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		if target := strings.TrimSpace(in.Target); target != "" {
			return i18n.Text("api.chats.labels.held_task_merge_into", "title", t.Title, "target", target), true
		}
		return i18n.Text("api.chats.labels.held_task_merge", "title", t.Title), true
	case "/tasks/{id}/criteria/approve":
		return i18n.Text("api.chats.labels.held_criteria_approve", "title", t.Title), true
	case "/tasks/{id}/test-cases/waive":
		var in struct {
			Cases  []string `json:"cases"`
			Reason string   `json:"reason"`
		}
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		if len(in.Cases) == 0 {
			writeError(w, r, http.StatusBadRequest, apperr.Wrap(task.ErrInvalid, "task.errors.test_case_waive_none"))
			return "", false
		}
		return i18n.Text("api.chats.labels.held_test_cases_waive",
			"cases", strings.Join(in.Cases, ", "), "title", t.Title, "reason", strings.TrimSpace(in.Reason)), true
	}
	return r.Method + " " + r.URL.Path, true
}

// heldApproval answers 404 for an approval of another task, like deleteTaskApproval.
func (s *Server) heldApproval(w http.ResponseWriter, r *http.Request, t *task.Task, aid string) (*task.Approval, bool) {
	a, err := s.taskStore.GetApproval(r.Context(), aid)
	if err != nil || a.TaskID != t.ID {
		writeErrKey(w, r, http.StatusNotFound, "task.approvals.errors.not_found")
		return nil, false
	}
	return a, true
}

func (s *Server) describeHeldApprovalDecision(w http.ResponseWriter, r *http.Request, t *task.Task, body []byte) (string, bool) {
	var in approvalDecision
	if err := decodeHeldBody(body, &in); err != nil {
		writeError(w, r, 0, err)
		return "", false
	}
	if !in.Decision.IsDecision() {
		writeErrKey(w, r, http.StatusBadRequest, "task.approvals.errors.bad_decision", "decision", in.Decision)
		return "", false
	}
	if in.Decision != task.ApprovalApproved && strings.TrimSpace(in.Note) == "" {
		writeErrKey(w, r, http.StatusBadRequest, "api.approvals.errors.note_required", "decision", in.Decision)
		return "", false
	}
	a, ok := s.heldApproval(w, r, t, r.PathValue("aid"))
	if !ok {
		return "", false
	}
	switch in.Decision {
	case task.ApprovalChangesRequested:
		return i18n.Text("api.chats.labels.held_approval_changes", "approval", a.Label, "title", t.Title), true
	case task.ApprovalWaived:
		return i18n.Text("api.chats.labels.held_approval_waive", "approval", a.Label, "title", t.Title), true
	case task.ApprovalApproved, task.ApprovalPending:
		// IsDecision turned pending down above.
	}
	return i18n.Text("api.chats.labels.held_approval_approve", "approval", a.Label, "title", t.Title), true
}

func (s *Server) describeHeldFlag(w http.ResponseWriter, r *http.Request, t *task.Task, body []byte) (string, bool) {
	a, ok := s.heldApproval(w, r, t, r.PathValue("flagId"))
	if !ok {
		return "", false
	}
	if r.Method == http.MethodDelete {
		return i18n.Text("api.chats.labels.held_approval_delete", "approval", a.Label, "title", t.Title), true
	}
	var p task.FlagPatch
	if err := decodeHeldBody(body, &p); err != nil {
		writeError(w, r, 0, err)
		return "", false
	}
	switch {
	case p.Status != nil && *p.Status == task.FlagApproved:
		return i18n.Text("api.chats.labels.held_approval_approve", "approval", a.Label, "title", t.Title), true
	case p.Status != nil && *p.Status == task.FlagRejected:
		return i18n.Text("api.chats.labels.held_flag_reject", "approval", a.Label, "title", t.Title), true
	}
	return i18n.Text("api.chats.labels.held_flag_update", "approval", a.Label, "title", t.Title), true
}

func (s *Server) describeHeldThread(w http.ResponseWriter, r *http.Request, route string, t *task.Task, body []byte) (string, bool) {
	if _, found := s.taskThread(r.Context(), t.ID, r.PathValue("threadId")); !found {
		writeErrKey(w, r, http.StatusNotFound, "api.threads.errors.no_such_thread")
		return "", false
	}
	if strings.HasSuffix(route, "/apply") {
		return i18n.Text("api.chats.labels.held_thread_apply", "title", t.Title), true
	}
	var in struct {
		Resolved *bool `json:"resolved"`
	}
	if err := decodeHeldBody(body, &in); err != nil {
		writeError(w, r, 0, err)
		return "", false
	}
	if in.Resolved == nil {
		writeErrKey(w, r, http.StatusBadRequest, "api.threads.errors.resolved_required")
		return "", false
	}
	if *in.Resolved {
		return i18n.Text("api.chats.labels.held_thread_resolve", "title", t.Title), true
	}
	return i18n.Text("api.chats.labels.held_thread_reopen", "title", t.Title), true
}

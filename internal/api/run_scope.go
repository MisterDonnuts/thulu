package api

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const errRunTaskScope = "api.scope.errors.run_task_scope"

func (s *Server) confineRunKey(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		scope := auth.APIKeyRunScope(r.Context())
		if !scope.IsRun() || s.runKeyMayProceed(w, r, scope) {
			next(w, r)
		}
	}
}

const assistantAnswerRoute = "/tasks/{id}/questions/{qid}/answer"

func assistantMayDecide(scope auth.RunScope, route string) bool {
	return scope.IsAssistant() && route == assistantAnswerRoute
}

func personOnlyWrite(route string) string {
	switch {
	case strings.HasPrefix(route, "/tasks/{id}/flags/{flagId}"),
		strings.HasPrefix(route, "/tasks/{id}/approvals/{aid}"):
		return "api.scope.errors.run_flag_decision"
	case strings.HasPrefix(route, "/tasks/{id}/threads/"):
		return "api.scope.errors.run_thread_decision"
	case strings.HasPrefix(route, "/tasks/{id}/questions/{qid}"):
		return "api.scope.errors.run_question_decision"
	case route == "/tasks/{id}/converse" || strings.HasPrefix(route, "/tasks/{id}/conversation/"):
		return "api.scope.errors.run_conversation"
	case route == "/tasks/{id}/merge", route == "/projects/upload", route == "/projects/{id}/upload":
		return "api.scope.errors.run_merge"
	case strings.HasPrefix(route, "/projects/{id}/knowledge"):
		return "api.scope.errors.run_knowledge_write"
	case strings.HasPrefix(route, "/learning/"):
		return "api.scope.errors.run_learning_decision"
	case heldGithubTool(route) != "":
		return "api.scope.errors.run_github_confirmation"
	}
	return ""
}

func runWriteRefusal(r *http.Request, scope auth.RunScope, route string) string {
	if isReadMethod(r.Method) {
		return ""
	}
	if refusal := personOnlyWrite(route); refusal != "" && !assistantMayDecide(scope, route) {
		return refusal
	}
	if assistantWriteRefused(r, scope) {
		return "api.scope.errors.run_catalog_scope"
	}
	return ""
}

func (s *Server) runKeyMayProceed(w http.ResponseWriter, r *http.Request, scope auth.RunScope) bool {
	_, route, _ := strings.Cut(r.Pattern, " ")
	read := isReadMethod(r.Method)
	if refusal := runWriteRefusal(r, scope, route); refusal != "" {
		writeErrKey(w, r, http.StatusForbidden, refusal)
		return false
	}
	switch {
	case route == "/tasks/batch-move":
		return s.runMayMoveBatch(w, r, scope)

	case route == "/tasks/{id}/deploy-watches", route == "/tasks/{id}/deploy-watches/{watchId}":
		return s.runMayUseDeployWatches(w, r, scope)

	case route == "/tasks/{id}/session-snapshot", route == "/tasks/{id}/conversation-transcript":
		return s.requireRunOwnSession(w, r, scope, read)

	case strings.HasPrefix(route, "/tasks/{id}"):
		if read {
			return true
		}
		return s.requireRunTaskAccess(w, r, scope, r.PathValue("id"))

	case route == "/task-attachments/{attachmentId}":
		if read {
			return true
		}
		a, err := s.taskStore.GetAttachment(r.Context(), r.PathValue("attachmentId"))
		if err != nil || a == nil {
			return true
		}
		return s.requireRunTaskAccess(w, r, scope, a.TaskID)

	case route == "/chats" && !read:
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_cannot_open_chats")
		return false

	case strings.HasPrefix(route, "/chats/{id}"):
		return runMayUseOwnChat(w, r, scope, read)

	case strings.HasPrefix(route, "/evidence/") && !read:
		return s.runMayWriteEvidence(w, r, scope, route)

	case strings.HasPrefix(route, "/usage/sessions/{id}/"),
		strings.HasPrefix(route, "/agents/{id}/logs"),
		strings.HasPrefix(route, "/agents/{id}/files"):
		if s.runMayReadRun(r.Context(), scope, r.PathValue("id")) {
			return true
		}
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_transcripts_scope")
		return false
	}
	return true
}

func runMayUseOwnChat(w http.ResponseWriter, r *http.Request, scope auth.RunScope, read bool) bool {
	if scope.ChatID == "" || r.PathValue("id") != scope.ChatID {
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_own_chat_only")
		return false
	}
	if !read {
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_chat_read_only")
		return false
	}
	return true
}

func (s *Server) runMayWriteEvidence(w http.ResponseWriter, r *http.Request, scope auth.RunScope, route string) bool {
	switch {
	case strings.HasPrefix(route, "/evidence/jobs/{batch}/"):
		if scope.Agent == evidence.RunnerAgentPrefix+r.PathValue("batch") {
			return true
		}
	case route == "/evidence/recording/take", route == "/evidence/recording/decide":
		if scope.ChatID != "" {
			return true
		}
	case route == "/evidence/environments/{id}/run":
		if s.runNamesTool(r.Context(), scope, octopusAPIServer, toolEvidenceBatchRun) {
			return true
		}
	}
	writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_evidence_scope")
	return false
}

func (s *Server) runMayMoveBatch(w http.ResponseWriter, r *http.Request, scope auth.RunScope) bool {
	if !s.runNamesTool(r.Context(), scope, octopusAPIServer, toolTasksMoveBatch) {
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_tool_not_named",
			"tool", toolTasksMoveBatch, "server", octopusAPIServer)
		return false
	}
	return true
}

func (s *Server) runMayUseDeployWatches(w http.ResponseWriter, r *http.Request, scope auth.RunScope) bool {
	tool := toolDeployWatchList
	switch r.Method {
	case http.MethodPut:
		tool = toolDeployWatchSet
	case http.MethodDelete:
		tool = toolDeployWatchDelete
	}
	if !s.runNamesTool(r.Context(), scope, octopusAPIServer, tool) {
		writeErrKey(w, r, http.StatusForbidden, "api.scope.errors.run_tool_not_named", "tool", tool, "server", octopusAPIServer)
		return false
	}
	if scope.TaskID == "" || r.PathValue("id") != scope.TaskID {
		writeErrKey(w, r, http.StatusForbidden, errRunTaskScope)
		return false
	}
	return true
}

func (s *Server) runOwnBoard(ctx context.Context, scope auth.RunScope) string {
	if !scope.IsRun() || scope.TaskID == "" || s.taskStore == nil {
		return ""
	}
	own, err := s.taskStore.GetRow(ctx, scope.TaskID)
	if err != nil || own == nil {
		return ""
	}
	return own.BoardID
}

const (
	octopusAPIServer     = "octopus-api"
	toolTasksMoveBatch   = "tasks_move_batch"
	toolEvidenceBatchRun = "evidence_batch_run"

	toolDeployWatchSet    = "deploy_watch_set"
	toolDeployWatchList   = "deploy_watch_list"
	toolDeployWatchDelete = "deploy_watch_delete"
)

func (s *Server) runNamesTool(ctx context.Context, scope auth.RunScope, server, tool string) bool {
	entry, _, ok := s.mcpProxyGrant(ctx, scope, auth.APIKeyWorkspace(ctx), server)
	return ok && slices.Contains(entry.Tools, tool)
}

func isReadMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

func (s *Server) requireRunTaskAccess(w http.ResponseWriter, r *http.Request, scope auth.RunScope, taskID string) bool {
	if s.taskStore == nil || taskID == "" {
		return true
	}
	target, err := s.taskStore.GetRow(r.Context(), taskID)
	if err != nil || target == nil {
		return true
	}
	if wid, unrestricted := s.callerWorkspace(r); !workspaceVisible(target.WorkspaceID, wid, unrestricted) {
		return true
	}
	if s.runAnswersFor(r.Context(), scope, target) {
		return true
	}
	writeErrKey(w, r, http.StatusForbidden, errRunTaskScope)
	return false
}

func (s *Server) requireRunOwnSession(w http.ResponseWriter, r *http.Request, scope auth.RunScope, read bool) bool {
	id := r.PathValue("id")
	agent := r.URL.Query().Get("agent")
	if read && scope.Delegated() && s.taskStore != nil {
		if t, err := s.taskStore.GetRow(r.Context(), id); err == nil && s.runAnswersFor(r.Context(), scope, t) {
			return true
		}
	}
	if scope.ChatID == "" && scope.Agent != "" && scope.TaskID != "" && (agent == "" || agent == scope.Agent) {
		if scope.TaskID == id {
			return true
		}
		if read && s.taskStore != nil {
			if t, err := s.taskStore.GetRow(r.Context(), id); err == nil && t != nil && t.SandboxRootID() == scope.TaskID {
				return true
			}
		}
	}
	writeErrKey(w, r, http.StatusForbidden, "api.sessions.errors.run_session_scope")
	return false
}

func (s *Server) runAnswersFor(ctx context.Context, scope auth.RunScope, target *task.Task) bool {
	if target == nil {
		return false
	}
	if scope.Delegated() {
		return target.WorkspaceID != "" && target.WorkspaceID == auth.APIKeyWorkspace(ctx)
	}
	if scope.TaskID == "" {
		return false
	}
	if target.ID == scope.TaskID || target.ParentID == scope.TaskID || target.OriginTaskID == scope.TaskID {
		return true
	}
	own, err := s.taskStore.GetRow(ctx, scope.TaskID)
	if err != nil || own == nil {
		return false
	}
	return sandboxOwnerID(own) == sandboxOwnerID(target)
}

func (s *Server) runMayReadRun(ctx context.Context, scope auth.RunScope, id string) bool {
	taskID := s.runTaskID(ctx, id)
	if taskID == "" || s.taskStore == nil {
		return false
	}
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil || t == nil {
		return false
	}
	return s.runAnswersFor(ctx, scope, t)
}

func (s *Server) runTaskID(ctx context.Context, id string) string {
	if id == "" {
		return ""
	}
	if s.usageStore != nil {
		if sess := s.usageStore.Get(ctx, id); sess != nil && sess.TaskID != "" {
			return sess.TaskID
		}
	}
	ctx, cancel := context.WithTimeout(ctx, runWorkspaceLookup)
	defer cancel()
	if s.kube != nil {
		if p, ok := s.kube.FindPod(ctx, id); ok {
			return p.TaskID
		}
		return ""
	}
	if s.registry == nil {
		return ""
	}
	if a, err := s.registry.Get(id); err == nil && a != nil {
		return a.TaskID
	}
	return ""
}

func runOriginTask(r *http.Request) string {
	if scope := auth.APIKeyRunScope(r.Context()); scope.IsRun() {
		return scope.TaskID
	}
	return ""
}

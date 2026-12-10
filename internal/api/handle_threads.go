package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

// Applying and resolving threads are people's calls: runKeyMayProceed keeps agent runs off these
// routes.

func applyThreadMessage(ctx context.Context, th task.Thread, note string) string {
	return threadMessage(ctx, "api.threads.prompts.apply_intro", th, note)
}

// The message a reply that resumes the stage hands the agent: the reply is the person's call.
func resumeThreadMessage(ctx context.Context, th task.Thread) string {
	return threadMessage(ctx, "api.threads.prompts.resume_intro", th, "")
}

func threadMessage(ctx context.Context, introKey string, th task.Thread, note string) string {
	var b strings.Builder
	b.WriteString(i18n.TCtx(ctx, introKey, "thread", th.Title(threadTitleRunes)))
	if note = strings.TrimSpace(note); note != "" {
		b.WriteString(i18n.TCtx(ctx, "api.threads.prompts.apply_note", "note", note))
	}
	b.WriteString(i18n.TCtx(ctx, "api.threads.prompts.apply_transcript",
		"transcript", task.TranscriptIn(i18n.FromContext(ctx), th.Messages(), "", maxThreadTranscriptBytes)))
	return b.String()
}

const threadTitleRunes = 80

func (s *Server) handleApplyThread(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	t, ok := s.taskForCaller(w, r, id)
	if !ok {
		return
	}
	var body struct {
		Note string `json:"note"`
	}
	if !decodeOptionalBody(w, r, &body) {
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	ctx := context.WithoutCancel(r.Context())
	th, found := s.taskThread(ctx, t.ID, r.PathValue("threadId"))
	if !found {
		writeErrKey(w, r, http.StatusNotFound, "api.threads.errors.no_such_thread")
		return
	}
	if !s.threadAgentReachable(w, r, t) {
		return
	}
	res, err := s.sendThread(r, t, th, author, applyThreadMessage(ctx, th, body.Note))
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

// Answers 409 when the task has no agent session to hand a thread to.
func (s *Server) threadAgentReachable(w http.ResponseWriter, r *http.Request, t *task.Task) bool {
	_, gone, reachable := s.taskDispatcher.ConverseTarget(t)
	switch {
	case reachable:
		return true
	case gone != "":
		writeErrKey(w, r, http.StatusConflict, "api.threads.errors.agent_gone", "agent", gone)
	default:
		writeErrKey(w, r, http.StatusConflict, "api.threads.errors.no_session_yet")
	}
	return false
}

// Hands the thread to the task's agent and notes it in the thread, where the web reads that it went.
func (s *Server) sendThread(r *http.Request, t *task.Task, th task.Thread, author auth.Author, msg string) (task.ConverseResult, error) {
	ctx := context.WithoutCancel(r.Context())
	res, err := s.taskDispatcher.Converse(launchCtx(r.Context()), t, msg, author.Name, false)
	if err != nil {
		return res, err
	}
	_, err = s.taskStore.AddNote(ctx, t.ID, th.Root.ID, task.SourceSystem, "octopus",
		task.NoteOf(threadAppliedKey, "author", author.Name, "detail", res.Detail))
	logx.Warn(err, "api.threads.log.note_applied", "thread", th.Root.ID, "task", t.ID)
	logx.Warn(s.taskStore.RecordEvent(ctx, t.ID, task.EventThreadApplied, th.Root.ID, author.Label(),
		i18n.TCtx(ctx, "api.threads.timeline.applied", "title", th.Title(threadTitleRunes), "agent", res.Agent, "detail", res.Detail),
		map[string]string{"thread_id": th.Root.ID, "delivery": string(res.Delivery), "agent": res.Agent}),
		"api.threads.log.record_applied_event", "task", t.ID)
	return res, nil
}

// The note's key; the web hides "Send to" while it is the thread's last word. Keep in step with
// web/src/lib/threads.ts.
const threadAppliedKey = "api.threads.comments.applied"

func (s *Server) handleResolveThread(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	t, ok := s.taskForCaller(w, r, id)
	if !ok {
		return
	}
	var body struct {
		Resolved *bool `json:"resolved"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Resolved == nil {
		writeErrKey(w, r, http.StatusBadRequest, "api.threads.errors.resolved_required")
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	threadID := r.PathValue("threadId")
	err := s.taskStore.ResolveThread(r.Context(), t.ID, threadID, author.Label(), *body.Resolved)
	if errors.Is(err, task.ErrNoSuchThread) {
		writeErrKey(w, r, http.StatusNotFound, "api.threads.errors.no_such_thread")
		return
	}
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	th, _ := s.taskThread(r.Context(), t.ID, threadID)
	title := th.Title(threadTitleRunes)
	summary := i18n.TCtx(r.Context(), "api.threads.timeline.reopened", "who", author.Label(), "title", title)
	if *body.Resolved {
		summary = i18n.TCtx(r.Context(), "api.threads.timeline.resolved", "who", author.Label(), "title", title)
	}
	logx.Warn(s.taskStore.RecordEvent(r.Context(), t.ID, task.EventThreadResolved, threadID, author.Label(),
		summary, map[string]any{"thread_id": threadID, "resolved": *body.Resolved}),
		"api.threads.log.record_resolved_event", "task", t.ID)
	writeJSON(w, http.StatusOK, th.Root)
}

// Checked before the reply posts, so a refused resume leaves no reply behind.
func (s *Server) mayResumeFromReply(w http.ResponseWriter, r *http.Request, t *task.Task, src task.Source, parentID string) bool {
	if parentID == "" {
		writeErrKey(w, r, http.StatusBadRequest, "api.threads.errors.resume_needs_thread")
		return false
	}
	// Resuming a stage is a person's call, as applying a thread is.
	if src != task.SourceUser || s.taskDispatcher == nil {
		writeErrKey(w, r, http.StatusForbidden, "api.threads.errors.resume_people_only")
		return false
	}
	if _, found := s.taskThread(r.Context(), t.ID, parentID); !found {
		writeErrKey(w, r, http.StatusNotFound, "api.threads.errors.no_such_thread")
		return false
	}
	return s.threadAgentReachable(w, r, t)
}

// The reply already posted, so a failed hand-off still answers 201: the notice says what happened.
// The thread's agent gets the reply in its session, so only other agents the reply names launch.
func (s *Server) resumeFromReply(w http.ResponseWriter, r *http.Request, t *task.Task, c *task.Comment, author auth.Author) {
	ctx := context.WithoutCancel(r.Context())
	type reply struct {
		*task.Comment
		Notice *task.ConverseResult `json:"notice,omitempty"`
	}
	th, found := s.taskThread(ctx, t.ID, c.ParentID)
	if !found {
		writeJSON(w, http.StatusCreated, reply{Comment: c})
		return
	}
	res, err := s.sendThread(r, t, th, author, resumeThreadMessage(ctx, th))
	if err != nil {
		logx.Warn(err, "api.threads.log.resume_failed", "thread", th.Root.ID, "task", t.ID)
		res = task.ConverseResult{Delivery: task.DeliveryUnreachable, Detail: apperr.LocalizeCtx(ctx, err)}
	}
	var others []*types.AgentType
	for _, at := range s.mentionedAgents(s.taskWorkspace(ctx, t.ID), c.Body) {
		if at.Name != res.Agent {
			others = append(others, at)
		}
	}
	go s.launchMentions(ctx, t.ID, c, others)
	writeJSON(w, http.StatusCreated, reply{Comment: c, Notice: &res})
}

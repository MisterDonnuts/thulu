package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// What people said or decided on a task since a moment: their comments and thread replies, their
// answers to questions (and the defaults that stood when nobody answered), their decisions on
// approvals and cases, the skips they added or removed and the moves they made. The core brief
// opens with it and GET /tasks/{id}/updates returns it, so a run that worked for an hour reads what
// changed meanwhile before it writes its verdict. A real task lost answers that came in mid-run because
// the only place they showed was a brief fetched at the start.
type taskUpdate struct {
	At       time.Time `json:"at"`
	Kind     string    `json:"kind"`
	Author   string    `json:"author"`
	Text     string    `json:"text"`
	ThreadID string    `json:"thread_id,omitempty"`
	Ref      string    `json:"ref,omitempty"`
}

const (
	updateComment     = "comment"
	updateReply       = "reply"
	updateAnswer      = "answer"
	updateDefault     = "default"
	updateDecision    = "decision"
	updateMove        = "move"
	updateSkipAdded   = "skip_added"
	updateSkipRemoved = "skip_removed"
)

// One update in the brief stays under this many characters; task_comments has the rest.
const maxUpdateText = 1500

// Without ?since and outside a run of the task, updates go back this far.
const updatesDefaultWindow = 24 * time.Hour

func (s *Server) handleTaskUpdates(w http.ResponseWriter, r *http.Request) {
	t, ok := s.taskForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	events, err := s.taskStore.ListEvents(r.Context(), t.ID)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	var since time.Time
	if raw := strings.TrimSpace(r.URL.Query().Get("since")); raw != "" {
		if since, err = time.Parse(time.RFC3339, raw); err != nil {
			writeErrKey(w, r, http.StatusBadRequest, "api.tasks.errors.updates_since_invalid", "since", raw)
			return
		}
	} else if at, ok := runStartedAt(auth.APIKeyRunScope(r.Context()), t.ID, events); ok {
		since = at
	} else {
		since = time.Now().Add(-updatesDefaultWindow)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"since": since.UTC(),
		"items": peopleUpdates(t, events, since, stageLabelFunc(s.briefBoard(t))),
	})
}

// When the run a key belongs to started: its own start event, or, for a key that does not name its
// run, the latest start of its stage.
func runStartedAt(scope auth.RunScope, taskID string, events []task.WorkflowEvent) (time.Time, bool) {
	if scope.TaskID != taskID {
		return time.Time{}, false
	}
	for i := len(events) - 1; i >= 0; i-- {
		e := &events[i]
		switch e.Kind {
		case task.EventAgentRunStarted, task.EventAuditorRunStarted, task.EventMentionStarted:
		default:
			continue
		}
		if scope.Instance != "" {
			if e.RefID == scope.Instance {
				return e.CreatedAt, true
			}
			continue
		}
		if e.Kind == task.EventAgentRunStarted && payloadString(e.Payload, "stage") == scope.Stage {
			return e.CreatedAt, true
		}
	}
	return time.Time{}, false
}

// peopleUpdates lists what people did on t after since, oldest first.
func peopleUpdates(t *task.Task, events []task.WorkflowEvent, since time.Time, label func(task.Stage) string) []taskUpdate {
	out := []taskUpdate{}
	byID := make(map[string]*task.Comment, len(t.Comments))
	for i := range t.Comments {
		byID[t.Comments[i].ID] = &t.Comments[i]
	}
	// A person's move with a reason posts the reason as a decision; the move carries it.
	folded := map[string]bool{}
	for i := range events {
		e := &events[i]
		if !e.CreatedAt.After(since) {
			continue
		}
		if u, ok := eventUpdate(e, byID, folded, label); ok {
			out = append(out, u)
		}
	}
	questions := make(map[string]*task.Question, len(t.Questions))
	for i := range t.Questions {
		q := &t.Questions[i]
		questions[q.CommentID] = q
		if q.Delivery == task.QuestionDeliveryDefault && q.AnsweredAt != nil && q.AnsweredAt.After(since) {
			out = append(out, taskUpdate{At: *q.AnsweredAt, Kind: updateDefault, Author: q.AnsweredBy,
				Text:     i18n.Text("api.tasks.prompts.update_default", "question", questionText(q), "default", q.Payload.Default),
				ThreadID: q.CommentID, Ref: q.ID})
		}
	}
	for i := range t.Comments {
		c := &t.Comments[i]
		if c.Source != task.SourceUser || !c.CreatedAt.After(since) || folded[c.ID] {
			continue
		}
		out = append(out, commentUpdate(c, byID, questions))
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}

func eventUpdate(e *task.WorkflowEvent, byID map[string]*task.Comment, folded map[string]bool,
	label func(task.Stage) string,
) (taskUpdate, bool) {
	switch e.Kind {
	case task.EventStageEntered:
		if payloadString(e.Payload, "by_person") != "true" {
			return taskUpdate{}, false
		}
		from, to := task.Stage(payloadString(e.Payload, "from")), task.Stage(payloadString(e.Payload, "to"))
		u := taskUpdate{At: e.CreatedAt, Kind: updateMove, Author: e.Actor, Ref: string(to),
			Text: i18n.Text("api.tasks.prompts.update_move", "from", label(from), "to", label(to))}
		if c := byID[payloadString(e.Payload, "comment_id")]; c != nil {
			folded[c.ID] = true
			u.Author, u.ThreadID = c.Author, threadOf(c)
			u.Text += i18n.Text("api.tasks.prompts.update_reason", "reason", clipUpdate(c.Body, threadOf(c)))
		}
		return u, true
	case task.EventStageSkipAdded, task.EventStageSkipRemoved:
		if !personActor(e.Actor) {
			return taskUpdate{}, false
		}
		stage, reason := task.Stage(payloadString(e.Payload, "stage")), payloadString(e.Payload, "reason")
		u := taskUpdate{At: e.CreatedAt, Kind: updateSkipAdded, Author: e.Actor, Ref: string(stage),
			Text: i18n.Text("api.tasks.prompts.update_skip_added", "stage", label(stage), "reason", reason)}
		if e.Kind == task.EventStageSkipRemoved {
			u.Kind = updateSkipRemoved
			u.Text = i18n.Text("api.tasks.prompts.update_skip_removed", "stage", label(stage), "reason", reason)
		}
		return u, true
	default:
		// Everything else is Thulu's or an agent's doing, which the brief shows elsewhere.
		return taskUpdate{}, false
	}
}

func commentUpdate(c *task.Comment, byID map[string]*task.Comment, questions map[string]*task.Question) taskUpdate {
	thread := threadOf(c)
	u := taskUpdate{At: c.CreatedAt, Kind: updateComment, Author: c.Author, ThreadID: thread, Ref: c.ID,
		Text: clipUpdate(c.Body, thread)}
	switch {
	case c.Kind == task.CommentDecision:
		u.Kind = updateDecision
		// A note (an approval's decision) says what was decided; a reason a person typed does not.
		if action := decisionAction(c); action != "" && c.Key == "" {
			u.Text = i18n.Text("api.tasks.prompts.update_decision", "action", action, "body", u.Text)
		}
		if c.Meta != nil && c.Meta.ApprovalID != "" {
			u.Ref = c.Meta.ApprovalID
		}
	case c.ParentID != "":
		u.Kind = updateReply
		root := byID[c.ParentID]
		if root == nil || root.Kind != task.CommentQuestion {
			break
		}
		u.Kind = updateAnswer
		question := briefLine(root.Body)
		if q := questions[root.ID]; q != nil {
			question, u.Ref = questionText(q), q.ID
		}
		u.Text = i18n.Text("api.tasks.prompts.update_answer", "question", question, "answer", u.Text)
	}
	return u
}

func decisionAction(c *task.Comment) string {
	if c.Meta == nil {
		return ""
	}
	return c.Meta.Action
}

func threadOf(c *task.Comment) string {
	if c.ParentID != "" {
		return c.ParentID
	}
	return c.ID
}

func questionText(q *task.Question) string {
	parts := make([]string, 0, len(q.Payload.Questions))
	for _, item := range q.Payload.Questions {
		if s := briefLine(item.Question); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, " / ")
}

func clipUpdate(text, thread string) string {
	text = strings.TrimSpace(text)
	if r := []rune(text); len(r) > maxUpdateText {
		return string(r[:maxUpdateText]) + i18n.Text("api.tasks.prompts.update_cut", "max", maxUpdateText, "thread", thread)
	}
	return text
}

// A person signs events with their name or email; Thulu, agents, the auditor and automations sign
// with names of their own.
func personActor(actor string) bool {
	switch actor {
	case "", "octopus", auth.AuditorAgent:
		return false
	}
	return !strings.HasPrefix(actor, "agent:") && !strings.HasPrefix(actor, "automation")
}

func payloadString(raw json.RawMessage, key string) string {
	if len(raw) == 0 {
		return ""
	}
	var p map[string]any
	if json.Unmarshal(raw, &p) != nil || p[key] == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprint(p[key]))
}

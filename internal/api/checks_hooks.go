package api

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"time"

	"github.com/MisterDonnuts/thulu/internal/githubcfg"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) githubChecksHook(ctx context.Context, event string, raw []byte) {
	switch event {
	case "check_suite", "check_run", "workflow_run":
		s.checksCompleted(ctx, raw)
	case "pull_request":
		s.prSynchronized(ctx, raw)
	}
}

type checksHookPayload struct {
	Action string `json:"action"`
	prHookRefs
}

// ApprovalsSettled claims the task before moving it, so duplicate deliveries move it once.
func (s *Server) checksCompleted(ctx context.Context, raw []byte) {
	if s.taskDispatcher == nil {
		return
	}
	var ev checksHookPayload
	if err := json.Unmarshal(raw, &ev); err != nil || ev.Action != "completed" || ev.Repository.FullName == "" {
		return
	}
	var numbers []int
	for _, run := range []prHookRun{ev.CheckSuite, ev.CheckRun, ev.WorkflowRun} {
		for _, pr := range run.PullRequests {
			if pr.Number > 0 && !slices.Contains(numbers, pr.Number) {
				numbers = append(numbers, pr.Number)
			}
		}
	}
	if len(numbers) == 0 {
		return
	}
	ws := s.githubHookWorkspace(ctx, raw)
	if ws == "" {
		return
	}
	bg := context.WithoutCancel(ctx)
	for _, n := range numbers {
		t := s.taskForPR(ctx, ws, prHTMLURL(ev.Repository.FullName, n))
		if t == nil || t.Status != task.StatusAwaitingApproval {
			continue
		}
		s.taskDispatcher.ApprovalsSettled(bg, t.ID)
	}
}

type prSyncPayload struct {
	Action      string `json:"action"`
	PullRequest struct {
		Number    int       `json:"number"`
		HTMLURL   string    `json:"html_url"`
		UpdatedAt time.Time `json:"updated_at"`
		Head      struct {
			SHA string `json:"sha"`
		} `json:"head"`
	} `json:"pull_request"`
	Sender struct {
		Login string `json:"login"`
	} `json:"sender"`
}

// The PR's updated_at dates the push, so a repeated delivery reopens nothing.
func (s *Server) prSynchronized(ctx context.Context, raw []byte) {
	var ev prSyncPayload
	if err := json.Unmarshal(raw, &ev); err != nil || ev.Action != "synchronize" || ev.PullRequest.HTMLURL == "" {
		return
	}
	ws := s.githubHookWorkspace(ctx, raw)
	if ws == "" {
		return
	}
	t := s.taskForPR(ctx, ws, ev.PullRequest.HTMLURL)
	if t == nil {
		return
	}
	// GitHub dates the push to the second, rounding down, so the cutoff is the end of that second: an
	// approval decided within it may predate the push.
	pushedAt := ev.PullRequest.UpdatedAt.Truncate(time.Second).Add(time.Second)
	if ev.PullRequest.UpdatedAt.IsZero() {
		pushedAt = time.Now()
	}
	list, err := s.taskStore.ListApprovals(ctx, t.ID)
	if err != nil {
		logx.Warn(err, "api.approvals.log.checks_reset", "task", t.ID)
		return
	}
	reg := s.stagesFor(t)
	cur, curKnown := reg.Get(t.Stage)
	var ids []string
	for i := range list {
		a := &list[i]
		if a.Status != task.ApprovalApproved || !task.WaitsForChecks(reg, a) {
			continue
		}
		if st, ok := reg.Get(a.Stage); curKnown && ok && st.Position < cur.Position {
			continue
		}
		ids = append(ids, a.ID)
	}
	reopened, err := s.taskStore.ReopenApprovedBefore(ctx, t.ID, ids, pushedAt)
	if err != nil {
		logx.Warn(err, "api.approvals.log.checks_reset", "task", t.ID)
		return
	}
	actor := "github:" + ev.Sender.Login
	if ev.Sender.Login == "" {
		actor = "github"
	}
	for i := range reopened {
		a := &reopened[i]
		s.taskStore.RecordApprovalEvent(ctx, task.EventApprovalReset, a, actor, "task.approvals.events.reset_pushed")
		n := task.NoteOf("api.approvals.comments.reset_pushed", "approval", a.Label,
			"number", ev.PullRequest.Number, "url", ev.PullRequest.HTMLURL, "sha", shortSHA(ev.PullRequest.Head.SHA))
		if _, err := s.taskStore.AddNote(ctx, t.ID, "", task.SourceSystem, "octopus", n); err != nil {
			logx.Warn(err, "api.approvals.log.checks_note", "task", t.ID)
		}
	}
}

func (s *Server) githubHookWorkspace(ctx context.Context, raw []byte) string {
	var ev githubEventPayload
	if json.Unmarshal(raw, &ev) != nil {
		return ""
	}
	return s.githubEventWorkspace(ctx, ev)
}

func prHTMLURL(fullName string, number int) string {
	return githubcfg.WebURL() + "/" + fullName + "/pull/" + strconv.Itoa(number)
}

package api

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/strx"
	"github.com/MisterDonnuts/thulu/internal/syncx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const (
	assistantTick       = 30 * time.Second
	assistantDebounce   = 2 * time.Minute
	assistantHeartbeat  = 4 * time.Hour
	assistantFailNotice = time.Hour
	assistantRetryFirst = 15 * time.Minute
	assistantBriefTalk  = 8
	assistantBriefText  = 400
	assistantBriefItems = 30

	assistantFailedLook   = 50
	assistantBriefFailed  = 3
	assistantBriefFailure = 900
)

func (s *Server) StartAssistant(ctx context.Context) {
	if s.assistantStore == nil || s.chatSvc == nil {
		return
	}
	s.chatSvc.Runtime().SetAssistantRoleCap(s.assistantRoleCap)
	go syncx.TickUntil(ctx, assistantTick, s.assistantTick)
}

func (s *Server) assistantTick(ctx context.Context) {
	cfgs, err := s.assistantStore.List(ctx)
	if err != nil {
		logx.Warn(err, "api.assistant.log.list_configs")
		return
	}
	now := time.Now()
	for i := range cfgs {
		cause := assistantDue(&cfgs[i], now)
		if cause == "" {
			continue
		}
		if _, err := s.wakeAssistant(ctx, cfgs[i].WorkspaceID, cause); err != nil &&
			!errors.Is(err, chatruntime.ErrAssistantNotFound) {
			logx.Warn(err, "api.assistant.log.wake_failed", "workspace", cfgs[i].WorkspaceID)
		}
	}
}

func assistantDue(cfg *assistant.Config, now time.Time) string {
	retrying := cfg.FailingSince != nil && cfg.WakeAt != nil && !cfg.WakeFirm
	switch {
	case cfg.RecipientOwner == "":
		return ""
	case cfg.WakeAt != nil && !now.Before(*cfg.WakeAt):
		return assistant.CauseRequested
	case retrying:
		return ""
	case cfg.PendingSince != nil && now.Sub(*cfg.PendingSince) >= assistantDebounce:
		return assistant.CauseEvents
	case cfg.LastWakeAt == nil || now.Sub(*cfg.LastWakeAt) >= assistantHeartbeat:
		return assistant.CauseHeartbeat
	}
	return ""
}

type assistantItem struct {
	Key  string
	Line string
}

type assistantOpen struct {
	Items []assistantItem
	Goals []goalView
	Talk  assistantTalk
}

func (o *assistantOpen) split(seen []string) (fresh, known []assistantItem) {
	for _, it := range o.Items {
		if slices.Contains(seen, it.Key) {
			known = append(known, it)
		} else {
			fresh = append(fresh, it)
		}
	}
	return fresh, known
}

func (o *assistantOpen) keys() []string {
	out := make([]string, 0, len(o.Items))
	for _, it := range o.Items {
		out = append(out, it.Key)
	}
	return out
}

func (s *Server) assistantOpenWork(ctx context.Context, cfg *assistant.Config) (assistantOpen, error) {
	var o assistantOpen
	add := func(key, label, title, taskID, detail string) {
		line := fmt.Sprintf("- %s · %q (%s)", i18n.Text(label), title, taskID)
		if detail != "" {
			line += " · " + detail
		}
		o.Items = append(o.Items, assistantItem{Key: key, Line: line})
	}
	qs, err := s.taskStore.ListPendingQuestions(ctx, cfg.WorkspaceID, false)
	if err != nil {
		return o, err
	}
	for i := range qs {
		add("q:"+qs[i].ID, eventLabel(assistantEventQuestion), qs[i].TaskTitle, qs[i].TaskID, qs[i].Agent)
	}
	as, err := s.taskStore.ListPendingApprovals(ctx, cfg.WorkspaceID, false)
	if err != nil {
		return o, err
	}
	for i := range as {
		add("a:"+as[i].ID, eventLabel(assistantEventApproval), as[i].TaskTitle, as[i].TaskID, as[i].Label)
	}
	st, err := s.taskStore.ListStalledTasks(ctx, cfg.WorkspaceID, false)
	if err != nil {
		return o, err
	}
	for i := range st {
		add(fmt.Sprintf("s:%s:%s:%s:%s", st[i].TaskID, st[i].TaskStage, st[i].Status, st[i].RunID),
			eventLabel(assistantEventStalled), st[i].TaskTitle, st[i].TaskID, string(st[i].Status))
	}
	if o.Goals, err = s.openGoals(ctx, cfg.WorkspaceID); err != nil {
		return o, err
	}
	for i := range o.Goals {
		g := &o.Goals[i]
		for j := range g.Tasks {
			if gt := &g.Tasks[j]; gt.EndedRun != "" {
				add("r:"+gt.EndedRun, eventLabel(assistantEventGoalRun), gt.Title, gt.ID, gt.Stage)
			}
		}
		if g.Moving+g.Waiting == 0 {
			o.Items = append(o.Items, assistantItem{Key: "g:" + g.ID + ":" + g.state(), Line: i18n.Text("api.assistant.brief.goal_idle",
				"title", g.Title, "id", g.ID, "done", g.Done, "total", g.Total)})
		}
	}
	o.Talk, err = s.assistantTalk(ctx, cfg, assistantBriefTalk)
	return o, err
}

func alwaysCounts(ev assistant.Event) bool {
	return ev.Kind == assistantEventDecision || ev.Kind == assistantEventGoalDone
}

func (s *Server) wakeAssistant(ctx context.Context, workspaceID, cause string) (*assistant.Wake, error) {
	at, err := s.chatSvc.Assistant(workspaceID)
	if err != nil {
		return nil, err
	}
	cfg, err := s.assistantStore.Get(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	if cfg.RecipientOwner == "" {
		return nil, apperr.Precondition("chatruntime.errors.no_recipient")
	}
	now := time.Now()
	requested := cause == assistant.CauseRequested
	force := cause == assistant.CauseManual || (requested && cfg.WakeFirm)
	skip := func(detailKey string, args ...any) (*assistant.Wake, error) {
		if derr := s.assistantStore.DropPending(ctx, workspaceID, requested, cause != assistant.CauseEvents, now); derr != nil {
			return nil, derr
		}
		return s.assistantStore.RecordWake(ctx, assistant.Wake{
			WorkspaceID: workspaceID, Cause: cause, Status: assistant.WakeSkipped,
			Detail: i18n.Text(detailKey, args...), Events: len(cfg.PendingEvents),
		})
	}
	open, err := s.assistantOpenWork(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if fresh, _ := open.split(cfg.SeenItems); !force && len(fresh) == 0 && !slices.ContainsFunc(cfg.PendingEvents, alwaysCounts) {
		return skip("api.assistant.wakes.unchanged")
	}
	if !force {
		started, serr := s.assistantStore.StartedSince(ctx, workspaceID, now.Add(-24*time.Hour))
		if serr != nil {
			return nil, serr
		}
		if started >= cfg.RunsPerDay {
			return skip("api.assistant.wakes.budget", "max", cfg.RunsPerDay)
		}
	}
	logChat, _, err := s.chatSvc.TopicChat(ctx, workspaceID, at, assistantRecipient(cfg), chat.TopicLog,
		i18n.Text("api.assistant.labels.log_title"))
	if err != nil {
		return nil, err
	}
	if s.chatSvc.Runtime().TurnInFlight(logChat.ID) {
		return nil, nil
	}
	return s.startWake(ctx, cfg, logChat, cause, &open, now)
}

type startedWake struct {
	cfg     *assistant.Config
	wake    *assistant.Wake
	events  []assistant.Event
	dropped int
	reason  string
	firm    bool
	open    []string
}

func (s *Server) startWake(ctx context.Context, cfg *assistant.Config, logChat *chat.Chat, cause string,
	open *assistantOpen, now time.Time,
) (*assistant.Wake, error) {
	requested := cause == assistant.CauseRequested
	events, dropped, reason, err := s.assistantStore.Claim(ctx, cfg.WorkspaceID, requested, now)
	if err != nil {
		return nil, err
	}
	failed, err := s.failedWakes(ctx, cfg)
	if err != nil {
		logx.Warn(err, "api.assistant.log.failed_wakes", "workspace", cfg.WorkspaceID)
	}
	wake, err := s.assistantStore.RecordWake(ctx, assistant.Wake{
		WorkspaceID: cfg.WorkspaceID, Cause: cause, Status: assistant.WakeStarted, ChatID: logChat.ID, Events: len(events),
	})
	if err != nil {
		return nil, err
	}
	sw := startedWake{
		cfg: cfg, wake: wake, events: events, dropped: dropped, reason: reason,
		firm: requested && cfg.WakeFirm, open: open.keys(),
	}
	out := *wake
	bg := context.WithoutCancel(ctx)
	if _, err := s.chatSvc.WakeTurn(ctx, logChat, assistantBrief(cfg, cause, events, dropped, reason, open, failed, now),
		map[string]string{"source": "assistant_wake", "cause": cause},
		func(turnErr error) { s.finishWake(bg, sw, turnErr) }); err != nil {
		s.finishWake(ctx, sw, err)
		out = *wake
	}
	return &out, nil
}

func (s *Server) finishWake(ctx context.Context, sw startedWake, turnErr error) {
	ws := sw.cfg.WorkspaceID
	if turnErr != nil && !errors.Is(turnErr, chatruntime.ErrTurnCanceled) {
		retry := assistantRetryAt(sw.cfg.FailingSince, time.Now())
		logx.Warn(s.assistantStore.Restore(ctx, ws, sw.events, sw.dropped, retry, sw.reason, sw.firm),
			"api.assistant.log.restore", "workspace", ws)
		s.wakeFailed(ctx, sw.cfg, sw.wake, turnErr)
		return
	}
	logx.Warn(s.assistantStore.SetSeen(ctx, ws, sw.open), "api.assistant.log.set_seen", "workspace", ws)
	if sw.cfg.FailingSince != nil {
		logx.Warn(s.assistantStore.SetFailing(ctx, ws, nil, false), "api.assistant.log.set_failing", "workspace", ws)
	}
}

func assistantRetryAt(failingSince *time.Time, now time.Time) time.Time {
	wait := assistantRetryFirst
	if failingSince != nil {
		wait = max(wait, min(assistantHeartbeat, now.Sub(*failingSince)))
	}
	return now.Add(wait)
}

func (s *Server) wakeFailed(ctx context.Context, cfg *assistant.Config, wake *assistant.Wake, cause error) {
	now := time.Now()
	wake.Status, wake.Detail = assistant.WakeFailed, apperr.Text(cause)
	switch {
	case cfg.FailingSince == nil:
		logx.Warn(s.assistantStore.SetFailing(ctx, cfg.WorkspaceID, &now, false), "api.assistant.log.set_failing", "workspace", cfg.WorkspaceID)
	case !cfg.FailureNoticed && now.Sub(*cfg.FailingSince) >= assistantFailNotice:
		c, err := s.assistantInbox(ctx, cfg)
		if err == nil {
			_, err = s.chatSvc.Notice(ctx, c, i18n.Text("api.assistant.wakes.failing_notice",
				"since", cfg.FailingSince.Local().Format("15:04"), "err", wake.Detail))
		}
		if err != nil {
			logx.Warn(err, "api.assistant.log.notice_failed", "chat", chat.TopicInbox)
			break
		}
		logx.Warn(s.assistantStore.SetFailing(ctx, cfg.WorkspaceID, cfg.FailingSince, true),
			"api.assistant.log.set_failing", "workspace", cfg.WorkspaceID)
	}
	log.Printf("[assistant] %s", i18n.Log("api.assistant.log.wake_not_started", "workspace", cfg.WorkspaceID, "err", wake.Detail))
	logx.Warn(s.assistantStore.FailWake(ctx, wake.ID, wake.Detail), "api.assistant.log.wake_failed", "workspace", cfg.WorkspaceID)
}

func (s *Server) assistantInbox(ctx context.Context, cfg *assistant.Config) (*chat.Chat, error) {
	at, err := s.chatSvc.Assistant(cfg.WorkspaceID)
	if err != nil {
		return nil, err
	}
	c, _, err := s.chatSvc.TopicChat(ctx, cfg.WorkspaceID, at, assistantRecipient(cfg), chat.TopicInbox,
		i18n.Text("api.assistant.labels.inbox_title"))
	return c, err
}

func assistantBrief(cfg *assistant.Config, cause string, events []assistant.Event, dropped int,
	reason string, open *assistantOpen, failed []assistant.Wake, now time.Time,
) string {
	var b strings.Builder
	t := i18n.Text
	section := func(key string) { b.WriteString("\n## " + t(key) + "\n\n") }
	b.WriteString("# " + t("api.assistant.brief.title") + "\n\n")
	last := t("api.assistant.brief.never")
	if cfg.LastWakeAt != nil {
		last = cfg.LastWakeAt.UTC().Format(time.RFC3339)
	}
	b.WriteString(t("api.assistant.brief.header", "cause", t(assistantCauseKey(cause)),
		"now", now.UTC().Format(time.RFC3339), "last", last, "person", cfg.RecipientName) + "\n")
	if until, quiet := cfg.QuietUntil(now); quiet {
		b.WriteString("\n" + t("api.assistant.brief.quiet", "until", until.Format("15:04 MST")) + "\n")
	}

	if len(failed) > 0 {
		section("api.assistant.brief.failed")
		writeFailed(&b, failed)
	}

	section("api.assistant.brief.since")
	if len(events) == 0 {
		b.WriteString(t("api.assistant.brief.no_events") + "\n")
	}
	for _, ev := range events {
		b.WriteString(eventLine(ev) + "\n")
	}
	if dropped > 0 {
		b.WriteString(t("api.assistant.brief.dropped", "count", dropped) + "\n")
	}

	fresh, known := open.split(cfg.SeenItems)
	section("api.assistant.brief.fresh")
	writeItems(&b, fresh)
	section("api.assistant.brief.known")
	writeItems(&b, known)

	if len(open.Goals) > 0 {
		section("api.assistant.brief.goals")
		for i := range open.Goals {
			g := &open.Goals[i]
			b.WriteString(t("api.assistant.brief.goal", "title", g.Title, "id", g.ID, "board", g.BoardID,
				"done", g.Done, "total", g.Total, "moving", g.Moving, "waiting", g.Waiting) + "\n")
		}
	}

	section("api.assistant.brief.talk")
	writeTalk(&b, &open.Talk)

	if reason != "" {
		section("api.assistant.brief.reason")
		b.WriteString(reason + "\n")
	}
	section("api.assistant.brief.notes")
	if strings.TrimSpace(cfg.Notes) == "" {
		b.WriteString(t("api.assistant.brief.no_notes") + "\n")
	} else {
		b.WriteString(cfg.Notes + "\n")
	}
	b.WriteString("\n---\n\n" + t("api.assistant.brief.instructions", "person", cfg.RecipientName) + "\n")
	return b.String()
}

func (s *Server) failedWakes(ctx context.Context, cfg *assistant.Config) ([]assistant.Wake, error) {
	if cfg.FailingSince == nil {
		return nil, nil
	}
	wakes, _, err := s.assistantStore.ListWakes(ctx, cfg.WorkspaceID, assistantFailedLook, "")
	if err != nil {
		return nil, err
	}
	var out []assistant.Wake
	for i := range wakes {
		if wakes[i].Status != assistant.WakeFailed {
			continue
		}
		out = append(out, wakes[i])
		if wakes[i].CreatedAt.Before(*cfg.FailingSince) {
			break
		}
	}
	return out, nil
}

func writeFailed(b *strings.Builder, failed []assistant.Wake) {
	b.WriteString(i18n.Text("api.assistant.brief.failed_intro", "count", len(failed)) + "\n")
	for i := range failed {
		if i == assistantBriefFailed {
			b.WriteString(i18n.Text("api.assistant.brief.more", "count", len(failed)-i) + "\n")
			return
		}
		b.WriteString("- " + failed[i].CreatedAt.UTC().Format(time.RFC3339) + " · " +
			strx.Ellipsis(strings.Join(strings.Fields(failed[i].Detail), " "), assistantBriefFailure) + "\n")
	}
}

func eventLine(ev assistant.Event) string {
	line := "- " + ev.At.UTC().Format("15:04") + " · " + i18n.Text(eventLabel(ev.Kind))
	if ev.TaskTitle != "" || ev.TaskID != "" {
		line += fmt.Sprintf(" · %q (%s)", ev.TaskTitle, ev.TaskID)
	}
	if ev.Detail != "" {
		line += " · " + ev.Detail
	}
	return line
}

func writeItems(b *strings.Builder, items []assistantItem) {
	if len(items) == 0 {
		b.WriteString(i18n.Text("api.assistant.brief.nothing") + "\n")
	}
	for i, it := range items {
		if i == assistantBriefItems {
			b.WriteString(i18n.Text("api.assistant.brief.more", "count", len(items)-i) + "\n")
			return
		}
		b.WriteString(it.Line + "\n")
	}
}

func writeTalk(b *strings.Builder, talk *assistantTalk) {
	if len(talk.Messages) == 0 {
		b.WriteString(i18n.Text("api.assistant.brief.no_talk") + "\n")
	}
	for i := range talk.Messages {
		m := &talk.Messages[i]
		who := i18n.Text("api.assistant.brief.you")
		if m.From == talkFromPerson {
			who = m.Author
		}
		b.WriteString("- " + m.At.UTC().Format("01-02 15:04") + " · " + who + ": " +
			strx.Ellipsis(strings.Join(strings.Fields(m.Text), " "), assistantBriefText) + "\n")
	}
	for i := range talk.Actions {
		if a := &talk.Actions[i]; a.Status == chat.ActionPending {
			b.WriteString(i18n.Text("api.assistant.brief.pending_action", "summary", a.Summary,
				"since", a.At.UTC().Format(time.RFC3339)) + "\n")
		}
	}
	if talk.AwaitingPerson && talk.LastAgentAt != nil {
		b.WriteString("\n" + i18n.Text("api.assistant.brief.awaiting", "since", talk.LastAgentAt.UTC().Format(time.RFC3339)) + "\n")
	}
}

func eventLabel(kind string) string {
	switch kind {
	case assistantEventQuestion:
		return "api.assistant.events.question_asked"
	case assistantEventApproval:
		return "api.assistant.events.approval_requested"
	case assistantEventStalled:
		return "api.assistant.events.task_stalled"
	case assistantEventGoalTask:
		return "api.assistant.events.goal_task"
	case assistantEventGoalDone:
		return "api.assistant.events.goal_done"
	case assistantEventGoalRun:
		return "api.assistant.events.goal_run"
	case assistantEventDecision:
		return "api.assistant.events.action_decided"
	}
	return "api.assistant.events.other"
}

func assistantCauseKey(cause string) string {
	switch cause {
	case assistant.CauseEvents:
		return "api.assistant.causes.events"
	case assistant.CauseRequested:
		return "api.assistant.causes.requested"
	case assistant.CauseHeartbeat:
		return "api.assistant.causes.heartbeat"
	}
	return "api.assistant.causes.manual"
}

const (
	assistantEventQuestion = "question.asked"
	assistantEventApproval = "approval.requested"
	assistantEventStalled  = "task.stalled"
	assistantEventGoalTask = "goal.task_moved"
	assistantEventGoalDone = "goal.task_done"
	assistantEventGoalRun  = "goal.run_finished"
	assistantEventDecision = "action.decided"
)

func (s *Server) noteAssistantEvent(ctx context.Context, t *task.Task, kind, detail string) {
	if s.assistantStore == nil || t == nil || t.WorkspaceID == "" {
		return
	}
	logx.Warn(s.assistantStore.AddEvent(context.WithoutCancel(ctx), t.WorkspaceID, assistant.Event{
		Kind: kind, TaskID: t.ID, TaskTitle: t.Title, Detail: detail,
	}), "api.assistant.log.add_event", "task", t.ID)
}

package api

import (
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
)

func TestAssistantDue(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	at := func(d time.Duration) *time.Time { v := now.Add(d); return &v }
	recent := at(-time.Hour)
	cases := []struct {
		name string
		cfg  assistant.Config
		want string
	}{
		{"no recipient never wakes", assistant.Config{PendingSince: at(-time.Hour)}, ""},
		{"the wake-up it asked for, when due", assistant.Config{RecipientOwner: "u", WakeAt: at(-time.Second), LastWakeAt: recent}, assistant.CauseRequested},
		{"the wake-up it asked for, not yet", assistant.Config{RecipientOwner: "u", WakeAt: at(time.Minute), LastWakeAt: recent}, ""},
		{"a far wake-up does not stop the heartbeat", assistant.Config{RecipientOwner: "u", WakeAt: at(time.Minute), LastWakeAt: at(-10 * time.Hour)}, assistant.CauseHeartbeat},
		{"events inside the debounce wait", assistant.Config{RecipientOwner: "u", PendingSince: at(-time.Minute), LastWakeAt: recent}, ""},
		{"events past the debounce", assistant.Config{RecipientOwner: "u", PendingSince: at(-assistantDebounce), LastWakeAt: recent}, assistant.CauseEvents},
		{"events while failing wait for the retry", assistant.Config{RecipientOwner: "u", PendingSince: at(-time.Hour), LastWakeAt: recent, FailingSince: recent, WakeAt: at(time.Minute)}, ""},
		{"first heartbeat", assistant.Config{RecipientOwner: "u"}, assistant.CauseHeartbeat},
		{"heartbeat after 4 h", assistant.Config{RecipientOwner: "u", LastWakeAt: at(-assistantHeartbeat)}, assistant.CauseHeartbeat},
		{"inside 4 h", assistant.Config{RecipientOwner: "u", LastWakeAt: at(-3 * time.Hour)}, ""},
	}
	for _, c := range cases {
		if cause := assistantDue(&c.cfg, now); cause != c.want {
			t.Errorf("%s: got %q, want %q", c.name, cause, c.want)
		}
	}
}

func TestAssistantRetriesFurtherApartTheLongerItFails(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	since := func(d time.Duration) *time.Time { v := now.Add(-d); return &v }
	for _, c := range []struct {
		since *time.Time
		want  time.Duration
	}{{nil, assistantRetryFirst}, {since(time.Minute), assistantRetryFirst}, {since(time.Hour), time.Hour}, {since(72 * time.Hour), assistantHeartbeat}} {
		if got := assistantRetryAt(c.since, now).Sub(now); got != c.want {
			t.Errorf("failing since %v: retry in %v, want %v", c.since, got, c.want)
		}
	}
}

func TestAssistantBriefTellsTheNewFromTheSeen(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	agentAt := now.Add(-50 * time.Minute)
	brief := assistantBrief(&assistant.Config{RecipientName: "ana@example.com", Notes: "ana prefers Postgres", SeenItems: []string{"q:1"}},
		assistant.CauseRequested,
		[]assistant.Event{{Kind: assistantEventQuestion, TaskID: "t1", TaskTitle: "Login", Detail: "dev: which provider?", At: now}},
		2, "remind ana of the demo",
		&assistantOpen{
			Items: []assistantItem{{Key: "q:1", Line: "- old question"}, {Key: "q:2", Line: "- new question"}},
			Goals: []goalView{{Goal: assistant.Goal{ID: "goal-1", Title: "Shop", BoardID: "shop"}, Done: 1, Total: 3, Moving: 1, Waiting: 1}},
			Talk: assistantTalk{
				Messages:    []talkMessage{{From: talkFromAssistant, Text: "Which provider\nfor login?", At: agentAt}},
				Actions:     []talkAction{{Summary: "delete board Old", Status: chat.ActionPending, At: agentAt}, {Summary: "merge X", Status: chat.ActionConfirmed}},
				LastAgentAt: &agentAt, AwaitingPerson: true,
			},
		}, nil, now)
	for _, want := range []string{"ana@example.com", `"Login" (t1)`, "dev: which provider?", "remind ana of the demo",
		"ana prefers Postgres", agentAt.Format(time.RFC3339), "2 older events", `"Shop" (goal-1)`, "1/3", "1 moving on their own, 1 waiting for a person",
		"Which provider for login?", "delete board Old", "do not repeat it"} {
		if !strings.Contains(brief, want) {
			t.Errorf("brief lacks %q:\n%s", want, brief)
		}
	}
	if strings.Contains(brief, "merge X") {
		t.Error("a decided action is not pending")
	}
	if n, o := strings.Index(brief, "- new question"), strings.Index(brief, "- old question"); n < 0 || o < n {
		t.Errorf("the new goes first, the seen under its own heading:\n%s", brief)
	}
}

func TestOnlyTheAssistantAnswersQuestions(t *testing.T) {
	assistantKey := auth.RunScope{Assistant: true, DelegatedBy: "ana", ChatID: "c1"}
	delegated := auth.RunScope{DelegatedBy: "ana", ChatID: "c1"}
	if !assistantMayDecide(assistantKey, assistantAnswerRoute) {
		t.Error("the assistant key must answer questions")
	}
	if assistantMayDecide(delegated, assistantAnswerRoute) {
		t.Error("a delegated chat that is not the assistant must not answer without its person's Confirm")
	}
	if assistantMayDecide(auth.RunScope{Assistant: true}, assistantAnswerRoute) {
		t.Error("an assistant scope without a delegation is not the assistant")
	}
	for _, route := range []string{"/tasks/{id}/approvals/{aid}/decide", "/tasks/{id}/merge", "/tasks/{id}/questions/{qid}/cancel"} {
		if assistantMayDecide(assistantKey, route) {
			t.Errorf("the assistant must not decide %s on its own", route)
		}
		if personOnlyWrite(route) == "" && route != "/tasks/{id}/questions/{qid}/cancel" {
			t.Errorf("%s is expected to stay a person's write", route)
		}
	}
	if personOnlyWrite(assistantAnswerRoute) == "" {
		t.Error("the answer route must stay closed to every other run key")
	}
	if !heldDecisionRoutes[assistantAnswerRoute] {
		t.Error("a delegated chat's answer must still wait for its person's Confirm")
	}
}

func TestAssistantBriefTellsWhyTheLastWakeUpsFailed(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	brief := func(failed ...assistant.Wake) string {
		return assistantBrief(&assistant.Config{}, assistant.CauseRequested, nil, 0, "", &assistantOpen{}, failed, now)
	}
	if got := brief(); strings.Contains(got, "did not finish") {
		t.Errorf("nothing failed, yet the brief says so:\n%s", got)
	}
	var failed []assistant.Wake
	for i := range 5 {
		failed = append(failed, assistant.Wake{CreatedAt: now.Add(-time.Duration(i+1) * time.Hour),
			Detail: "memory limit (4 GB)\n Commands running: checks.sh"})
	}
	got := brief(failed...)
	for _, want := range []string{"## Your last wake-up did not finish", "finished: 5.",
		"- 2026-01-10T11:00:00Z · memory limit (4 GB) Commands running: checks.sh\n", "(and 2 more)"} {
		if !strings.Contains(got, want) {
			t.Errorf("brief lacks %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "2026-01-10T08:00:00Z") {
		t.Errorf("the brief lists more than the newest three:\n%s", got)
	}
}

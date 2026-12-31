package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type fixedAgents []types.AgentType

func (f fixedAgents) For(string) types.AgentSource { return f }
func (f fixedAgents) All() ([]types.AgentType, error) {
	return append([]types.AgentType(nil), f...), nil
}
func (f fixedAgents) Invalidate() {}

type assistantRig struct {
	*delegationRig
	st      *assistant.Store
	cfg     assistant.Config
	logChat *chat.Chat
	key     string
}

func newAssistantRig(t *testing.T) *assistantRig {
	t.Helper()
	rig := &assistantRig{delegationRig: newDelegationRig(t)}
	st, err := assistant.NewStore(rig.srv.taskStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	rig.st = st
	rig.srv.SetAssistant(st)
	rig.srv.chatSvc.WithAgentSource(fixedAgents{
		{Name: "admin", Type: "admin", ValidStages: []types.Stage{"chat"}},
		{Name: "helper", Type: "helper", Kind: types.AgentKindAssistant, ValidStages: []types.Stage{"chat"}},
	})

	w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"msgs_per_hour": 2})
	if w.Code != http.StatusOK {
		t.Fatalf("PUT /assistant = %d: %s", w.Code, w.Body.String())
	}
	json.NewDecoder(w.Body).Decode(&rig.cfg)
	if rig.cfg.RecipientName != rig.ownerEmail || rig.cfg.RecipientOwner == "" {
		t.Fatalf("an admin with no recipient picked reports to themselves: %+v", rig.cfg)
	}
	at, err := rig.srv.chatSvc.Assistant(rig.ws)
	if err != nil {
		t.Fatal(err)
	}
	rig.logChat, _, err = rig.srv.chatSvc.TopicChat(t.Context(), rig.ws, at, assistantRecipient(&rig.cfg), chat.TopicLog, "Log")
	if err != nil {
		t.Fatal(err)
	}
	rig.key = rig.runKey(t, auth.RunScope{ChatID: rig.logChat.ID, Agent: "helper", Stage: "chat",
		DelegatedBy: rig.ownerEmail, Assistant: true})
	return rig
}

func TestAssistant_SettingsAndStatus(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	if !rig.logChat.Delegated(rig.logChat.CreatedAt) || rig.logChat.DelegatedBy != rig.ownerEmail {
		t.Fatalf("the assistant's chat acts for its person from the start: %+v", rig.logChat)
	}
	w := getJSON(t, rig.h, "/assistant", rig.token)
	var view assistantView
	json.NewDecoder(w.Body).Decode(&view)
	if w.Code != http.StatusOK || view.Status != assistantReadyStatus || view.Agent != "helper" || view.LogChatID != rig.logChat.ID {
		t.Fatalf("GET /assistant = %d %+v", w.Code, view)
	}
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.devToken, map[string]any{}); w.Code != http.StatusForbidden {
		t.Errorf("a developer changing the assistant = %d, want 403", w.Code)
	}
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"max_role": "admin"}); w.Code != http.StatusBadRequest {
		t.Errorf("max_role admin = %d, want 400", w.Code)
	}
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"answers_per_task": assistantMaxAnswersPerTask + 1}); w.Code != http.StatusBadRequest {
		t.Errorf("answers_per_task past the bound = %d, want 400", w.Code)
	}
	if w := tokenDo(t, rig.h, http.MethodPost, "/chats/"+rig.logChat.ID+"/delegation", rig.token, map[string]bool{"enabled": false}); w.Code != http.StatusConflict {
		t.Errorf("turning off the assistant's delegation = %d, want 409: %s", w.Code, w.Body.String())
	}
}

func TestAssistant_WakesPage(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	const total = assistantWakesPage + 5
	for i := range total {
		if _, err := rig.st.RecordWake(t.Context(), assistant.Wake{WorkspaceID: rig.ws, Cause: assistant.CauseHeartbeat,
			Status: assistant.WakeStarted, CreatedAt: time.Now().Add(time.Duration(-i) * time.Hour)}); err != nil {
			t.Fatal(err)
		}
	}
	var view assistantView
	json.NewDecoder(getJSON(t, rig.h, "/assistant", rig.token).Body).Decode(&view)
	if len(view.Wakes) != assistantWakesPage || !view.WakesMore {
		t.Fatalf("GET /assistant = %d wakes, more %v", len(view.Wakes), view.WakesMore)
	}
	w := getJSON(t, rig.h, "/assistant/wakes?limit=3&before="+view.Wakes[assistantWakesPage-1].ID, rig.token)
	var page struct {
		Wakes []assistant.Wake `json:"wakes"`
		More  bool             `json:"more"`
	}
	json.NewDecoder(w.Body).Decode(&page)
	if w.Code != http.StatusOK || len(page.Wakes) != 3 || !page.More {
		t.Fatalf("GET /assistant/wakes = %d, %d wakes, more %v", w.Code, len(page.Wakes), page.More)
	}
	if !page.Wakes[0].CreatedAt.Before(view.Wakes[assistantWakesPage-1].CreatedAt) {
		t.Errorf("the page starts at %v, want older than %v", page.Wakes[0].CreatedAt, view.Wakes[assistantWakesPage-1].CreatedAt)
	}
}

func TestAssistant_WritesInOneChatUpToTheHourlyCap(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	send := func(key, text string) (int, map[string]any) {
		w := keyDo(t, rig.h, http.MethodPost, "/assistant/messages", key, map[string]any{"text": text})
		var out map[string]any
		json.NewDecoder(w.Body).Decode(&out)
		return w.Code, out
	}
	at, err := rig.srv.chatSvc.Assistant(rig.ws)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := rig.srv.chatSvc.TopicChat(t.Context(), rig.ws, at, assistantRecipient(&rig.cfg), "old-topic", "Old"); err != nil {
		t.Fatal(err)
	}
	if code, _ := send(rig.key, "  "); code != http.StatusBadRequest {
		t.Errorf("an empty message = %d, want 400", code)
	}
	code, first := send(rig.key, "A needs your OK")
	if code != http.StatusOK || first["created"] != true || first["chat_id"] == rig.logChat.ID {
		t.Fatalf("first message = %d %v", code, first)
	}
	code, second := send(rig.key, "B too")
	if code != http.StatusOK || second["created"] != false || second["chat_id"] != first["chat_id"] {
		t.Fatalf("every message goes to the same chat: %d %v vs %v", code, second, first)
	}
	if code, _ := send(rig.key, "and C"); code != http.StatusTooManyRequests {
		t.Errorf("third message in an hour with msgs_per_hour 2 = %d, want 429", code)
	}

	w := keyDo(t, rig.h, http.MethodGet, "/assistant/chats", rig.key, nil)
	var chats []assistantChatView
	json.NewDecoder(w.Body).Decode(&chats)
	if w.Code != http.StatusOK || len(chats) != 1 || chats[0].ID != first["chat_id"] || chats[0].Topic != chat.TopicInbox ||
		!chats[0].AwaitingPerson {
		t.Fatalf("GET /assistant/chats = %d %+v", w.Code, chats)
	}

	if w := rig.delegate(t, rig.token, true); w.Code != http.StatusOK {
		t.Fatalf("delegate: %d %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodPost, "/assistant/messages", rig.delegatedKey(t), map[string]any{"text": "y"}); w.Code != http.StatusForbidden {
		t.Errorf("a delegated chat's key writing as the assistant = %d, want 403", w.Code)
	}
	if w := keyDo(t, rig.h, http.MethodPost, "/assistant/wake-at", rig.keyA, map[string]any{"in_minutes": 30}); w.Code != http.StatusForbidden {
		t.Errorf("a task run asking for a wake-up = %d, want 403", w.Code)
	}
	other := rig.runKey(t, auth.RunScope{ChatID: "dev-chat", Agent: "helper", Stage: "chat", DelegatedBy: "dev@test.com", Assistant: true})
	if w := keyDo(t, rig.h, http.MethodPut, "/assistant/notes", other, map[string]any{"notes": "x"}); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "recipient_only") {
		t.Errorf("the assistant in another person's chat writing its notes = %d, want 403", w.Code)
	}
}

func TestAssistant_NotesAndWakeUp(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	if w := keyDo(t, rig.h, http.MethodPut, "/assistant/notes", rig.key, map[string]any{"notes": "asked about A at 10:00"}); w.Code != http.StatusNoContent {
		t.Fatalf("PUT notes = %d: %s", w.Code, w.Body.String())
	}
	w := keyDo(t, rig.h, http.MethodPost, "/assistant/wake-at", rig.key, map[string]any{"in_minutes": 1, "reason": "re-insist"})
	var wake map[string]any
	json.NewDecoder(w.Body).Decode(&wake)
	if w.Code != http.StatusOK || wake["in_minutes"] != float64(5) {
		t.Fatalf("wake-at 1 minute = %d %v; want it raised to 5", w.Code, wake)
	}
	cfg, err := rig.st.Get(t.Context(), rig.ws)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Notes != "asked about A at 10:00" || cfg.WakeAt == nil || cfg.WakeReason != "re-insist" {
		t.Fatalf("config = %+v", cfg)
	}
}

func TestAssistant_AnswersQuestionsByItselfAndIsTold(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	runningA(t, rig.runScopeRig)
	asked := askAsA(t, rig.runScopeRig)

	cfg, _ := rig.st.Get(t.Context(), rig.ws)
	if len(cfg.PendingEvents) != 1 || cfg.PendingEvents[0].Kind != assistantEventQuestion || cfg.PendingEvents[0].TaskID != rig.a {
		t.Fatalf("a question queues an event for the assistant: %+v", cfg.PendingEvents)
	}

	answer := map[string]any{"answers": []map[string]any{{"question_index": 0, "selected": []string{"Postgres"}}}}
	path := "/tasks/" + rig.a + "/questions/" + asked.Question.ID + "/answer"
	if w := rig.delegate(t, rig.token, true); w.Code != http.StatusOK {
		t.Fatalf("delegate: %d %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodPost, path, rig.delegatedKey(t), answer); w.Code != http.StatusAccepted {
		t.Fatalf("a delegated chat answering = %d, want 202 (waits for its person): %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodPost, path, rig.key, answer); w.Code != http.StatusOK {
		t.Fatalf("the assistant answering = %d: %s", w.Code, w.Body.String())
	}

	if _, err := rig.st.PutSettings(t.Context(), rig.ws, assistant.Settings{
		RecipientOwner: rig.cfg.RecipientOwner, RecipientName: rig.cfg.RecipientName, AnswersPerTask: 2,
	}); err != nil {
		t.Fatal(err)
	}
	answerNext := func(i int) *httptest.ResponseRecorder {
		run := fmt.Sprintf("ctr-a-%d", i)
		if _, err := rig.srv.taskStore.Update(t.Context(), rig.a, task.Patch{CurrentRunID: &run}); err != nil {
			t.Fatal(err)
		}
		q := askAsA(t, rig.runScopeRig)
		return keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.a+"/questions/"+q.Question.ID+"/answer", rig.key, answer)
	}
	if w := answerNext(1); w.Code != http.StatusOK {
		t.Fatalf("second answer = %d: %s", w.Code, w.Body.String())
	}
	if w := answerNext(2); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "api.assistant.errors.answer_cap") {
		t.Fatalf("third answer in one stage = %d, want 409 answer_cap: %s", w.Code, w.Body.String())
	}
	if err := rig.srv.taskStore.RecordEvent(t.Context(), rig.a, task.EventStageEntered, "", "user", "code → review",
		map[string]any{"from": "code", "to": "review"}); err != nil {
		t.Fatal(err)
	}
	if w := answerNext(3); w.Code != http.StatusOK {
		t.Fatalf("an answer after the task moved = %d, want 200: %s", w.Code, w.Body.String())
	}
}

func TestAssistant_StaysQuietWhileNothingChanges(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	ctx := t.Context()
	wake := func(cause string) *assistant.Wake {
		t.Helper()
		w, err := rig.srv.wakeAssistant(ctx, rig.ws, cause)
		if err != nil {
			t.Fatal(err)
		}
		return w
	}

	if w := wake(assistant.CauseHeartbeat); w == nil || w.Status != assistant.WakeSkipped {
		t.Fatalf("a heartbeat with nothing open = %+v, want skipped", w)
	}
	beat, _ := rig.st.Get(ctx, rig.ws)
	if beat.LastWakeAt == nil {
		t.Fatal("a heartbeat restarts its clock")
	}
	if err := rig.st.AddEvent(ctx, rig.ws, assistant.Event{Kind: assistantEventStalled, TaskID: rig.a}); err != nil {
		t.Fatal(err)
	}
	if w := wake(assistant.CauseEvents); w == nil || w.Status != assistant.WakeSkipped || w.Events != 1 {
		t.Fatalf("events that left nothing open = %+v, want them skipped on record", w)
	}
	if cfg, _ := rig.st.Get(ctx, rig.ws); len(cfg.PendingEvents) != 0 || cfg.PendingSince != nil || !cfg.LastWakeAt.Equal(*beat.LastWakeAt) {
		t.Fatalf("the queue is dropped and the heartbeat keeps its clock: %+v", cfg)
	}

	runningA(t, rig.runScopeRig)
	askAsA(t, rig.runScopeRig)
	if w := wake(assistant.CauseEvents); w == nil || w.Status != assistant.WakeFailed {
		t.Fatalf("a new question = %+v, want a wake-up that reached the agent", w)
	}
	cfg, _ := rig.st.Get(ctx, rig.ws)
	if len(cfg.PendingEvents) != 1 || cfg.WakeAt == nil || cfg.WakeFirm || len(cfg.SeenItems) != 0 {
		t.Fatalf("a failed wake-up gives its events back and retries: %+v", cfg)
	}
	open, err := rig.srv.assistantOpenWork(ctx, cfg)
	if err != nil || len(open.Items) == 0 {
		t.Fatalf("open work = %+v, %v", open, err)
	}
	rig.srv.finishWake(ctx, startedWake{cfg: cfg, wake: &assistant.Wake{}, open: open.keys()}, nil)
	if after, _ := rig.st.Get(ctx, rig.ws); after.FailingSince != nil || len(after.SeenItems) != len(open.Items) {
		t.Fatalf("a finished wake-up saw what was open and ends the failing clock: %+v", after)
	}
	for _, cause := range []string{assistant.CauseHeartbeat, assistant.CauseRequested} {
		if w := wake(cause); w == nil || w.Status != assistant.WakeSkipped {
			t.Errorf("%s with the same question open = %+v, want skipped", cause, w)
		}
	}

	if _, err := rig.st.SetWake(ctx, rig.ws, time.Now(), "remind them of the demo", true); err != nil {
		t.Fatal(err)
	}
	if w := wake(assistant.CauseRequested); w == nil || w.Status == assistant.WakeSkipped {
		t.Errorf("a promised wake-up = %+v, want it to reach the agent", w)
	}
}

func TestAssistant_FailuresAreRecordedAndTheDailyCapHolds(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	ctx := t.Context()
	runningA(t, rig.runScopeRig)
	askAsA(t, rig.runScopeRig)

	w := tokenDo(t, rig.h, http.MethodPost, "/assistant/wake", rig.token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("POST /assistant/wake = %d: %s", w.Code, w.Body.String())
	}
	var manual assistant.Wake
	json.NewDecoder(w.Body).Decode(&manual)
	if manual.Status != assistant.WakeFailed || manual.Detail == "" || manual.ChatID != rig.logChat.ID {
		t.Fatalf("manual wake without a backend = %+v, want failed on the log chat", manual)
	}
	wakes, _, err := rig.st.ListWakes(ctx, rig.ws, 10, "")
	if err != nil || len(wakes) != 1 || wakes[0].Status != assistant.WakeFailed {
		t.Fatalf("history = %+v, %v; want the one wake-up, failed", wakes, err)
	}

	since := time.Now().Add(-2 * assistantFailNotice)
	if err := rig.st.SetFailing(ctx, rig.ws, &since, false); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := rig.srv.wakeAssistant(ctx, rig.ws, assistant.CauseManual); err != nil {
			t.Fatal(err)
		}
	}
	cfg, _ := rig.st.Get(ctx, rig.ws)
	talk, err := rig.srv.assistantTalk(ctx, cfg, 10)
	if err != nil || len(talk.Messages) != 1 || talk.Messages[0].From != talkFromThulu {
		t.Fatalf("the person's chat = %+v, %v; want one notice", talk, err)
	}

	if _, err := rig.st.PutSettings(ctx, rig.ws, assistant.Settings{RecipientOwner: rig.cfg.RecipientOwner,
		RecipientName: rig.cfg.RecipientName, RunsPerDay: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := rig.st.RecordWake(ctx, assistant.Wake{WorkspaceID: rig.ws, Cause: assistant.CauseEvents, Status: assistant.WakeStarted}); err != nil {
		t.Fatal(err)
	}
	wake, err := rig.srv.wakeAssistant(ctx, rig.ws, assistant.CauseHeartbeat)
	if err != nil || wake.Status != assistant.WakeSkipped || !strings.Contains(wake.Detail, "1") {
		t.Fatalf("wake past the daily cap = %+v, %v; want skipped for the budget", wake, err)
	}
}

func TestAssistant_ReadsItsConversationAndHeldActionsReachThePerson(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	if w := keyDo(t, rig.h, http.MethodPost, "/assistant/messages", rig.key, map[string]any{"text": "May I delete A?"}); w.Code != http.StatusOK {
		t.Fatalf("send = %d: %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodDelete, "/tasks/"+rig.a, rig.key, nil); w.Code != http.StatusAccepted {
		t.Fatalf("DELETE task = %d, want 202: %s", w.Code, w.Body.String())
	}
	history := func() assistantTalk {
		t.Helper()
		w := keyDo(t, rig.h, http.MethodGet, "/assistant/messages?limit=5", rig.key, nil)
		var talk assistantTalk
		json.NewDecoder(w.Body).Decode(&talk)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /assistant/messages = %d: %s", w.Code, w.Body.String())
		}
		return talk
	}
	talk := history()
	if len(talk.Messages) != 1 || talk.Messages[0].Text != "May I delete A?" || !talk.AwaitingPerson ||
		len(talk.Actions) != 1 || talk.Actions[0].Status != chat.ActionPending {
		t.Fatalf("history = %+v", talk)
	}
	cfg, _ := rig.st.Get(t.Context(), rig.ws)
	inbox, err := rig.srv.assistantInbox(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	if w := tokenDo(t, rig.h, http.MethodPost, "/chats/"+inbox.ID+"/actions/"+talk.Actions[0].ID+"/cancel", rig.token, nil); w.Code != http.StatusOK {
		t.Fatalf("cancel = %d: %s", w.Code, w.Body.String())
	}
	if talk = history(); talk.AwaitingPerson || talk.Actions[0].Status != chat.ActionCanceled {
		t.Fatalf("a Cancel is an answer: %+v", talk)
	}
	cfg, _ = rig.st.Get(t.Context(), rig.ws)
	if len(cfg.PendingEvents) != 1 || cfg.PendingEvents[0].Kind != assistantEventDecision {
		t.Fatalf("the assistant is told: %+v", cfg.PendingEvents)
	}
}

func TestAssistant_QuietHoursHoldItsMessages(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	now := time.Now().UTC()
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"quiet_start": "22:00"}); w.Code != http.StatusBadRequest {
		t.Errorf("half a schedule = %d, want 400", w.Code)
	}
	if _, err := rig.st.PutSettings(t.Context(), rig.ws, assistant.Settings{
		RecipientOwner: rig.cfg.RecipientOwner, RecipientName: rig.cfg.RecipientName, Timezone: "UTC",
		QuietStart: now.Add(-time.Hour).Format("15:04"), QuietEnd: now.Add(2 * time.Hour).Format("15:04"),
	}); err != nil {
		t.Fatal(err)
	}
	w := keyDo(t, rig.h, http.MethodPost, "/assistant/messages", rig.key, map[string]any{"text": "B failed"})
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "quiet_hours") {
		t.Fatalf("a message in quiet hours = %d, want 409: %s", w.Code, w.Body.String())
	}
	cfg, _ := rig.st.Get(t.Context(), rig.ws)
	if cfg.WakeAt == nil || !cfg.WakeFirm || cfg.WakeAt.Before(now.Add(time.Hour)) {
		t.Fatalf("it is woken when they end: %+v", cfg)
	}
}

func TestAssistant_GoalsFollowTheirTasks(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	ctx := t.Context()
	board := rig.boardOf(t, rig.a)
	w := keyDo(t, rig.h, http.MethodPost, "/assistant/goals", rig.key, map[string]any{"title": "Shop", "board_id": board, "add_task_ids": []string{rig.a}})
	var g goalView
	json.NewDecoder(w.Body).Decode(&g)
	if w.Code != http.StatusCreated || g.Total != 3 {
		t.Fatalf("POST goal = %d %+v", w.Code, g)
	}
	if w := keyDo(t, rig.h, http.MethodPost, "/assistant/goals", rig.keyA, map[string]any{"title": "x"}); w.Code != http.StatusForbidden {
		t.Errorf("a task run opening a goal = %d, want 403", w.Code)
	}
	w = keyDo(t, rig.h, http.MethodPost, "/tasks", rig.key, map[string]any{"title": "Cart", "board_id": board})
	if w.Code != http.StatusCreated {
		t.Fatalf("POST task = %d: %s", w.Code, w.Body.String())
	}
	goals, err := rig.srv.openGoals(ctx, rig.ws)
	if err != nil || len(goals) != 1 || goals[0].Total != 4 {
		t.Fatalf("a task the assistant creates on the goal's board joins it: %+v, %v", goals, err)
	}
	if w := keyDo(t, rig.h, http.MethodPost, "/tasks", rig.key, map[string]any{"title": "x", "board_id": board, "goal_id": "goal-none"}); w.Code != http.StatusNotFound {
		t.Errorf("a task for an unknown goal = %d, want 404", w.Code)
	}
	before := goals[0].state()
	at, err := rig.srv.taskStore.Get(ctx, rig.a)
	if err != nil {
		t.Fatal(err)
	}
	rig.srv.noteGoalProgress(ctx, at)
	if cfg, _ := rig.st.Get(ctx, rig.ws); len(cfg.PendingEvents) == 0 || cfg.PendingEvents[len(cfg.PendingEvents)-1].Kind != assistantEventGoalTask {
		t.Fatalf("progress queues an event: %+v", cfg.PendingEvents)
	}
	stage := task.Stage("done")
	done, err := rig.srv.taskStore.Update(ctx, rig.a, task.Patch{Stage: &stage})
	if err != nil {
		t.Fatal(err)
	}
	rig.srv.noteGoalProgress(ctx, done)
	cfg, _ := rig.st.Get(ctx, rig.ws)
	if last := cfg.PendingEvents[len(cfg.PendingEvents)-1]; last.Kind != assistantEventGoalDone {
		t.Fatalf("a finished task queues %+v, want %s", last, assistantEventGoalDone)
	}
	open, err := rig.srv.assistantOpenWork(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := rig.st.SetSeen(ctx, rig.ws, open.keys()); err != nil {
		t.Fatal(err)
	}
	if w, err := rig.srv.wakeAssistant(ctx, rig.ws, assistant.CauseEvents); err != nil || w == nil || w.Status != assistant.WakeFailed {
		t.Fatalf("a finished task with nothing else new = %+v, %v; want a wake-up that reached the agent", w, err)
	}
	w = keyDo(t, rig.h, http.MethodPatch, "/tasks/"+goals[0].Tasks[len(goals[0].Tasks)-1].ID, rig.key, map[string]any{"stage": "done"})
	if w.Code != http.StatusOK {
		t.Fatalf("the assistant finishing a task = %d: %s", w.Code, w.Body.String())
	}
	cfg, _ = rig.st.Get(ctx, rig.ws)
	if last := cfg.PendingEvents[len(cfg.PendingEvents)-1]; last.Kind != assistantEventGoalTask {
		t.Fatalf("a task the assistant finished queues %+v, want %s", last, assistantEventGoalTask)
	}
	if goals, _ = rig.srv.openGoals(ctx, rig.ws); goals[0].Done != 2 || goals[0].state() == before {
		t.Fatalf("a finished task shows in the goal: %+v", goals[0])
	}
	w = tokenDo(t, rig.h, http.MethodPatch, "/assistant/goals/"+g.ID, rig.token, map[string]any{"status": "dropped"})
	if w.Code != http.StatusOK {
		t.Fatalf("an admin dropping a goal = %d: %s", w.Code, w.Body.String())
	}
	if goals, _ = rig.srv.openGoals(ctx, rig.ws); len(goals) != 0 {
		t.Fatalf("still open: %+v", goals)
	}
}

func TestAssistant_HearsWhenAnAgentLeavesAGoalTaskInItsStage(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	ctx := t.Context()
	w := keyDo(t, rig.h, http.MethodPost, "/assistant/goals", rig.key, map[string]any{"title": "Shop", "add_task_ids": []string{rig.a}})
	if w.Code != http.StatusCreated {
		t.Fatalf("POST goal = %d: %s", w.Code, w.Body.String())
	}
	var other string
	goals, err := rig.srv.openGoals(ctx, rig.ws)
	if err != nil {
		t.Fatal(err)
	}
	for _, gt := range goals[0].Tasks {
		if gt.ID != rig.a {
			other = gt.ID
		}
	}
	set := func(id string, status task.RunStatus, instance string) {
		t.Helper()
		stage := task.Stage("in_progress")
		got, err := rig.srv.taskStore.Update(ctx, id, task.Patch{Stage: &stage, Status: &status, CurrentInstance: &instance})
		if err != nil {
			t.Fatal(err)
		}
		if status == task.StatusIdle {
			rig.srv.noteGoalRunEnded(ctx, got)
		}
	}
	fresh := func() (runs []string) {
		t.Helper()
		cfg, _ := rig.st.Get(ctx, rig.ws)
		open, err := rig.srv.assistantOpenWork(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		items, _ := open.split(cfg.SeenItems)
		for _, it := range items {
			if run, ok := strings.CutPrefix(it.Key, "r:"); ok {
				runs = append(runs, run)
			}
		}
		if err := rig.st.SetSeen(ctx, rig.ws, open.keys()); err != nil {
			t.Fatal(err)
		}
		return runs
	}
	run := func(n int) string { return fmt.Sprintf("tasker-task-%s-in_progress-%d", rig.a, n) }

	set(rig.a, task.StatusRunning, run(1))
	set(other, task.StatusRunning, "tasker-task-"+other+"-in_progress-1")
	if got := fresh(); len(got) != 0 {
		t.Fatalf("while both run = %v, want nothing", got)
	}
	set(rig.a, task.StatusIdle, run(1))
	if cfg, _ := rig.st.Get(ctx, rig.ws); len(cfg.PendingEvents) != 1 || cfg.PendingEvents[0].Kind != assistantEventGoalRun {
		t.Fatalf("a run that ended queues an event: %+v", cfg.PendingEvents)
	}
	if got := fresh(); len(got) != 1 || got[0] != run(1) {
		t.Fatalf("one ended while the other runs = %v, want %s", got, run(1))
	}
	if got := fresh(); len(got) != 0 {
		t.Fatalf("already seen = %v, want nothing", got)
	}
	set(other, task.StatusBlocked, "tasker-task-"+other+"-in_progress-1")
	fresh()
	set(rig.a, task.StatusRunning, run(2))
	set(rig.a, task.StatusIdle, run(2))
	if got := fresh(); len(got) != 1 || got[0] != run(2) {
		t.Fatalf("a second run in the same stage, with the other task blocked = %v, want %s", got, run(2))
	}
	set(rig.a, task.StatusIdle, "tasker-task-"+rig.a+"-refinement-3")
	if got := fresh(); len(got) != 0 {
		t.Fatalf("a run of an earlier stage = %v, want nothing", got)
	}
}

func (rig *assistantRig) boardOf(t *testing.T, taskID string) string {
	t.Helper()
	got, err := rig.srv.taskStore.GetRow(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	return got.BoardID
}

func TestAssistant_KnowsWhichWakeUpsFailedSinceItLastFinished(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	ctx := t.Context()
	base := time.Now().Add(-10 * time.Hour).UTC().Truncate(time.Second)
	for i, w := range []struct{ status, detail string }{
		{assistant.WakeFailed, "an older streak"},
		{assistant.WakeStarted, ""},
		{assistant.WakeFailed, "first"},
		{assistant.WakeStarted, ""},
		{assistant.WakeSkipped, "nothing new"},
		{assistant.WakeFailed, "second"},
	} {
		if _, err := rig.st.RecordWake(ctx, assistant.Wake{WorkspaceID: rig.ws, Cause: assistant.CauseEvents,
			Status: w.status, Detail: w.detail, CreatedAt: base.Add(time.Duration(i) * time.Hour)}); err != nil {
			t.Fatal(err)
		}
	}
	details := func(since *time.Time) string {
		t.Helper()
		failed, err := rig.srv.failedWakes(ctx, &assistant.Config{WorkspaceID: rig.ws, FailingSince: since})
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for i := range failed {
			out = append(out, failed[i].Detail)
		}
		return strings.Join(out, ",")
	}
	since := base.Add(2*time.Hour + 20*time.Minute)
	if got := details(&since); got != "second,first" {
		t.Errorf("failed wake-ups = %q, want the two of this streak, newest first", got)
	}
	if got := details(nil); got != "" {
		t.Errorf("failed wake-ups while nothing fails = %q, want none", got)
	}
}

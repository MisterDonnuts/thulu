package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const coreBody = "Make checkout keep the cart.\n\n" +
	"## Goal\n\nThe cart survives a reload.\n\n" +
	"## Investigation\n\nTRACED the reload through cart.go, session.go and 40 files more.\n\n" +
	"## Notas\n\nNOTE-ONLY detail.\n\n" +
	"## Acceptance criteria\n\n- [ ] AC-1 reload keeps items\n"

func coreBriefRig(t *testing.T, stage string) *runScopeRig {
	t.Helper()
	rig := newRunScopeRig(t)
	if w := patchJSONAuth(t, rig.h, "/stages/"+stage, "", map[string]any{"brief_view": "core", "agent_verdict": true}); w.Code != http.StatusOK {
		t.Fatalf("PATCH %s = %d: %s", stage, w.Code, w.Body.String())
	}
	if w := patchJSONAuth(t, rig.h, "/tasks/"+rig.a, rig.token, map[string]any{"body": coreBody}); w.Code != http.StatusOK {
		t.Fatalf("PATCH body = %d: %s", w.Code, w.Body.String())
	}
	if w := moveTask(t, rig.h, rig.token, rig.a, stage); w.Code != http.StatusOK {
		t.Fatalf("move = %d: %s", w.Code, w.Body.String())
	}
	return rig
}

func (rig *runScopeRig) brief(t *testing.T) string {
	t.Helper()
	w := getJSON(t, rig.h, "/tasks/"+rig.a+"/brief", rig.token)
	if w.Code != http.StatusOK {
		t.Fatalf("brief = %d: %s", w.Code, w.Body.String())
	}
	return w.Body.String()
}

// Timestamps come from the daemon's clock; a pause keeps "before the pass" and "after" apart.
func tick() { time.Sleep(5 * time.Millisecond) }

func TestBrief_CoreViewKeepsTheContractAndWhatPeopleSaidSinceTheLastPass(t *testing.T) {
	t.Parallel()
	rig := coreBriefRig(t, "review")
	ctx, store, id := t.Context(), rig.srv.taskStore, rig.a

	old, err := store.AddComment(ctx, id, task.SourceUser, "p@x", "old remark before the pass")
	if err != nil {
		t.Fatal(err)
	}
	tick()
	inst := "reviewer-task-" + id + "-review-1"
	if err := store.RecordEvent(ctx, id, task.EventAgentRunFinished, inst, "agent:reviewer", "review · reviewer",
		map[string]any{"instance_id": inst, "agent": "reviewer", "stage": "review", "exit": 0,
			"heads": map[string]any{"p1": map[string]string{"commit": "abc1234def5678", "tree": "t1"}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddReport(ctx, id, task.SourceAgent, "reviewer", task.ReportKindStageVerdict, "",
		"---\nverdict: kick_back\nheadline: Spec misses the empty cart\nnext: check AC-1 again\n---\nbody", inst); err != nil {
		t.Fatal(err)
	}
	tick()
	if _, err := store.AddComment(ctx, id, task.SourceUser, "p@x", "Keep the old endpoint working."); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PostComment(ctx, task.NewComment{TaskID: id, ThreadID: old.ID, Source: task.SourceUser,
		Author: "q@x", Body: "The old remark is settled: drop it."}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddComment(ctx, id, task.SourceAgent, "reviewer", "agent chatter"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddComment(ctx, id, task.SourceSystem, "", "Stage Review, launched reviewer"); err != nil {
		t.Fatal(err)
	}

	got := rig.brief(t)
	for _, want := range []string{
		"## Your last pass", "`kick_back`", "Spec misses the empty cart", "check AC-1 again",
		"`abc1234`", "git -C /workspace/projects/p1 diff --stat abc1234def5678..HEAD",
		"What people said since your last pass", "what the person said wins",
		"Keep the old endpoint working.", "The old remark is settled: drop it.", "(thread `" + old.ID + "`)",
		"Make checkout keep the cart.", "The cart survives a reload.", "AC-1 reload keeps items",
		"## Not included (ask for it)", "`Investigation` (", "`Notas` (", "`task_sections_get`",
		"3 threads. `task_comments`", "`task_reports`", "`task_updates`",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("core brief lacks %q:\n%s", want, got)
		}
	}
	for _, not := range []string{
		"TRACED the reload", "NOTE-ONLY", "## Discussion", "old remark before the pass", "agent chatter", "launched reviewer",
	} {
		if strings.Contains(got, not) {
			t.Errorf("core brief carries %q:\n%s", not, got)
		}
	}

	// Another column keeps the full brief.
	if w := patchJSONAuth(t, rig.h, "/stages/review", "", map[string]any{"brief_view": ""}); w.Code != http.StatusOK {
		t.Fatalf("PATCH = %d: %s", w.Code, w.Body.String())
	}
	full := rig.brief(t)
	if !strings.Contains(full, "## Discussion") || !strings.Contains(full, "TRACED the reload") || strings.Contains(full, "## Your last pass") {
		t.Errorf("a column without brief_view lost the full brief:\n%s", full)
	}
}

func TestBrief_CoreViewFirstPassReadsSinceTheTaskEnteredTheColumn(t *testing.T) {
	t.Parallel()
	rig := coreBriefRig(t, "review")
	tick()
	if _, err := rig.srv.taskStore.AddComment(t.Context(), rig.a, task.SourceUser, "p@x", "Use the new API."); err != nil {
		t.Fatal(err)
	}
	got := rig.brief(t)
	for _, want := range []string{"has not run on this task before", "since the task entered this column", "Use the new API."} {
		if !strings.Contains(got, want) {
			t.Errorf("core brief lacks %q:\n%s", want, got)
		}
	}
}

func TestBrief_CoreViewSaysTheTaskReturns(t *testing.T) {
	t.Parallel()
	rig := coreBriefRig(t, "in_progress")
	ctx, store, id := t.Context(), rig.srv.taskStore, rig.a
	label := stageLabelFunc(rig.srv.briefBoard(&task.Task{WorkspaceID: rig.ws}))

	if err := store.SetReturnLane(ctx, id, task.ReturnLane{SentTo: "in_progress", ReturnTo: "testing", By: "agent:tester"}); err != nil {
		t.Fatal(err)
	}
	got := rig.brief(t)
	for _, want := range []string{
		"This is a quick round", "goes straight back to " + label("testing"),
		"(passing over " + label("ai_review") + ")", "`scope: grew`",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("core brief lacks %q:\n%s", want, got)
		}
	}

	if err := store.SetReturnLane(ctx, id, task.ReturnLane{SentTo: "in_progress", ReturnTo: "handoff", By: "octopus", Recheck: true}); err != nil {
		t.Fatal(err)
	}
	got = rig.brief(t)
	if want := label("in_progress") + " had not seen the code the task has now"; !strings.Contains(got, want) ||
		strings.Contains(got, "This is a quick round") {
		t.Errorf("recheck brief lacks %q or still reads as a quick round:\n%s", want, got)
	}

	// A lane for another column is not this column's.
	if err := store.SetReturnLane(ctx, id, task.ReturnLane{SentTo: "review", ReturnTo: "testing", By: "agent:tester"}); err != nil {
		t.Fatal(err)
	}
	if got := rig.brief(t); strings.Contains(got, "## Quick round") {
		t.Errorf("a lane sent to another column shows:\n%s", got)
	}
}

func TestTaskUpdates_SinceTheRunStarted(t *testing.T) {
	t.Parallel()
	rig := newRunScopeRig(t)
	ctx, store, id := t.Context(), rig.srv.taskStore, rig.a
	if _, err := store.AddComment(ctx, id, task.SourceUser, "p@x", "before the run"); err != nil {
		t.Fatal(err)
	}
	tick()
	inst := "developer-task-" + id + "-in_progress-9"
	if err := store.RecordEvent(ctx, id, task.EventAgentRunStarted, inst, "agent:developer", "in_progress · developer",
		map[string]string{"instance_id": inst, "agent": "developer", "stage": "in_progress"}); err != nil {
		t.Fatal(err)
	}
	tick()
	if _, err := store.AddComment(ctx, id, task.SourceUser, "p@x", "while it works"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddComment(ctx, id, task.SourceAgent, "developer", "agent note"); err != nil {
		t.Fatal(err)
	}

	type resp struct {
		Since time.Time    `json:"since"`
		Items []taskUpdate `json:"items"`
	}
	decode := func(code int, body []byte) resp {
		t.Helper()
		if code != http.StatusOK {
			t.Fatalf("updates = %d: %s", code, body)
		}
		var r resp
		if err := json.Unmarshal(body, &r); err != nil {
			t.Fatalf("decode: %v (%s)", err, body)
		}
		return r
	}
	texts := func(r resp) []string {
		out := []string{}
		for _, it := range r.Items {
			out = append(out, it.Text)
		}
		return out
	}

	w := keyDo(t, rig.h, http.MethodGet, "/tasks/"+id+"/updates", rig.keyA, nil)
	got := decode(w.Code, w.Body.Bytes())
	if tx := texts(got); len(tx) != 1 || tx[0] != "while it works" || got.Items[0].Kind != updateComment || got.Items[0].Author != "p@x" {
		t.Errorf("the run's updates = %+v, want only the comment made while it works", got.Items)
	}

	w = getJSON(t, rig.h, "/tasks/"+id+"/updates", rig.token)
	if tx := texts(decode(w.Code, w.Body.Bytes())); len(tx) != 2 {
		t.Errorf("a person's updates (last 24 h) = %v, want both comments", tx)
	}
	future := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	w = getJSON(t, rig.h, "/tasks/"+id+"/updates?since="+future, rig.token)
	if tx := texts(decode(w.Code, w.Body.Bytes())); len(tx) != 0 {
		t.Errorf("updates since the future = %v", tx)
	}
	if w := getJSON(t, rig.h, "/tasks/"+id+"/updates?since=yesterday", rig.token); w.Code != http.StatusBadRequest {
		t.Errorf("since=yesterday = %d, want 400", w.Code)
	}
}

func TestStageVerdict_SubmitChecksAndFilesTheVerdict(t *testing.T) {
	t.Parallel()
	rig := newRunScopeRig(t)
	ctx, store, id := t.Context(), rig.srv.taskStore, rig.a
	if w := moveTask(t, rig.h, rig.token, id, "in_progress"); w.Code != http.StatusOK {
		t.Fatalf("move = %d: %s", w.Code, w.Body.String())
	}
	inst := "developer-task-" + id + "-in_progress-17"
	if _, err := store.Update(ctx, id, task.Patch{CurrentInstance: &inst}); err != nil {
		t.Fatal(err)
	}
	submit := func(key string, body map[string]any) (int, string) {
		t.Helper()
		var r *httptest.ResponseRecorder
		if key == "" {
			r = postJSONAuth(t, rig.h, "/tasks/"+id+"/verdict", rig.token, body)
		} else {
			r = keyDo(t, rig.h, http.MethodPost, "/tasks/"+id+"/verdict", key, body)
		}
		var e struct {
			Error string `json:"error"`
		}
		if r.Code >= 400 && json.Unmarshal(r.Body.Bytes(), &e) == nil {
			return r.Code, e.Error
		}
		return r.Code, r.Body.String()
	}
	good := map[string]any{"verdict": "kick_back", "kick_back_to": "refinement", "return": "here",
		"reason": "review_blocking", "headline": "F1 race in debit()", "next": "fix the race",
		"delta": []string{"F1 new", "F2 fixed"}, "body": "F1 race in internal/cart/debit.go:42"}

	if code, body := submit(rig.keyA, good); code != http.StatusBadRequest || !strings.Contains(body, "takes no verdict") {
		t.Errorf("a column without agent_verdict = %d %s, want 400", code, body)
	}
	if w := patchJSONAuth(t, rig.h, "/stages/in_progress", "", map[string]any{"agent_verdict": true}); w.Code != http.StatusOK {
		t.Fatalf("PATCH = %d: %s", w.Code, w.Body.String())
	}

	for _, c := range []struct {
		name string
		body map[string]any
		want []string
	}{
		{"everything wrong", map[string]any{"verdict": "maybe", "return": "there", "scope": "big", "reason": "vibes"},
			[]string{"continue, kick_back or block", `return takes only "here"`, `scope takes only "grew"`,
				"reason vibes is not one of", "body is empty"}},
		{"block without ask", map[string]any{"verdict": "block", "body": "stuck"}, []string{"verdict: block needs ask"}},
		{"a later column", map[string]any{"verdict": "kick_back", "kick_back_to": "ai_review", "body": "x"},
			[]string{"kick_back_to ai_review is not an earlier column", "refinement, review"}},
		{"return with continue", map[string]any{"verdict": "continue", "return": "here", "body": "x"},
			[]string{"return: here goes only with verdict: kick_back"}},
	} {
		code, body := submit(rig.keyA, c.body)
		if code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400: %s", c.name, code, body)
			continue
		}
		for _, want := range c.want {
			if !strings.Contains(body, want) {
				t.Errorf("%s: refusal lacks %q: %s", c.name, want, body)
			}
		}
	}

	auditor := rig.runKey(t, auth.RunScope{TaskID: id, Agent: auth.AuditorAgent, Stage: "in_progress"})
	otherStage := rig.runKey(t, auth.RunScope{TaskID: id, Agent: "reviewer", Stage: "review"})
	olderRun := rig.runKey(t, auth.RunScope{TaskID: id, Agent: "developer", Stage: "in_progress",
		Instance: "developer-task-" + id + "-in_progress-3"})
	for _, c := range []struct {
		name, key string
		want      int
	}{
		{"a person", "", http.StatusForbidden},
		{"the auditor", auditor, http.StatusForbidden},
		{"a run of another stage", otherStage, http.StatusBadRequest},
		{"an older run of the stage", olderRun, http.StatusBadRequest},
	} {
		if code, body := submit(c.key, good); code != c.want {
			t.Errorf("%s = %d, want %d: %s", c.name, code, c.want, body)
		}
	}
	if reports, _ := store.ListReports(ctx, id); len(reports) != 0 {
		t.Fatalf("refused verdicts were filed: %+v", reports)
	}

	code, body := submit(rig.keyA, good)
	if code != http.StatusCreated {
		t.Fatalf("good verdict = %d: %s", code, body)
	}
	reports, err := store.ListReports(ctx, id)
	if err != nil || len(reports) != 1 {
		t.Fatalf("reports = %+v, %v; want the one verdict", reports, err)
	}
	r := reports[0]
	if r.Kind != task.ReportKindStageVerdict || r.InstanceID != inst || r.Author != "developer" || r.Source != task.SourceAgent {
		t.Errorf("verdict filed as %s on %s by %s/%s", r.Kind, r.InstanceID, r.Source, r.Author)
	}
	meta := task.VerdictMetaOf(r.Body)
	if meta == nil || meta.Verdict != "kick_back" || meta.KickBackTo != "refinement" || meta.Reason != "review_blocking" ||
		meta.Headline != "F1 race in debit()" || meta.Next != "fix the race" {
		t.Errorf("filed verdict reads back as %+v:\n%s", meta, r.Body)
	}
	for _, want := range []string{"return: here", "- F1 new", "F1 race in internal/cart/debit.go:42"} {
		if !strings.Contains(r.Body, want) {
			t.Errorf("filed verdict lacks %q:\n%s", want, r.Body)
		}
	}
}

func TestPeopleUpdates_FoldsAMovesReasonAndNamesAnswersAndDefaults(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	answered := at(4)
	tk := &task.Task{
		ID: "t1",
		Comments: []task.Comment{
			{ID: "c0", Source: task.SourceUser, Author: "p@x", Body: "before", CreatedAt: at(-1)},
			{ID: "q1c", Source: task.SourceAgent, Author: "dev", Kind: task.CommentQuestion, Body: "Which currency?", CreatedAt: at(1)},
			{ID: "a1", ParentID: "q1c", Source: task.SourceUser, Author: "p@x", Body: "Euros", CreatedAt: at(2)},
			{ID: "d1", Source: task.SourceUser, Author: "p@x", Kind: task.CommentDecision, Body: "the spec is wrong",
				Meta: &task.CommentMeta{Action: task.DecisionSendBack}, CreatedAt: at(3)},
			{ID: "d2", Source: task.SourceUser, Author: "p@x", Kind: task.CommentDecision, Body: "flaky, not the change",
				Meta: &task.CommentMeta{Action: task.DecisionRelaunch}, CreatedAt: at(5)},
			{ID: "long", Source: task.SourceUser, Author: "p@x", Body: strings.Repeat("x", maxUpdateText+50), CreatedAt: at(6)},
		},
		Questions: []task.Question{
			{ID: "q1", CommentID: "q1c", Payload: task.QuestionPayload{Questions: []task.QuestionItem{{Question: "Which currency?"}}}},
			{ID: "q2", CommentID: "q2c", Delivery: task.QuestionDeliveryDefault, AnsweredBy: "octopus", AnsweredAt: &answered,
				Payload: task.QuestionPayload{Questions: []task.QuestionItem{{Question: "Dark mode too?"}}, Default: "no"}},
		},
	}
	events := []task.WorkflowEvent{
		{Kind: task.EventStageEntered, Actor: "user", CreatedAt: at(3),
			Payload: json.RawMessage(`{"from":"review","to":"refinement","via":"manual","by_person":"true","comment_id":"d1"}`)},
		{Kind: task.EventStageEntered, Actor: "octopus", CreatedAt: at(3),
			Payload: json.RawMessage(`{"from":"refinement","to":"review","via":"auto","by_person":"false"}`)},
		{Kind: task.EventStageSkipAdded, Actor: "p@x", CreatedAt: at(4),
			Payload: json.RawMessage(`{"stage":"testing","reason":"no UI"}`)},
		{Kind: task.EventStageSkipAdded, Actor: "agent:refiner", CreatedAt: at(4),
			Payload: json.RawMessage(`{"stage":"release","reason":"agent's own"}`)},
	}
	label := func(s task.Stage) string { return strings.ToUpper(string(s)) }
	got := peopleUpdates(tk, events, t0, label)

	var kinds []string
	for _, u := range got {
		kinds = append(kinds, u.Kind)
	}
	want := []string{updateAnswer, updateMove, updateSkipAdded, updateDefault, updateDecision, updateComment}
	if strings.Join(kinds, ",") != strings.Join(want, ",") {
		t.Fatalf("kinds = %v, want %v (%+v)", kinds, want, got)
	}
	if u := got[0]; !strings.Contains(u.Text, "Which currency?") || !strings.Contains(u.Text, "Euros") || u.Ref != "q1" || u.ThreadID != "q1c" {
		t.Errorf("answer = %+v", u)
	}
	if u := got[1]; !strings.Contains(u.Text, "REVIEW") || !strings.Contains(u.Text, "REFINEMENT") ||
		!strings.Contains(u.Text, "the spec is wrong") || u.Author != "p@x" {
		t.Errorf("move = %+v, want the reason folded in and the person as author", u)
	}
	if u := got[2]; !strings.Contains(u.Text, "TESTING") || !strings.Contains(u.Text, "no UI") {
		t.Errorf("skip = %+v", u)
	}
	if u := got[3]; !strings.Contains(u.Text, "Dark mode too?") || !strings.Contains(u.Text, "no") || u.Ref != "q2" {
		t.Errorf("default = %+v", u)
	}
	if u := got[4]; !strings.HasPrefix(u.Text, "relaunch: ") {
		t.Errorf("decision = %+v, want the action named", u)
	}
	if u := got[5]; len([]rune(u.Text)) > maxUpdateText+200 || !strings.Contains(u.Text, "task_comments") {
		t.Errorf("a long comment is not cut with a pointer: %d runes", len([]rune(u.Text)))
	}
}

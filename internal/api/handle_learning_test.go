package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/learning"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type scriptedCurator struct {
	learningSource
	answer func() string
}

func (c *scriptedCurator) Asker(context.Context, string, learning.Settings) (learning.Asker, string, error) {
	return c, "anthropic", nil
}

func (c *scriptedCurator) Ask(context.Context, string, string, int) (learning.Answer, error) {
	return learning.Answer{Text: c.answer(), Model: "claude-haiku-5-5", InputTokens: 1200, OutputTokens: 150, CostUSD: 0.002}, nil
}

func withLearning(t *testing.T, srv *Server) *scriptedCurator {
	t.Helper()
	withAgentStore(t, srv)
	st, err := learning.NewStore(srv.settingsStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	srv.SetLearning(st)
	cur := &scriptedCurator{learningSource: learningSource{s: srv}}
	srv.learning.Source = cur
	return cur
}

func TestLearning_MarkCloseReviewApprove(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	cur := withLearning(t, srv)
	ctx := context.Background()
	token, ws := mintWorkspaceUser(t, srv, "learn-a@test.com", "LearnA")
	pid := createProject(t, h, token, "Learn App")
	taskID := createTaskWithProjects(t, h, token, "LR-1 flaky jest", pid)
	runKey, _, err := srv.authStore.MintRunKey(ctx, auth.RunScope{TaskID: taskID, Agent: "dev", Stage: "in_progress", Instance: "run-1"}, ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	mark := map[string]any{"kind": "pitfall", "summary": "Run jest with --maxWorkers=2", "why_useful": "the default runs out of memory here", "scope": "project", "evidence": []string{"npx jest --maxWorkers=2"}}

	w := postJSONAuth(t, h, "/tasks/"+taskID+"/learning/marks", runKey, mark)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"off"`) {
		t.Fatalf("mark with learning off = %d: %s", w.Code, w.Body.String())
	}
	if w := sendJSON(t, h, http.MethodPut, "/learning/settings", runKey, map[string]any{"enabled": true}); w.Code != http.StatusForbidden {
		t.Fatalf("run key PUT settings = %d, want 403", w.Code)
	}
	if w := sendJSON(t, h, http.MethodPut, "/learning/settings", token, map[string]any{"trigger_score": 0}); w.Code != http.StatusBadRequest {
		t.Fatalf("trigger 0 = %d, want 400: %s", w.Code, w.Body.String())
	}
	if w := sendJSON(t, h, http.MethodPut, "/learning/settings", token, map[string]any{"enabled": true, "max_marks_per_run": 2}); w.Code != http.StatusOK {
		t.Fatalf("PUT settings = %d: %s", w.Code, w.Body.String())
	}
	var got struct {
		Settings learning.Settings `json:"settings"`
		Ready    bool              `json:"auto_apply_ready"`
	}
	decodeInto(t, getJSON(t, h, "/learning/settings", token).Body.Bytes(), &got)
	if !got.Settings.Enabled || got.Settings.MaxMarksPerRun != 2 || got.Settings.TriggerScore != 3 || got.Ready {
		t.Fatalf("settings = %+v, auto_apply_ready = %v: a new workspace has no record to trust", got.Settings, got.Ready)
	}

	if w := postJSONAuth(t, h, "/tasks/"+taskID+"/learning/marks", token, mark); w.Code != http.StatusForbidden {
		t.Fatalf("a person's mark = %d, want 403", w.Code)
	}
	if w := postJSONAuth(t, h, "/tasks/"+taskID+"/learning/marks", runKey, map[string]any{"kind": "opinion", "summary": "x", "why_useful": "y", "scope": "project"}); w.Code != http.StatusBadRequest {
		t.Fatalf("bad kind = %d, want 400", w.Code)
	}
	secret := map[string]any{"kind": "fact", "summary": "the key is sk-ant-api03-" + strings.Repeat("b", 30), "why_useful": "y", "scope": "project"}
	if w := postJSONAuth(t, h, "/tasks/"+taskID+"/learning/marks", runKey, secret); w.Code != http.StatusBadRequest {
		t.Fatalf("mark with a key = %d, want 400", w.Code)
	}
	for i, want := range []int{http.StatusCreated, http.StatusCreated, http.StatusTooManyRequests} {
		if w := postJSONAuth(t, h, "/tasks/"+taskID+"/learning/marks", runKey, mark); w.Code != want {
			t.Fatalf("mark %d = %d, want %d: %s", i+1, w.Code, want, w.Body.String())
		}
	}

	_, rv, err := srv.learning.OnTaskClosed(ctx, ws, taskID)
	if err != nil || rv == nil {
		t.Fatalf("close: %v, review %v", err, rv)
	}
	var sig struct {
		Signals []learning.Signal `json:"signals"`
		Score   int               `json:"score"`
	}
	decodeInto(t, getJSON(t, h, "/learning/signals?task_id="+taskID, token).Body.Bytes(), &sig)
	if len(sig.Signals) != 2 || sig.Score != 6 {
		t.Fatalf("signals = %+v", sig)
	}
	cur.answer = func() string {
		return `{"lessons":[{"target_type":"project_rule","target":"` + pid + `","operation":"patch","title":"Limit jest workers",` +
			`"new_text":"- Run jest with --maxWorkers=2.","rationale":"Marked twice","signal_ids":["` + sig.Signals[0].ID + `","` + sig.Signals[1].ID + `"],"confidence":"high"}]}`
	}
	if !srv.learning.RunOne(ctx) {
		t.Fatal("no review ran")
	}

	var list struct {
		Proposals []learning.Proposal `json:"proposals"`
		Pending   int                 `json:"pending"`
	}
	decodeInto(t, getJSON(t, h, "/learning/proposals?status=pending", token).Body.Bytes(), &list)
	if list.Pending != 1 || len(list.Proposals) != 1 || list.Proposals[0].Confidence != learning.ConfidenceHigh {
		t.Fatalf("proposals = %+v", list)
	}
	p := list.Proposals[0]
	if w := getJSON(t, h, "/learning/proposals/count", token); !strings.Contains(w.Body.String(), `"pending":1`) {
		t.Fatalf("count = %s", w.Body.String())
	}
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/approve", runKey, nil); w.Code != http.StatusForbidden {
		t.Fatalf("run key approve = %d, want 403", w.Code)
	}
	other, _ := mintWorkspaceUser(t, srv, "learn-z@test.com", "LearnZ")
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/approve", other, nil); w.Code != http.StatusNotFound {
		t.Fatalf("another workspace approves = %d, want 404", w.Code)
	}
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/approve", token, map[string]any{"text": "- Run jest with --maxWorkers=2 (OOM otherwise)."}); w.Code != http.StatusOK {
		t.Fatalf("approve = %d: %s", w.Code, w.Body.String())
	}
	var view knowledgeView
	decodeInto(t, getJSON(t, h, "/projects/"+pid+"/knowledge", token).Body.Bytes(), &view)
	if strings.TrimSpace(view.Rules) != "- Run jest with --maxWorkers=2 (OOM otherwise)." {
		t.Fatalf("rules = %q", view.Rules)
	}
	var revs []agentstore.Revision
	decodeInto(t, getJSON(t, h, "/projects/"+pid+"/knowledge/revisions?path=rules.md", token).Body.Bytes(), &revs)
	if len(revs) != 1 || !strings.Contains(revs[0].Actor, "proposal:"+p.ID) {
		t.Fatalf("revision = %+v", revs)
	}
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/reject", token, map[string]any{"reason": "late"}); w.Code != http.StatusConflict {
		t.Fatalf("second decision = %d, want 409", w.Code)
	}
	md := getJSON(t, h, "/projects/"+pid+"/knowledge/agents-md", token)
	if !strings.Contains(md.Body.String(), "## Rules") || !strings.Contains(md.Header().Get("Content-Disposition"), "AGENTS.md") {
		t.Fatalf("AGENTS.md = %s", md.Body.String())
	}
	var st learning.Stats
	decodeInto(t, getJSON(t, h, "/learning/stats", token).Body.Bytes(), &st)
	if st.Decided != 1 || st.Acceptance != 1 || st.Reviews != 1 || st.MonthCostUSD != 0.002 {
		t.Fatalf("stats = %+v", st)
	}

	if w := sendJSON(t, h, http.MethodDelete, "/tasks/"+taskID, token, nil); w.Code != http.StatusOK {
		t.Fatalf("delete task = %d: %s", w.Code, w.Body.String())
	}
	if left, _ := srv.learning.Store.Signals(ctx, ws, taskID, time.Time{}); len(left) != 0 {
		t.Fatalf("signals outlived their task: %+v", left)
	}
}

func TestLearning_RejectNeedsAReason(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	withLearning(t, srv)
	token, ws := mintWorkspaceUser(t, srv, "learn-b@test.com", "LearnB")
	p, _, err := srv.learning.Store.AddProposal(context.Background(), learning.Proposal{
		WorkspaceID: ws, TargetType: learning.TargetTeamConvention, Target: "workspace", Operation: learning.OpSuggest,
		Title: "Tabs", NewText: "Use tabs.", Confidence: learning.ConfidenceLow,
	})
	if err != nil {
		t.Fatal(err)
	}
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/reject", token, map[string]any{"reason": "  "}); w.Code != http.StatusBadRequest {
		t.Fatalf("empty reason = %d, want 400", w.Code)
	}
	if w := postJSONAuth(t, h, "/learning/proposals/"+p.ID+"/reject", token, map[string]any{"reason": "we use spaces"}); w.Code != http.StatusOK {
		t.Fatalf("reject = %d: %s", w.Code, w.Body.String())
	}
	got, _ := srv.learning.Store.Proposal(context.Background(), ws, p.ID)
	if got.Status != learning.StatusRejected || got.Reason != "we use spaces" {
		t.Fatalf("proposal = %+v", got)
	}
}

func TestLearning_DelegatedChatDecisionsWaitForThePerson(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	withLearning(t, rig.srv)
	p, _, err := rig.srv.learning.Store.AddProposal(t.Context(), learning.Proposal{
		WorkspaceID: rig.ws, TargetType: learning.TargetTeamConvention, Target: "workspace", Operation: learning.OpSuggest,
		Title: "Squash merges", NewText: "Squash every PR.", Confidence: learning.ConfidenceLow,
	})
	if err != nil {
		t.Fatal(err)
	}
	key := rig.delegatedOn(t)
	a := rig.mustHold(t, tokenDo(t, rig.h, http.MethodPost, "/learning/proposals/"+p.ID+"/approve", key, nil), "approve")
	if !strings.Contains(a.Summary, "Squash merges") {
		t.Fatalf("summary = %q", a.Summary)
	}
	if got, _ := rig.srv.learning.Store.Proposal(t.Context(), rig.ws, p.ID); got.Status != learning.StatusPending {
		t.Fatalf("held approval already decided: %s", got.Status)
	}
	rig.confirm(t, a)
	if got, _ := rig.srv.learning.Store.Proposal(t.Context(), rig.ws, p.ID); got.Status != learning.StatusApproved {
		t.Fatalf("confirmed approval = %s", got.Status)
	}
}

func TestLearning_CuratorAgentDraftsWhenInstalled(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	withLearning(t, srv)
	srv.learning.Source = learningSource{s: srv}
	token, ws := mintWorkspaceUser(t, srv, "curator@test.com", "Curator")
	var got struct {
		Curator curatorView `json:"curator"`
	}
	decodeInto(t, getJSON(t, h, "/learning/settings", token).Body.Bytes(), &got)
	if got.Curator.Via != "none" {
		t.Fatalf("no key and no curator agent: curator = %+v, want none", got.Curator)
	}

	srv.chatSvc.WithAgentSource(fixedAgents{
		{Name: "dev", Type: "dev", ValidStages: []types.Stage{"chat"}},
		{Name: "thulu-curator", Type: "thulu-curator", Kind: types.AgentKindCurator, ValidStages: []types.Stage{"chat"}},
	})
	decodeInto(t, getJSON(t, h, "/learning/settings", token).Body.Bytes(), &got)
	if got.Curator.Via != curatorViaAgent || got.Curator.Name != "thulu-curator" {
		t.Fatalf("curator = %+v, want the curator agent", got.Curator)
	}
	ask, provider, err := learningSource{s: srv}.Asker(context.Background(), ws, learning.Settings{CuratorProfile: "lp_named"})
	if err == nil || ask != nil {
		t.Fatalf("a named profile wins over the agent: asker %T (%s), err %v", ask, provider, err)
	}
}

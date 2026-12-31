package api

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/secrets"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func (f *executorRig) taskRun(t *testing.T, agent string) (key, taskID string) {
	t.Helper()
	created := decode[map[string]any](t, keyDo(t, f.h, http.MethodPost, "/tasks", f.dev, map[string]any{"title": "Checkout " + agent}))
	taskID, _ = created["id"].(string)
	env := decode[evidence.Environment](t, keyDo(t, f.h, http.MethodPost, "/evidence/environments", f.dev,
		map[string]any{"name": "Env " + agent, "base_url": "https://staging.example.com"}))
	pw := "hunter2-staging"
	if _, err := f.store.SetSecrets(t.Context(), f.ws, env.ID, map[string]*string{"QA_PASSWORD": &pw}); err != nil {
		t.Fatal(err)
	}
	if err := f.srv.taskStore.RecordEvent(t.Context(), taskID, task.EventTestCasesAccessGiven, "", "dev", "",
		accessPayload{EnvironmentID: env.ID, Secrets: []string{"QA_PASSWORD"}}); err != nil {
		t.Fatal(err)
	}
	key, _, err := f.srv.authStore.MintRunKey(t.Context(), auth.RunScope{TaskID: taskID, Agent: agent, Stage: "testing"}, f.ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return key, taskID
}

func (f *executorRig) kindTester(t *testing.T, name string, e types.Executor) {
	t.Helper()
	at := types.AgentType{Name: name, Type: name, Kind: types.AgentKindTester, Engine: "claude-code",
		ValidStages: []types.Stage{"testing"}, Tester: types.Tester{Executor: e}}
	if _, err := f.agents.PutAgent(t.Context(), f.srv.catalogTenant(t.Context(), f.ws), agentstore.Agent{AgentType: at}, "test"); err != nil {
		t.Fatal(err)
	}
	f.srv.invalidateCatalog(f.srv.catalogTenant(t.Context(), f.ws))
}

func TestTesterOnATaskAsksItsOwnExecutor(t *testing.T) {
	f := newExecutorRig(t)
	prof := f.profile(t, secrets.LLMProfileInput{Name: "k", Engine: "claude-code", RawKey: "sk-ant-api03-x", IsDefault: true})
	f.kindTester(t, "qa", types.Executor{Kind: types.ExecutorModel, Engine: "claude-code", Profile: prof, Model: "claude-x"})
	key, taskID := f.taskRun(t, "qa")
	f.answer = func(string, map[string]any) (int, string) {
		return http.StatusOK, anthropicReply(`{"done": 0.02, "action": "click"}`)
	}

	w := keyRequest(t, f.h, http.MethodGet, "/executor/context", key, nil, "")
	ctx := decode[map[string]any](t, w)
	if w.Code != http.StatusOK || ctx["kind"] != types.ExecutorModel || ctx["recording"] != false ||
		!strings.HasPrefix(ctx["run"].(string), "run task:"+taskID+":testing:qa") {
		t.Fatalf("context: %d %s", w.Code, w.Body)
	}
	w = keyRequest(t, f.h, http.MethodPost, "/executor/decide", key, decideBody(t), "application/json")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"choice":"click"`) || !strings.Contains(w.Body.String(), `"clicks":"claude-x`) {
		t.Fatalf("decide: %d %s", w.Code, w.Body)
	}
	for _, call := range f.calls {
		if raw := mustJSON(t, call); strings.Contains(string(raw), "hunter2") {
			t.Fatalf("a login the task was given reached the model: %s", raw)
		}
	}
	w = keyDo(t, f.h, http.MethodGet, "/tasks/"+taskID+"/executor-decisions", f.dev, nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"option":"click"`) {
		t.Fatalf("task log: %d %s", w.Code, w.Body)
	}
	var n int
	if err := f.srv.usageStore.DB().QueryRow(`SELECT count(*) FROM delegations WHERE task_id = $1 AND stage = 'testing' AND kind = 'execute'`,
		taskID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("spend: %v %d", err, n)
	}
	if w = keyRequest(t, f.h, http.MethodPost, "/evidence/recording/decide", key, decideBody(t), "application/json"); w.Code != http.StatusForbidden {
		t.Fatalf("old route from a task: %d %s", w.Code, w.Body)
	}
}

func TestOnlyATesterHasAnExecutorOutsideARecording(t *testing.T) {
	f := newExecutorRig(t)
	at := types.AgentType{Name: "dev", Type: "dev", Engine: "claude-code", ValidStages: []types.Stage{"testing"}}
	if _, err := f.agents.PutAgent(t.Context(), f.srv.catalogTenant(t.Context(), f.ws), agentstore.Agent{AgentType: at}, "test"); err != nil {
		t.Fatal(err)
	}
	f.srv.invalidateCatalog(f.srv.catalogTenant(t.Context(), f.ws))
	f.kindTester(t, "qa", types.Executor{})
	devKey, _ := f.taskRun(t, "dev")
	qaKey, _ := f.taskRun(t, "qa")

	for _, c := range []struct {
		name, key, path string
		code            int
		want            string
	}{
		{"an agent that is no tester", devKey, "/executor/decide", http.StatusForbidden, "executor.errors.not_tester"},
		{"its helper", devKey, "/internal/executor/next?wait_ms=0", http.StatusForbidden, "executor.errors.not_tester"},
		{"a tester that clicks itself", qaKey, "/executor/decide", http.StatusForbidden, "executor.errors.tester_clicks"},
		{"a person", f.dev, "/executor/decide", http.StatusForbidden, "executor.errors.run_only"},
	} {
		method := http.MethodPost
		if strings.HasPrefix(c.path, "/internal") {
			method = http.MethodGet
		}
		w := keyRequest(t, f.h, method, c.path, c.key, decideBody(t), "application/json")
		if w.Code != c.code || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
	}
	if w := keyRequest(t, f.h, http.MethodGet, "/executor/context", qaKey, nil, ""); w.Code != http.StatusOK ||
		!strings.Contains(w.Body.String(), `"images":"off"`) {
		t.Fatalf("context of a tester that clicks: %d %s", w.Code, w.Body)
	}
}

func TestTaskRunOfATesterStartsTheHelper(t *testing.T) {
	f := newExecutorRig(t)
	f.profile(t, secrets.LLMProfileInput{Name: "s", Engine: "claude-code", RawKey: "sk-ant-oat01-x", IsDefault: true})
	cli := types.AgentType{Name: "qa", Kind: types.AgentKindTester, Engine: "claude-code",
		Tester: types.Tester{Executor: types.Executor{Kind: types.ExecutorModel, Engine: "claude-code", Model: "haiku"}}}
	env := map[string]string{"TASK_ID": "t1"}
	f.srv.applyExecutor(t.Context(), env, f.ws, &cli)
	if env[envExecutor] != "cli" {
		t.Fatalf("tester env: %v", env)
	}
	plain := types.AgentType{Name: "dev", Engine: "claude-code"}
	other := map[string]string{"TASK_ID": "t1"}
	if f.srv.applyExecutor(t.Context(), other, f.ws, &plain); len(other) != 1 {
		t.Fatalf("an agent that is no tester got a helper: %v", other)
	}
}

func TestTaskBriefNamesTheTestersExecutor(t *testing.T) {
	f := newExecutorRig(t)
	f.kindTester(t, "qa", types.Executor{Kind: types.ExecutorDecision, Provider: "jev"})
	f.kindTester(t, "self", types.Executor{})
	qaKey, taskID := f.taskRun(t, "qa")
	selfKey, selfTask := f.taskRun(t, "self")

	brief := func(key, id string) string {
		w := keyRequest(t, f.h, http.MethodGet, "/tasks/"+id+"/brief", key, nil, "")
		if w.Code != http.StatusOK {
			t.Fatalf("brief: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	if got := brief(qaKey, taskID); !strings.Contains(got, "## Who clicks") || !strings.Contains(got, "Jev makes your clicks") {
		t.Fatalf("a tester with an executor was not told:\n%s", got)
	}
	if strings.Contains(brief(selfKey, selfTask), "## Who clicks") {
		t.Fatal("a tester that clicks itself was told somebody else clicks")
	}
	if strings.Contains(brief(f.dev, taskID), "## Who clicks") {
		t.Fatal("a person's brief names the tester's executor")
	}
}

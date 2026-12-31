package api

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/executor"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/secrets"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type executorRig struct {
	srv      *Server
	h        http.Handler
	store    *evidence.Store
	ws, dev  string
	agents   *agentstore.Store
	provider *httptest.Server

	mu     sync.Mutex
	calls  []map[string]any
	paths  []string
	answer func(path string, body map[string]any) (int, string)
}

func newExecutorRig(t *testing.T) *executorRig {
	t.Helper()
	srv, h, store := evidenceServer(t)
	f := &executorRig{srv: srv, h: h, store: store}
	_, f.ws = registerUserInWorkspace(t, h, "exec@example.com", "E", "")
	f.dev = mintKey(t, srv, f.ws, auth.RoleDeveloper, auth.PermAll)
	srv.SetTokenOptimizer()
	agents, err := agentstore.New(srv.usageStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	srv.SetAgentStore(agents)
	f.agents = agents
	f.provider = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		f.mu.Lock()
		f.calls, f.paths = append(f.calls, body), append(f.paths, r.URL.Path)
		f.mu.Unlock()
		status, out := f.answer(r.URL.Path, body)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, out)
	}))
	t.Cleanup(f.provider.Close)
	srv.SetLLMUpstreams(map[string]string{"anthropic": f.provider.URL, "openai": f.provider.URL + "/v1", "openai-compatible": f.provider.URL})
	return f
}

func (f *executorRig) profile(t *testing.T, in secrets.LLMProfileInput) string {
	t.Helper()
	p, err := f.srv.secretsStore.CreateLLMProfile(t.Context(), f.ws, in)
	if err != nil {
		t.Fatal(err)
	}
	return p.ID
}

func (f *executorRig) tester(t *testing.T, name, engineName string) *types.AgentType {
	t.Helper()
	at := types.AgentType{Name: name, Type: name, Engine: engineName, ValidStages: []types.Stage{types.StageChat}, Tester: types.Tester{On: true}}
	if _, err := f.agents.PutAgent(t.Context(), f.srv.catalogTenant(t.Context(), f.ws), agentstore.Agent{AgentType: at}, "test"); err != nil {
		t.Fatal(err)
	}
	f.srv.invalidateCatalog(f.srv.catalogTenant(t.Context(), f.ws))
	return &at
}

func (f *executorRig) recording(t *testing.T, chat, agent string, e types.Executor) (string, *evidence.Recording) {
	t.Helper()
	env := decode[evidence.Environment](t, keyDo(t, f.h, http.MethodPost, "/evidence/environments", f.dev,
		map[string]any{"name": "Env " + chat, "base_url": "https://staging.example.com"}))
	pw := "hunter2-staging"
	if _, err := f.store.SetSecrets(t.Context(), f.ws, env.ID, map[string]*string{"QA_PASSWORD": &pw}); err != nil {
		t.Fatal(err)
	}
	c := decode[evidence.Case](t, keyDo(t, f.h, http.MethodPost, "/evidence/cases", f.dev, map[string]any{"title": "Buy " + chat}))
	rec, err := f.store.CreateNewCaseRecording(t.Context(), f.ws, c.ID, env.ID, chat, "dev", evidence.RecordingMeta{What: "buy", Executor: e})
	if err != nil {
		t.Fatal(err)
	}
	key, _, err := f.srv.authStore.MintRunKey(t.Context(), auth.RunScope{ChatID: chat, Agent: agent, Stage: "chat"}, f.ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.srv.chatSvc.Runtime().BeginTurn(chat); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.srv.chatSvc.Runtime().EndTurn(chat) })
	return key, rec
}

const pageRef = "screenshot-0123456789"

func decideBody(t *testing.T) []byte {
	t.Helper()
	return mustJSON(t, map[string]any{
		"state": map[string]string{"goal": "buy", "text": "logged in with hunter2-staging", "screenshot": pageRef},
		"questions": map[string]any{
			"done":   map[string]string{"type": "noul", "instructions": "done?"},
			"action": map[string]any{"type": "choice", "instructions": "what?", "criteria": map[string]string{"click": "a", "ask": "b"}},
		},
		"assets": map[string]any{pageRef: map[string]string{"type": "image", "format": "jpg",
			"data_base64": base64.StdEncoding.EncodeToString([]byte("\xff\xd8\xff\xe0 pixels"))}},
	})
}

func (f *executorRig) decide(t *testing.T, key string) *httptest.ResponseRecorder {
	t.Helper()
	return keyRequest(t, f.h, http.MethodPost, "/evidence/recording/decide", key, decideBody(t), "application/json")
}

func anthropicReply(text string) string {
	b, _ := json.Marshal(map[string]any{"model": "claude-x", "content": []map[string]string{{"type": "text", "text": text}},
		"usage": map[string]int{"input_tokens": 900, "output_tokens": 20}})
	return string(b)
}

func openAIReply(text string) string {
	b, _ := json.Marshal(map[string]any{"model": "gpt-x", "choices": []map[string]any{{"message": map[string]string{"content": text}}},
		"usage": map[string]int{"prompt_tokens": 900, "completion_tokens": 20}})
	return string(b)
}

func TestExecutorRouteByCredential(t *testing.T) {
	f := newExecutorRig(t)
	rs, err := runner.NewStore(f.srv.secretsStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	f.srv.SetRunners(rs)
	machines := &machineProfileFixture{srv: f.srv, h: f.h, runners: rs, ws: f.ws}
	key := f.profile(t, secrets.LLMProfileInput{Name: "api key", Engine: "claude-code", RawKey: "sk-ant-api03-x"})
	sub := f.profile(t, secrets.LLMProfileInput{Name: "subscription", Engine: "claude-code", RawKey: "sk-ant-oat01-x"})
	oai := f.profile(t, secrets.LLMProfileInput{Name: "openai", Engine: "codex", RawKey: "sk-openai", IsDefault: true})
	deep := f.profile(t, secrets.LLMProfileInput{Name: "deepseek", Engine: "opencode", RawKey: "ds-1", Model: "deepseek-chat",
		Provider: "openai-compatible", BaseURL: "https://api.deepseek.example"})
	cloud := f.profile(t, secrets.LLMProfileInput{Name: "bedrock", Engine: "claude-code", Provider: "bedrock", Region: "us-east-1",
		RawKey: `{"bedrock_api_key":"b"}`, SmallFastModel: "eu.haiku"})
	mac := f.profile(t, secrets.LLMProfileInput{Name: "mac", Engine: "claude-code", RunnerID: machines.machine(t, f.ws, "mac"), KeyOptional: true})

	bind := func(agent, profile string) *types.AgentType {
		at := f.tester(t, agent, "claude-code")
		if profile != "" {
			if err := f.srv.secretsStore.SetAgentBinding(t.Context(), f.ws, agent, profile, ""); err != nil {
				t.Fatal(err)
			}
		}
		return at
	}
	testers := map[string]*types.AgentType{"host": bind("t-host", ""), "sub": bind("t-sub", sub), "cloud": bind("t-cloud", cloud),
		"mac": bind("t-mac", mac), "oai": bind("t-oai", oai)}
	model := func(engineName, profile string) types.Executor {
		return types.Executor{Kind: types.ExecutorModel, Engine: engineName, Profile: profile, Model: "m"}
	}
	for _, c := range []struct {
		name, tester string
		e            types.Executor
		via, err     string
		oauth        bool
	}{
		{"an API key is called by the daemon", "host", model("claude-code", key), "api", "", false},
		{"another engine's default key", "sub", model("codex", ""), "api", "", false},
		{"a compatible server", "sub", model("opencode", deep), "api", "", false},
		{"an API key for a tester on a machine", "mac", model("codex", oai), "api", "", false},
		{"the host's login", "host", model("claude-code", ""), "cli", "", false},
		{"the tester's own subscription", "sub", model("claude-code", ""), "cli", "", false},
		{"the same, named", "sub", model("claude-code", sub), "cli", "", false},
		{"a subscription for a tester on OpenAI", "oai", model("claude-code", sub), "cli", "", true},
		{"the tester's own cloud", "cloud", model("claude-code", cloud), "cli", "", false},
		{"the tester's own machine", "mac", model("claude-code", ""), "cli", "", false},
		{"a cloud for another tester", "sub", model("claude-code", cloud), "", "executor.errors.only_as_own", false},
		{"a machine for another tester", "sub", model("claude-code", mac), "", "executor.errors.machine_of_another", false},
		{"a subscription never travels to a machine", "mac", model("claude-code", sub), "", "executor.errors.not_on_machine", false},
		{"a credential of another engine", "sub", model("codex", sub), "", "executor.errors.profile_gone", false},
		{"no default credential", "sub", model("opencode", ""), "", "executor.errors.no_default_profile", false},
	} {
		route, err := f.srv.resolveExecutor(t.Context(), f.ws, testers[c.tester], c.e)
		if got := apperr.Code(err); (err != nil || c.err != "") && got != c.err {
			t.Errorf("%s: err = %v, want %q", c.name, err, c.err)
			continue
		}
		if c.err == "" && (route.Via != c.via || (route.oauth != "") != c.oauth || route.Model != "m") {
			t.Errorf("%s: route = %+v", c.name, route)
		}
	}

	w := keyDo(t, f.h, http.MethodGet, "/evidence/executors?agent=t-oai", f.dev, nil)
	got := decode[struct {
		Credentials []executorCredential `json:"credentials"`
		Decision    []decisionOption     `json:"decision"`
	}](t, w)
	if strings.Contains(w.Body.String(), "sk-") || len(got.Credentials) != 6 || !got.Credentials[0].Own || got.Credentials[0].Profile != oai {
		t.Fatalf("picker: %d %s", w.Code, w.Body)
	}
	byName := map[string]executorCredential{}
	for _, c := range got.Credentials {
		byName[c.Name] = c
	}
	if c := byName["subscription"]; !c.Ready || c.Kind != "subscription" || c.Suggested != "sonnet" || c.ListsModels {
		t.Errorf("subscription: %+v", c)
	}
	if c := byName["bedrock"]; c.Ready || c.Reason == "" || c.Kind != "cloud" {
		t.Errorf("cloud: %+v", c)
	}
	if c := byName["deepseek"]; !c.Ready || !c.ListsModels || len(c.Models) != 1 || c.Suggested != "deepseek-chat" {
		t.Errorf("compatible server: %+v", c)
	}
	if len(got.Decision) != 1 || got.Decision[0].Ready || got.Decision[0].Reason == "" {
		t.Errorf("decision models: %+v", got.Decision)
	}
}

func TestExecutorByAPIAnswersInTheDecisionModelsShape(t *testing.T) {
	f := newExecutorRig(t)
	f.tester(t, "t1", "claude-code")
	prof := f.profile(t, secrets.LLMProfileInput{Name: "k", Engine: "claude-code", RawKey: "sk-ant-api03-x", IsDefault: true})
	key, rec := f.recording(t, "chat-api", "t1", types.Executor{Kind: types.ExecutorModel, Engine: "claude-code", Profile: prof, Model: "claude-x"})
	replies := []string{`{"done": 0.02, "action": "press the button"}`, `{"done": 0.02, "action": "click"}`}
	f.answer = func(string, map[string]any) (int, string) {
		r := replies[0]
		if len(replies) > 1 {
			replies = replies[1:]
		}
		return http.StatusOK, anthropicReply(r)
	}
	w := f.decide(t, key)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"choice":"click"`) || !strings.Contains(w.Body.String(), `"noul":0.02`) ||
		!strings.Contains(w.Body.String(), `"input_tokens":1800`) {
		t.Fatalf("decide: %d %s", w.Code, w.Body)
	}
	if len(f.calls) != 2 {
		t.Fatalf("%d calls: an answer that is not an option is asked for once more", len(f.calls))
	}
	sent, _ := json.Marshal(f.calls[0])
	for _, want := range []string{`"type":"image"`, "image/jpeg", "Reply with exactly these keys", "hands of a browser test"} {
		if !strings.Contains(string(sent), want) {
			t.Errorf("the call lacks %q", want)
		}
	}
	if strings.Contains(string(sent), "hunter2") || strings.Contains(string(sent), "temperature") {
		t.Errorf("the call carries a secret or a temperature: %s", sent)
	}
	log, err := f.store.DecisionLog(t.Context(), evidence.DecisionRef{RecordingID: rec.ID}, true)
	if err != nil || len(log) != 1 || !strings.Contains(string(log[0].Entry), `"option": "click"`) {
		t.Fatalf("log: %v %+v", err, log)
	}
	var n int
	var cost float64
	if err := f.srv.usageStore.DB().QueryRow(`SELECT count(*), sum(input_tokens) FROM delegations WHERE chat_id = 'chat-api' AND kind = 'execute' AND status = 'ok'`).Scan(&n, &cost); err != nil || n != 2 || cost != 1800 {
		t.Fatalf("spend: %v %d %v", err, n, cost)
	}

	replies = []string{`no idea`}
	if w = f.decide(t, key); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"noul":0.5`) {
		t.Fatalf("an unreadable reply: %d %s", w.Code, w.Body)
	}
	f.answer = func(string, map[string]any) (int, string) {
		return http.StatusTooManyRequests, `{"error":{"message":"slow down"}}`
	}
	if w = f.decide(t, key); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "slow down") {
		t.Fatalf("a refused call: %d %s", w.Code, w.Body)
	}
}

func TestExecutorGoesOnWithoutPicturesWhenTheModelRefusesThem(t *testing.T) {
	f := newExecutorRig(t)
	f.tester(t, "t1", "claude-code")
	prof := f.profile(t, secrets.LLMProfileInput{Name: "k", Engine: "codex", RawKey: "sk-openai", IsDefault: true})
	key, _ := f.recording(t, "chat-blind", "t1", types.Executor{Kind: types.ExecutorModel, Engine: "codex", Profile: prof, Model: "gpt-x"})
	f.answer = func(_ string, body map[string]any) (int, string) {
		if raw, _ := json.Marshal(body); strings.Contains(string(raw), "image_url") {
			return http.StatusBadRequest, `{"error":{"message":"image input is not supported"}}`
		}
		return http.StatusOK, openAIReply(`{"done": 0.98, "action": "ask"}`)
	}
	for range 2 {
		if w := f.decide(t, key); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"choice":"ask"`) {
			t.Fatalf("decide: %d %s", w.Code, w.Body)
		}
	}
	if len(f.calls) != 3 {
		t.Fatalf("%d calls, want the picture tried once", len(f.calls))
	}
	if f.paths[0] != "/v1/chat/completions" {
		t.Errorf("path = %s", f.paths[0])
	}
}

func TestExecutorByCLIAnswersThroughTheHelper(t *testing.T) {
	f := newExecutorRig(t)
	at := f.tester(t, "t1", "claude-code")
	f.profile(t, secrets.LLMProfileInput{Name: "s", Engine: "claude-code", RawKey: "sk-ant-oat01-x", IsDefault: true})
	e := types.Executor{Kind: types.ExecutorModel, Engine: "claude-code", Model: "sonnet"}
	key, _ := f.recording(t, "chat-cli", "t1", e)

	env := map[string]string{"CHAT_ID": "chat-cli"}
	f.srv.applyExecutor(t.Context(), env, f.ws, at)
	if env[envExecutor] != "cli" || env[envExecutorOAuth] != "" {
		t.Fatalf("env on the tester's own login: %v", env)
	}
	other := map[string]string{"CHAT_ID": "chat-none"}
	if f.srv.applyExecutor(t.Context(), other, f.ws, at); len(other) != 1 {
		t.Fatalf("a chat that records nothing got an executor: %v", other)
	}

	next := func(wait string) *httptest.ResponseRecorder {
		return keyRequest(t, f.h, http.MethodGet, "/internal/executor/next?wait_ms="+wait, key, nil, "")
	}
	if w := next("0"); w.Code != http.StatusNoContent {
		t.Fatalf("no question yet: %d %s", w.Code, w.Body)
	}
	if w := keyRequest(t, f.h, http.MethodGet, "/internal/executor/next", f.dev, nil, ""); w.Code != http.StatusForbidden {
		t.Fatalf("a person's key reads questions: %d", w.Code)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		job := decode[executor.Job](t, next("5000"))
		if job.Model != "sonnet" || job.Engine != "claude-code" || job.Image == nil || strings.Contains(job.Message, "hunter2") {
			t.Errorf("job: %+v", job)
		}
		if w := keyDo(t, f.h, http.MethodPost, "/internal/executor/answer", key, executor.Reply{ID: job.ID,
			Text: `{"done": 0.02, "action": "click"}`, InputTokens: 5, CostUSD: 0.01}); w.Code != http.StatusNoContent {
			t.Errorf("answer: %d %s", w.Code, w.Body)
		}
	}()
	if w := f.decide(t, key); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"choice":"click"`) {
		t.Fatalf("decide: %d %s", w.Code, w.Body)
	}
	wg.Wait()
	if w := keyDo(t, f.h, http.MethodPost, "/internal/executor/answer", key, executor.Reply{ID: "dlg_gone"}); w.Code != http.StatusGone {
		t.Fatalf("a late answer: %d %s", w.Code, w.Body)
	}
	f.srv.executorQueue().HostGrace = 20 * time.Millisecond
	if w := f.decide(t, key); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "host_offline") {
		t.Fatalf("no helper: %d %s", w.Code, w.Body)
	}
}

func TestExecutorModelsComeFromTheProvider(t *testing.T) {
	f := newExecutorRig(t)
	prof := f.profile(t, secrets.LLMProfileInput{Name: "k", Engine: "codex", RawKey: "sk-openai"})
	f.answer = func(string, map[string]any) (int, string) {
		return http.StatusOK, `{"data":[{"id":"gpt-b"},{"id":"gpt-a"}]}`
	}
	for range 2 {
		if w := keyDo(t, f.h, http.MethodGet, "/evidence/executors/models?profile="+prof, f.dev, nil); w.Code != http.StatusOK ||
			!strings.Contains(w.Body.String(), `["gpt-a","gpt-b"]`) {
			t.Fatalf("models: %d %s", w.Code, w.Body)
		}
	}
	if len(f.calls) != 1 || f.paths[0] != "/v1/models" {
		t.Fatalf("calls: %v", f.paths)
	}
	broken := f.profile(t, secrets.LLMProfileInput{Name: "b", Engine: "codex", RawKey: "sk-other"})
	f.answer = func(string, map[string]any) (int, string) { return http.StatusUnauthorized, `{}` }
	if w := keyDo(t, f.h, http.MethodGet, "/evidence/executors/models?profile="+broken, f.dev, nil); w.Code != http.StatusOK ||
		!strings.Contains(w.Body.String(), `"models":[]`) {
		t.Fatalf("a provider that refuses: %d %s", w.Code, w.Body)
	}
	if w := keyDo(t, f.h, http.MethodGet, "/evidence/executors/models?profile=nope", f.dev, nil); w.Code != http.StatusNotFound {
		t.Fatalf("no such profile: %d", w.Code)
	}
}

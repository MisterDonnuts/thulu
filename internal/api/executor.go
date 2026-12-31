package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/llmgateway"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/secrets"
	"github.com/MisterDonnuts/thulu/internal/tester"
	"github.com/MisterDonnuts/thulu/internal/tokenopt"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const (
	executorViaAPI = "api"
	executorViaCLI = "cli"
)

const (
	envExecutor      = "OCTOPUS_EXECUTOR"
	envExecutorOAuth = "OCTOPUS_EXECUTOR_OAUTH_TOKEN"
)

type executorRoute struct {
	Via     string
	Model   string
	Own     bool
	Profile *secrets.LLMProfile
	Engine  string
	oauth   string
}

func (r executorRoute) blindKey() string { return r.Engine + "|" + r.profileID() + "|" + r.Model }

func (r executorRoute) profileID() string {
	if r.Profile == nil {
		return ""
	}
	return r.Profile.ID
}

func (s *Server) resolveExecutor(ctx context.Context, ws string, agent *types.AgentType, e types.Executor) (executorRoute, error) {
	own, err := s.resolveLLMForAgent(ctx, ws, agent.Name, engineOf(agent))
	if err != nil {
		return executorRoute{}, err
	}
	p, isOwn, err := s.executorProfile(ctx, ws, own, e)
	if err != nil {
		return executorRoute{}, err
	}
	route, err := s.routeExecutor(ctx, ws, own, p, isOwn, e.Engine)
	route.Model = e.Model
	return route, err
}

func engineOf(at *types.AgentType) string {
	if at.Engine != "" {
		return at.Engine
	}
	return engine.DefaultName
}

func (s *Server) executorProfile(ctx context.Context, ws string, own secrets.ResolvedLLM, e types.Executor) (*secrets.LLMProfile, bool, error) {
	if e.Profile == "" && e.Engine == own.Engine {
		return s.workspaceProfile(ctx, ws, own.ProfileID), true, nil
	}
	if e.Profile != "" {
		p := s.workspaceProfile(ctx, ws, e.Profile)
		if p == nil || p.Engine != e.Engine {
			return nil, false, apperr.Precondition("executor.errors.profile_gone")
		}
		return p, p.ID == own.ProfileID, nil
	}
	if s.secretsStore == nil {
		return nil, false, apperr.Precondition("executor.errors.no_default_profile", "engine", e.Engine)
	}
	p, err := s.secretsStore.DefaultLLMProfile(ctx, ws, e.Engine)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil, false, apperr.Precondition("executor.errors.no_default_profile", "engine", e.Engine)
	}
	return p, false, err
}

func (s *Server) routeExecutor(ctx context.Context, ws string, own secrets.ResolvedLLM,
	p *secrets.LLMProfile, isOwn bool, engineName string,
) (executorRoute, error) {
	out := executorRoute{Own: isOwn, Profile: p, Engine: engineName}
	if p != nil && p.RunnerID == "" {
		if _, _, _, err := s.workerProfile(ctx, ws, p.ID); err == nil {
			out.Via = executorViaAPI
			return out, nil
		}
	}
	out.Via = executorViaCLI
	if !engineAnswers(engineName) {
		return out, apperr.Precondition("executor.errors.engine_cannot_answer", "engine", engineName)
	}
	if isOwn {
		return out, nil
	}
	switch {
	case p == nil:
		return out, apperr.Precondition("executor.errors.profile_gone")
	case p.RunnerID != "":
		return out, apperr.Precondition("executor.errors.machine_of_another")
	case !s.claudeSubscriptionKey(ctx, ws, p) || p.Engine != tokenopt.CLIEngine:
		return out, apperr.Precondition("executor.errors.only_as_own")
	case own.RunnerID != "":
		return out, apperr.Precondition("executor.errors.not_on_machine")
	}
	token, err := s.secretsStore.GetLLMProfileCredential(ctx, ws, p.ID)
	if err != nil {
		return out, err
	}
	out.oauth = token
	return out, nil
}

func engineAnswers(name string) bool {
	eng, err := engine.Get(name)
	return err == nil && eng.Capabilities().Answers
}

func (s *Server) applyExecutor(ctx context.Context, env map[string]string, ws string, at *types.AgentType) {
	if at == nil {
		return
	}
	run := tester.Run{}
	chatID := env["CHAT_ID"]
	if s.evidenceStore != nil && chatID != "" {
		if e, open := s.evidenceStore.OpenRecordingExecutor(ctx, chatID); open {
			run.Recording = &e
		}
	}
	if run.Recording == nil && !at.IsTester() {
		return
	}
	candidates := []types.Executor{tester.Executor(at, run)}
	if run.Recording != nil {
		candidates = append(candidates, types.Executor{Kind: types.ExecutorModel, Engine: engineOf(at), Model: at.Model})
	}
	var route executorRoute
	for _, one := range candidates {
		if one.Kind != types.ExecutorModel {
			continue
		}
		got, err := s.resolveExecutor(ctx, ws, at, one)
		if err != nil {
			logx.Warn(err, "executor.log.unusable", "run", chatID+env["TASK_ID"])
			continue
		}
		if route = got; route.Via == executorViaCLI {
			break
		}
	}
	if route.Via != executorViaCLI {
		return
	}
	env[envExecutor] = executorViaCLI
	if route.oauth != "" {
		env[envExecutorOAuth] = route.oauth
	}
}

type executorCredential struct {
	Engine      string   `json:"engine"`
	EngineLabel string   `json:"engine_label"`
	Profile     string   `json:"profile"`
	Name        string   `json:"name"`
	Kind        string   `json:"kind"`
	Own         bool     `json:"own"`
	Default     bool     `json:"default"`
	Ready       bool     `json:"ready"`
	Reason      string   `json:"reason,omitempty"`
	Via         string   `json:"via,omitempty"`
	Models      []string `json:"models"`
	Suggested   string   `json:"suggested_model"`
	ListsModels bool     `json:"lists_models"`
}

type decisionOption struct {
	Provider string `json:"provider"`
	Label    string `json:"label"`
	Ready    bool   `json:"ready"`
	Reason   string `json:"reason,omitempty"`
}

func (s *Server) registerExecutorRoutes(mux *http.ServeMux, rr roleGate) {
	s.registerExecutorPickerRoutes(mux, rr)
	s.registerDecideRoutes(mux, rr)
}

func (s *Server) handleExecutors(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	name := strings.TrimSpace(r.URL.Query().Get("agent"))
	agent, found := s.agentTypeByName(ws, name)
	if !found {
		writeErrKey(w, r, http.StatusNotFound, "api.agents.errors.not_in_catalog")
		return
	}
	creds, err := s.executorCredentials(ctx, ws, &agent)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	jevSet, err := s.evidenceStore.GetJevSettings(ctx, ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	jevOption := decisionOption{Provider: types.DecisionProviderJev, Ready: jevSet.Configured,
		Label: executorLabel(ctx, types.Executor{Kind: types.ExecutorDecision, Provider: types.DecisionProviderJev})}
	if !jevSet.Configured {
		jevOption.Reason = i18n.TCtx(ctx, "evidence.errors.jev_not_configured")
	}
	writeJSON(w, http.StatusOK, map[string]any{"credentials": creds, "decision": []decisionOption{jevOption}})
}

func (s *Server) executorCredentials(ctx context.Context, ws string, agent *types.AgentType) ([]executorCredential, error) {
	own, err := s.resolveLLMForAgent(ctx, ws, agent.Name, engineOf(agent))
	if err != nil {
		return nil, err
	}
	var profiles []*secrets.LLMProfile
	if s.secretsStore != nil {
		if profiles, err = s.secretsStore.ListLLMProfiles(ctx, ws); err != nil {
			return nil, err
		}
	}
	out := []executorCredential{}
	if own.ProfileID == "" {
		out = append(out, s.executorCredential(ctx, ws, own, nil, true))
	}
	for _, p := range profiles {
		if engineRegistered(ctx, p.Engine) {
			out = append(out, s.executorCredential(ctx, ws, own, p, p.ID == own.ProfileID))
		}
	}
	rank := func(c executorCredential) int {
		switch {
		case c.Own:
			return 0
		case c.Ready:
			return 1
		}
		return 2
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i]) < rank(out[j]) })
	return out, nil
}

func engineRegistered(ctx context.Context, name string) bool {
	_, ok := engineByName(ctx, name)
	return ok
}

func (s *Server) executorCredential(ctx context.Context, ws string, own secrets.ResolvedLLM, p *secrets.LLMProfile, isOwn bool) executorCredential {
	engineName := own.Engine
	if p != nil {
		engineName = p.Engine
	}
	desc, _ := engineByName(ctx, engineName)
	c := executorCredential{Engine: engineName, EngineLabel: desc.Label, Own: isOwn, Kind: "host",
		Models: slices.Clone(desc.Models), Suggested: desc.ExecutorModel}
	route, err := s.routeExecutor(ctx, ws, own, p, isOwn, engineName)
	if err != nil {
		c.Reason = apperr.LocalizeCtx(ctx, err)
	} else {
		c.Ready, c.Via = true, route.Via
	}
	if p == nil {
		return c
	}
	c.Profile, c.Name, c.Default, c.Kind = p.ID, p.Name, p.IsDefault, s.credentialKind(ctx, ws, p)
	c.ListsModels = route.Via == executorViaAPI
	if p.BaseURL != "" || (p.Provider != "" && p.Provider != desc.Provider) {
		c.Models, c.Suggested = []string{}, ""
	}
	for _, m := range []string{p.SmallFastModel, p.Model} {
		if m != "" && !slices.Contains(c.Models, m) {
			c.Models = append(c.Models, m)
		}
	}
	if p.SmallFastModel != "" {
		c.Suggested = p.SmallFastModel
	}
	if c.Suggested == "" && len(c.Models) > 0 {
		c.Suggested = c.Models[0]
	}
	return c
}

func (s *Server) credentialKind(ctx context.Context, ws string, p *secrets.LLMProfile) string {
	switch {
	case p.RunnerID != "":
		return "machine"
	case p.Federation != nil:
		return "federation"
	case engine.IsCloudProvider(p.Provider):
		return "cloud"
	case s.claudeSubscriptionKey(ctx, ws, p):
		return "subscription"
	}
	return "api_key"
}

const (
	modelListTTL     = 10 * time.Minute
	modelListTimeout = 8 * time.Second
	modelListMax     = 500
	modelListBytes   = 4 << 20
)

type modelList struct {
	models []string
	at     time.Time
}

func (s *Server) handleExecutorModels(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	p := s.workspaceProfile(r.Context(), ws, r.URL.Query().Get("profile"))
	if p == nil {
		writeErrKey(w, r, http.StatusNotFound, "api.llm.errors.profile_not_found")
		return
	}
	models, err := s.profileModels(r.Context(), ws, p)
	if err != nil {
		logx.Warn(err, "executor.log.models_failed", "profile", p.ID)
		models = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": models})
}

func (s *Server) profileModels(ctx context.Context, ws string, p *secrets.LLMProfile) ([]string, error) {
	key := p.ID + "@" + p.UpdatedAt.UTC().Format(time.RFC3339Nano)
	if v, ok := s.executorModels.Load(key); ok {
		if l, isList := v.(modelList); isList && time.Since(l.at) < modelListTTL {
			return l.models, nil
		}
	}
	desc, _ := engineByName(ctx, p.Engine)
	rawKey, err := s.secretsStore.GetLLMProfileCredential(ctx, ws, p.ID)
	if err != nil {
		return nil, err
	}
	target, path, ok, err := s.profileKeyTarget(desc, p, rawKey)
	if err != nil || !ok {
		return []string{}, err
	}
	models, err := fetchModels(ctx, target, path)
	if err != nil {
		return nil, err
	}
	s.executorModels.Store(key, modelList{models: models, at: time.Now()})
	return models, nil
}

func fetchModels(ctx context.Context, target llmgateway.Target, path string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, modelListTimeout)
	defer cancel()
	resp, err := llmgateway.Get(ctx, target, path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, apperr.Unavailable("executor.errors.models_status", "status", resp.StatusCode)
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, modelListBytes)).Decode(&list); err != nil {
		return nil, err
	}
	out := []string{}
	for _, m := range list.Data {
		if m.ID != "" && len(out) < modelListMax {
			out = append(out, m.ID)
		}
	}
	sort.Strings(out)
	return out, nil
}

func (s *Server) executorReady(ctx context.Context, ws string, agent *types.AgentType, e types.Executor) error {
	if err := e.Validate(engineKnown(ctx)); err != nil {
		return err
	}
	switch e.Kind {
	case types.ExecutorDecision:
		set, err := s.evidenceStore.GetJevSettings(ctx, ws)
		if err != nil {
			return err
		}
		if !set.Configured {
			return apperr.Precondition("evidence.errors.jev_not_configured")
		}
	case types.ExecutorModel:
		_, err := s.resolveExecutor(ctx, ws, agent, e)
		return err
	}
	return nil
}

func executorImages(e types.Executor, jevSet *evidence.JevSettings) string {
	switch e.Kind {
	case types.ExecutorModel:
		return evidence.JevImagesAlways
	case types.ExecutorDecision:
		return jevSet.Images
	}
	return evidence.JevImagesOff
}

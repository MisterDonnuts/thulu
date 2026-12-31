package api

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const (
	newCaseWhatMax        = 4000
	newCaseTitleMax       = 120
	newCaseAccountMax     = 80
	newCaseFeatureNameMax = 60
)

const (
	canSaveOK            = "ok"
	canSaveReplayPending = "replay_pending"
	canSaveReplayFailed  = "replay_failed"
	canSaveReplayStale   = "replay_stale"
	canSaveNotOpen       = "not_open"
	canSaveNotDraft      = "not_draft"
)

func (s *Server) registerTestsNewCaseRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("POST /evidence/recordings", rr(auth.RoleDeveloper, s.handleCreateNewCase))
	mux.HandleFunc("GET /evidence/recordings", rr(auth.RoleViewer, s.handleListNewCases))
	mux.HandleFunc("GET /evidence/recordings/{id}", rr(auth.RoleViewer, s.handleGetNewCase))
	mux.HandleFunc("PUT /evidence/recordings/{id}/executor", rr(auth.RoleDeveloper, s.handleSwitchExecutor))
	mux.HandleFunc("POST /evidence/recordings/{id}/save", rr(auth.RoleDeveloper, s.handleSaveNewCase))
	mux.HandleFunc("DELETE /evidence/recordings/{id}", rr(auth.RoleDeveloper, s.handleDiscardNewCase))
}

type newCaseAccount struct {
	Label   string   `json:"label"`
	Secrets []string `json:"secrets"`
}

type newCaseRequest struct {
	ProjectID     string          `json:"project_id"`
	EnvironmentID string          `json:"environment_id"`
	What          string          `json:"what"`
	Account       *newCaseAccount `json:"account"`
	From          *struct {
		TaskID     string `json:"task_id"`
		TestCaseID string `json:"test_case_id"`
	} `json:"from"`
	FeatureID string          `json:"feature_id"`
	Agent     string          `json:"agent"`
	Executor  *types.Executor `json:"executor"`
}

type newCasePlan struct {
	ws        string
	author    auth.Author
	projectID string
	project   string
	env       *evidence.Environment
	what      string
	acct      newCaseAccount
	featureID string
	from      *task.TestCase
	fromTask  string
	agentType string
	agentName string
	executor  types.Executor
}

func (s *Server) handleCreateNewCase(w http.ResponseWriter, r *http.Request) {
	plan, ok := s.checkNewCase(w, r)
	if !ok {
		return
	}
	s.startNewCase(w, r, plan)
}

func (s *Server) checkNewCase(w http.ResponseWriter, r *http.Request) (*newCasePlan, bool) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return nil, false
	}
	if s.chatSvc == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.evidence.errors.chat_unavailable")
		return nil, false
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return nil, false
	}
	var body newCaseRequest
	if !decodeBody(w, r, &body) {
		return nil, false
	}
	p, ok := s.projectForCaller(w, r, body.ProjectID)
	if !ok {
		return nil, false
	}
	env, ok := s.evidenceEnv(w, r, ws, body.EnvironmentID)
	if !ok || !allowedOn(w, r, env, evidence.ActionRecord) {
		return nil, false
	}
	plan := &newCasePlan{ws: ws, author: author, projectID: p.ID, project: p.Name, env: env,
		what: strings.TrimSpace(body.What), featureID: body.FeatureID}
	if err := s.validateNewCasePlan(r.Context(), plan, body.Account); err != nil {
		writeEvidenceErr(w, r, err)
		return nil, false
	}
	if body.From != nil && body.From.TestCaseID != "" && !s.newCaseFrom(w, r, plan, body.From.TaskID, body.From.TestCaseID) {
		return nil, false
	}
	if !s.newCaseCrew(w, r, plan, &body) {
		return nil, false
	}
	return plan, true
}

func (s *Server) newCaseCrew(w http.ResponseWriter, r *http.Request, plan *newCasePlan, body *newCaseRequest) bool {
	at, ok := s.newCaseAgent(w, r, plan.ws, strings.TrimSpace(body.Agent))
	if !ok {
		return false
	}
	plan.agentType, plan.agentName = at.typ, at.name
	ctx := r.Context()
	if body.Executor != nil {
		plan.executor = body.Executor.Normalize()
	} else if at.agent != nil {
		plan.executor = at.agent.Tester.Executor.OrSame(engineKnown(ctx))
	}
	if plan.executor.Same() {
		return true
	}
	tester := at.agent
	if tester == nil {
		tester = &types.AgentType{Name: at.name, Type: at.typ}
	}
	if err := s.executorReady(ctx, plan.ws, tester, plan.executor); err != nil {
		if body.Executor != nil {
			writeEvidenceErr(w, r, err)
			return false
		}
		plan.executor = types.Executor{}
	}
	return true
}

func (s *Server) validateNewCasePlan(ctx context.Context, plan *newCasePlan, account *newCaseAccount) error {
	if plan.env.Kind == evidence.KindSandbox {
		return apperr.Conflict("api.evidence_new_case.errors.sandbox_env", "env", plan.env.Label())
	}
	if !evidence.CaseRunsOn(plan.projectID, *plan.env) {
		return apperr.Conflict("api.evidence_new_case.errors.env_not_for_project", "env", plan.env.Label())
	}
	acct, err := validateNewCase(plan.what, account, plan.env)
	if err != nil {
		return err
	}
	plan.acct = acct
	if plan.featureID != "" && !s.activeFeatureOf(ctx, plan.ws, plan.projectID, plan.featureID) {
		return apperr.Invalid("api.evidence_new_case.errors.feature_unknown")
	}
	return nil
}

func (s *Server) newCaseFrom(w http.ResponseWriter, r *http.Request, plan *newCasePlan, taskID, testCaseID string) bool {
	ctx := r.Context()
	t, ok := s.taskForCaller(w, r, taskID)
	if !ok {
		return false
	}
	tc, err := s.taskStore.GetTestCase(ctx, t.ID, testCaseID)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return false
	}
	if key, found := s.evidenceStore.LibraryCaseFromTestCase(ctx, plan.ws, tc.ID); found {
		writeEvidenceErr(w, r, apperr.Conflict("api.evidence_new_case.errors.case_from_task_exists", "key", key))
		return false
	}
	plan.from, plan.fromTask = tc, s.taskLabel(ctx, t)
	return true
}

func (s *Server) startNewCase(w http.ResponseWriter, r *http.Request, plan *newCasePlan) {
	ctx := r.Context()
	draft := evidence.Case{ProjectID: plan.projectID, Title: draftTitle(plan.what), Description: plan.what,
		State: evidence.StateDraft, FeatureID: plan.featureID}
	if plan.from != nil {
		draft.SourceTestCaseID = plan.from.ID
	}
	c, err := s.evidenceStore.CreateCase(ctx, plan.ws, plan.author.Name, draft)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	chatID := ""
	fail := func(err error) {
		if chatID != "" {
			logx.Warn(s.chatSvc.DeleteChat(ctx, chatID), "api.evidence.log.drop_recording_chat_failed", "chat", chatID)
		}
		if _, paths, derr := s.evidenceStore.DeleteCase(ctx, plan.ws, c.ID); derr == nil {
			removeEvidenceFiles(paths)
		}
		writeError(w, r, apperr.Status(err), err)
	}
	title := i18n.TCtx(ctx, "api.evidence_new_case.chat_title", "project", plan.project)
	ch, err := s.chatSvc.CreateChat(ctx, plan.ws, plan.agentType, "", title, chatCreator(r, plan.author))
	if err != nil {
		fail(err)
		return
	}
	chatID = ch.ID
	rec, err := s.evidenceStore.CreateNewCaseRecording(ctx, plan.ws, c.ID, plan.env.ID, ch.ID, plan.author.Name,
		evidence.RecordingMeta{What: plan.what, AccountLabel: plan.acct.Label, AccountSecrets: plan.acct.Secrets,
			Executor: plan.executor})
	if err != nil {
		fail(err)
		return
	}
	msg := newCaseInstructions(r, plan.env, plan.what, plan.acct, plan.from, plan.fromTask, plan.executor)
	brief := map[string]string{"brief": "evidence_new_case", "env": plan.env.Label(),
		"what": plan.what, "tester": plan.agentName, "executor": executorLabel(ctx, plan.executor)}
	if _, err := s.chatSvc.PostMessageWith(ctx, ch.ID, plan.author.Name, msg, brief); err != nil {
		fail(err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"recording": map[string]any{"id": rec.ID, "chat_id": ch.ID, "status": rec.Status,
			"mode": evidence.RecordingModeNew, "environment_id": plan.env.ID, "executor": plan.executor},
		"case":  map[string]string{"id": c.ID, "key": c.Key},
		"agent": map[string]string{"type": plan.agentType, "name": plan.agentName},
	})
}

func validateNewCase(what string, in *newCaseAccount, env *evidence.Environment) (newCaseAccount, error) {
	acct := newCaseAccount{Secrets: []string{}}
	if what == "" {
		return acct, apperr.Invalid("api.evidence_new_case.errors.what_required")
	}
	if utf8.RuneCountInString(what) > newCaseWhatMax {
		return acct, apperr.Invalid("api.evidence_new_case.errors.what_too_long", "max", newCaseWhatMax)
	}
	if in == nil {
		return acct, nil
	}
	acct.Label = strings.TrimSpace(in.Label)
	if utf8.RuneCountInString(acct.Label) > newCaseAccountMax {
		return acct, apperr.Invalid("api.evidence_new_case.errors.account_label_too_long", "max", newCaseAccountMax)
	}
	known := map[string]bool{}
	for _, n := range env.SecretNames {
		known[n] = true
	}
	for _, n := range in.Secrets {
		if !known[n] {
			return acct, apperr.Invalid("api.evidence_new_case.errors.account_secret_unknown", "name", n)
		}
		if !containsString(acct.Secrets, n) {
			acct.Secrets = append(acct.Secrets, n)
		}
	}
	return acct, nil
}

type pickedAgent struct {
	typ, name string
	agent     *types.AgentType
}

func (s *Server) newCaseAgent(w http.ResponseWriter, r *http.Request, ws, want string) (pickedAgent, bool) {
	ctx := r.Context()
	agents, agentType := s.recordingAgents(ctx, ws)
	if want != "" {
		i := slices.IndexFunc(agents, func(a recordingAgent) bool { return a.Name == want })
		if i < 0 {
			writeErrKey(w, r, http.StatusPreconditionFailed, "api.evidence_new_case.errors.not_a_tester", "agent", want)
			return pickedAgent{}, false
		}
		agentType = agents[i].Type
	}
	if agentType == "" {
		writeErrKey(w, r, http.StatusPreconditionFailed, "api.evidence.errors.no_agent")
		return pickedAgent{}, false
	}
	at := s.lookupAgentType(ws, agentType)
	if at == nil {
		return pickedAgent{typ: agentType, name: agentType}, true
	}
	if s.taskDispatcher != nil {
		if readyErr := s.taskDispatcher.LLMReady(ctx, ws, at, at.Name); readyErr != nil {
			writeError(w, r, http.StatusPreconditionFailed, readyErr)
			return pickedAgent{}, false
		}
	}
	if stage := string(types.StageChat); !s.agentHasPrompt(ctx, ws, at.Name, stage) {
		writeError(w, r, http.StatusPreconditionFailed,
			apperr.Precondition("chatruntime.errors.no_prompt", "agent", at.Name, "stage", stage))
		return pickedAgent{}, false
	}
	name := at.Name
	if name == "" {
		name = agentType
	}
	return pickedAgent{typ: agentType, name: name, agent: at}, true
}

func (s *Server) activeFeatureOf(ctx context.Context, ws, projectID, id string) bool {
	f, err := s.evidenceStore.GetFeature(ctx, ws, id)
	return err == nil && f.ProjectID == projectID && f.Status == evidence.FeatureActive
}

func (s *Server) taskLabel(ctx context.Context, t *task.Task) string {
	if s.evidenceStore.TaskRef != nil {
		if key, _ := s.evidenceStore.TaskRef(ctx, t.ID); key != "" {
			return key
		}
	}
	return t.Title
}

func draftTitle(what string) string {
	for _, line := range strings.Split(what, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return cutRunes(line, newCaseTitleMax)
		}
	}
	return ""
}

func cutRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func newCaseInstructions(r *http.Request, env *evidence.Environment, what string, acct newCaseAccount,
	from *task.TestCase, fromTask string, clicks types.Executor) string {
	ctx := r.Context()
	var b strings.Builder
	b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.intro", "env", env.Label(), "url", env.BaseURL))
	b.WriteString("\n\n**" + i18n.TCtx(ctx, "api.evidence_new_case.brief.what") + "**\n" + what + "\n\n")
	if len(acct.Secrets) > 0 {
		label := acct.Label
		if label == "" {
			label = strings.Join(acct.Secrets, ", ")
		}
		b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.account", "label", label, "names", strings.Join(acct.Secrets, ", ")))
	} else {
		b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.no_account"))
	}
	b.WriteString("\n\n")
	if from != nil {
		b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.from", "tc", from.Key+" · "+from.Title, "task", fromTask))
		for _, part := range []struct{ key, text string }{
			{"api.evidence.recording.steps", from.Steps},
			{"api.evidence.recording.expected", from.Expected},
		} {
			if strings.TrimSpace(part.text) != "" {
				b.WriteString("\n\n**" + i18n.TCtx(ctx, part.key) + "**\n" + strings.TrimSpace(part.text))
			}
		}
		b.WriteString("\n\n")
	}
	if clicks.Same() {
		b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.howto"))
	} else {
		b.WriteString(i18n.TCtx(ctx, "api.evidence_new_case.brief.howto_executor", "executor", executorLabel(ctx, clicks)))
	}
	return b.String()
}

func (s *Server) newCaseRecording(w http.ResponseWriter, r *http.Request) (string, *evidence.Recording, *evidence.RecordingMeta, bool) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return "", nil, nil, false
	}
	if !s.chatRequired(w, r) {
		return "", nil, nil, false
	}
	rec, meta, err := s.evidenceStore.GetRecording(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return "", nil, nil, false
	}
	c, err := s.chatSvc.Store().GetChat(r.Context(), rec.ChatID)
	if err != nil || c == nil || c.WorkspaceID != ws || !c.VisibleTo(chatViewer(r)) {
		writeEvidenceErr(w, r, apperr.NotFound("evidence.recordings.errors.not_found", "id", rec.ID))
		return "", nil, nil, false
	}
	return ws, rec, meta, true
}

func (s *Server) handleListNewCases(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok || !s.chatRequired(w, r) {
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	projectID := r.URL.Query().Get("project_id")
	if projectID != "" {
		if _, ok := s.projectForCaller(w, r, projectID); !ok {
			return
		}
	}
	recs, metas, err := s.evidenceStore.ListOpenNewRecordings(ctx, ws, projectID, author.Name)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	viewer := chatViewer(r)
	out := []map[string]any{}
	for i := range recs {
		rec := &recs[i]
		if ch, chErr := s.chatSvc.Store().GetChat(ctx, rec.ChatID); chErr != nil || ch == nil || !ch.VisibleTo(viewer) {
			continue
		}
		c, cErr := s.evidenceStore.GetCase(ctx, ws, rec.CaseID, false)
		if cErr != nil {
			continue
		}
		out = append(out, map[string]any{
			"id": rec.ID, "chat_id": rec.ChatID,
			"case":          map[string]string{"id": c.ID, "key": c.Key, "title": c.Title},
			"environment":   s.newCaseEnvRef(ctx, ws, rec.EnvironmentID),
			"account_label": metas[i].AccountLabel,
			"created_at":    rec.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"recordings": out})
}

func (s *Server) newCaseEnvRef(ctx context.Context, ws, envID string) evidence.EnvRef {
	e, err := s.evidenceStore.GetEnvironment(ctx, ws, envID)
	if err != nil {
		return evidence.EnvRef{ID: envID}
	}
	return s.envRefOf(ctx, e)
}

func (s *Server) envRefOf(ctx context.Context, e *evidence.Environment) evidence.EnvRef {
	return evidence.EnvRef{ID: e.ID, Label: e.Label(), Kind: e.Kind, IsProduction: s.evidenceEnvIsProduction(ctx, e)}
}

type newCaseReplay struct {
	Replay   map[string]any `json:"replay"`
	Proposal map[string]any `json:"proposal"`
	CanSave  map[string]any `json:"can_save"`
	run      *evidence.Run
	current  bool
}

func (s *Server) newCaseState(ctx context.Context, ws string, rec *evidence.Recording, meta *evidence.RecordingMeta, c *evidence.Case) newCaseReplay {
	st := newCaseReplay{}
	if meta.ReplayBatchID != "" {
		st.Replay = s.replayOf(ctx, ws, meta.ReplayBatchID, c, &st)
	}
	switch {
	case rec.Status != evidence.RecordingOpen || meta.Mode != evidence.RecordingModeNew:
		st.CanSave = canSave(canSaveNotOpen)
	case c.State != evidence.StateDraft:
		st.CanSave = canSave(canSaveNotDraft)
	case st.run == nil || st.run.Outcome == "":
		st.CanSave = canSave(canSaveReplayPending)
	case !st.current:
		st.CanSave = canSave(canSaveReplayStale)
	case st.run.Outcome != evidence.OutcomePass:
		st.CanSave = canSave(canSaveReplayFailed)
	default:
		st.CanSave = canSave(canSaveOK)
	}
	if st.run != nil && st.run.Outcome != "" {
		st.Proposal = s.newCaseProposal(ctx, ws, meta, c, st.run)
	}
	return st
}

func canSave(code string) map[string]any {
	return map[string]any{"allowed": code == canSaveOK, "code": code}
}

func (s *Server) replayOf(ctx context.Context, ws, batchID string, c *evidence.Case, st *newCaseReplay) map[string]any {
	b, err := s.evidenceStore.GetBatch(ctx, ws, batchID)
	if err != nil {
		return nil
	}
	out := map[string]any{"batch_id": b.ID, "status": b.Status, "run": nil, "current": false}
	runs, err := s.evidenceStore.ListRuns(ctx, evidence.RunFilter{WorkspaceID: ws, BatchID: b.ID, CaseID: c.ID, Limit: 1})
	if err != nil || len(runs) == 0 {
		return out
	}
	run := &runs[0]
	st.run = run
	st.current = c.TakeUpdatedAt == nil || !run.CreatedAt.Before(*c.TakeUpdatedAt)
	out["current"] = st.current
	writes := run.Writes
	if writes == nil {
		writes = []evidence.Write{}
	}
	out["run"] = map[string]any{"id": run.ID, "status": run.Status, "outcome": run.Outcome, "duration_ms": run.DurationMS,
		"checks": run.Checks, "failures": run.Failures, "writes": writes, "video_id": run.VideoID,
		"poster_id": run.PosterID, "finished_at": run.FinishedAt}
	return out
}

func (s *Server) newCaseProposal(ctx context.Context, ws string, meta *evidence.RecordingMeta, c *evidence.Case, run *evidence.Run) map[string]any {
	var take json.RawMessage
	if full, err := s.evidenceStore.GetCase(ctx, ws, c.ID, true); err == nil {
		take = full.Take
	}
	verdict := evidence.ProdSafe(take, []*evidence.Run{run})
	args := verdict.Args
	if args == nil {
		args = map[string]any{}
	}
	prod, other := s.projectEnvRefs(ctx, ws, c.ProjectID)
	return map[string]any{
		"feature":         s.proposedFeature(ctx, ws, meta, c),
		"safe_for_prod":   verdict.Safe,
		"safe_reason":     map[string]any{"code": verdict.Code, "args": args},
		"production_envs": prod,
		"other_envs":      other,
		"collections":     s.proposedCollections(ctx, ws, c.ProjectID, verdict.Safe),
	}
}

func (s *Server) proposedFeature(ctx context.Context, ws string, meta *evidence.RecordingMeta, c *evidence.Case) map[string]string {
	features, err := s.evidenceStore.ListFeatures(ctx, ws, c.ProjectID)
	if err != nil {
		features = nil
	}
	if name := strings.TrimSpace(meta.FeatureName); name != "" {
		for i := range features {
			if features[i].Status == evidence.FeatureActive && strings.EqualFold(features[i].Name, name) {
				return map[string]string{"id": features[i].ID, "name": features[i].Name}
			}
		}
		return map[string]string{"id": "", "name": name}
	}
	for i := range features {
		if c.FeatureID != "" && features[i].ID == c.FeatureID {
			return map[string]string{"id": features[i].ID, "name": features[i].Name}
		}
	}
	return nil
}

func (s *Server) projectEnvRefs(ctx context.Context, ws, projectID string) (prod, other []evidence.EnvRef) {
	prod, other = []evidence.EnvRef{}, []evidence.EnvRef{}
	envs, err := s.evidenceStore.ListEnvironments(ctx, ws, projectID)
	if err != nil {
		return prod, other
	}
	for i := range envs {
		if envs[i].Kind == evidence.KindSandbox {
			continue
		}
		if ref := s.envRefOf(ctx, &envs[i]); ref.IsProduction {
			prod = append(prod, ref)
		} else {
			other = append(other, ref)
		}
	}
	return prod, other
}

func (s *Server) proposedCollections(ctx context.Context, ws, projectID string, safe bool) []map[string]any {
	out := []map[string]any{}
	list, err := s.evidenceStore.ListCollections(ctx, ws, projectID)
	if err != nil {
		return out
	}
	for i := range list {
		col := &list[i]
		checked, locked := false, false
		switch {
		case col.Mode == evidence.ModeAll:
			checked, locked = true, true
		case col.Trigger == evidence.CollectionOnDeploy:
			checked = safe
		}
		out = append(out, map[string]any{"id": col.ID, "name": col.Name, "mode": col.Mode, "trigger": col.Trigger,
			"schedule": col.Schedule, "schedule_tz": col.ScheduleTZ, "schedule_preset": col.SchedulePreset,
			"next_run_at": col.NextRunAt, "environments": col.Environments, "checked": checked, "locked": locked})
	}
	return out
}

func (s *Server) handleGetNewCase(w http.ResponseWriter, r *http.Request) {
	ws, rec, meta, ok := s.newCaseRecording(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	c, err := s.evidenceStore.GetCase(ctx, ws, rec.CaseID, false)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	st := s.newCaseState(ctx, ws, rec, meta, c)
	writeJSON(w, http.StatusOK, map[string]any{
		"recording": map[string]any{"id": rec.ID, "status": rec.Status, "mode": meta.Mode,
			"executor": meta.Executor, "clicks": executorLabel(ctx, meta.Executor),
			"what": meta.What, "tester": s.recordingTesterName(ctx, ws, rec.ChatID),
			"chat_id":     rec.ChatID,
			"environment": s.newCaseEnvRef(ctx, ws, rec.EnvironmentID), "account_label": meta.AccountLabel,
			"created_by": rec.CreatedBy, "created_at": rec.CreatedAt},
		"case": map[string]any{"id": c.ID, "key": c.Key, "title": c.Title, "state": c.State, "has_take": c.HasTake,
			"take_updated_at": c.TakeUpdatedAt, "source_test_case_id": c.SourceTestCaseID},
		"replay":   st.Replay,
		"proposal": st.Proposal,
		"can_save": st.CanSave,
	})
}

func (s *Server) recordingTesterName(ctx context.Context, ws, chatID string) string {
	c, err := s.chatSvc.Store().GetChat(ctx, chatID)
	if err != nil || c == nil {
		return ""
	}
	if at, aerr := s.chatSvc.AgentType(ws, c.AgentType); aerr == nil && at != nil {
		return at.Name
	}
	return c.AgentType
}

type newCaseSave struct {
	FeatureID      string   `json:"feature_id"`
	NewFeatureName string   `json:"new_feature_name"`
	SafeForProd    bool     `json:"safe_for_prod"`
	CollectionIDs  []string `json:"collection_ids"`
	Title          string   `json:"title"`
}

type saveWarning struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (s *Server) handleSaveNewCase(w http.ResponseWriter, r *http.Request) {
	author, ok := requirePerson(w, r, "api.evidence_new_case.labels.save")
	if !ok {
		return
	}
	ws, rec, meta, ok := s.newCaseRecording(w, r)
	if !ok {
		return
	}
	var body newCaseSave
	if !decodeBody(w, r, &body) {
		return
	}
	ctx := r.Context()
	c, err := s.evidenceStore.GetCase(ctx, ws, rec.CaseID, false)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	switch s.newCaseState(ctx, ws, rec, meta, c).CanSave["code"] {
	case canSaveOK:
	case canSaveNotOpen, canSaveNotDraft:
		writeEvidenceErr(w, r, apperr.Conflict("api.evidence_new_case.errors.not_open"))
		return
	default:
		writeEvidenceErr(w, r, apperr.Precondition("api.evidence_new_case.errors.not_verified"))
		return
	}
	saved, err := s.evidenceStore.UpdateCase(ctx, ws, c.ID, author.Name, body.patch())
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}

	warnings := []saveWarning{}
	warn := func(err error) {
		warnings = append(warnings, saveWarning{Code: apperr.Code(err), Message: apperr.LocalizeCtx(ctx, err)})
	}
	cols, added := s.addToCollections(ctx, ws, author.Name, saved, body.CollectionIDs, warn)
	logx.Warn(s.evidenceStore.MarkRecordingSaved(ctx, rec.ID), "api.evidence.log.recording_save_failed", "recording", rec.ID)
	if saved.SourceTestCaseID != "" {
		if rErr := s.evidenceStore.ResolveCandidatesForTestCase(ctx, ws, saved.SourceTestCaseID, saved.ID, author.Name); rErr != nil {
			warn(rErr)
		}
	}
	runs := []map[string]any{}
	for i := range cols {
		col := &cols[i]
		if col.Mode == evidence.ModeAll || containsString(added, col.ID) {
			runs = append(runs, map[string]any{"collection_id": col.ID, "name": col.Name, "trigger": col.Trigger,
				"next_run_at": col.NextRunAt, "environments": col.Environments})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"case":     map[string]string{"id": saved.ID, "key": saved.Key, "title": saved.Title},
		"runs":     runs,
		"warnings": warnings,
	})
}

func (b newCaseSave) patch() evidence.CasePatch {
	library, safe := evidence.StateLibrary, b.SafeForProd
	p := evidence.CasePatch{State: &library, SafeForProd: &safe, ByPerson: true}
	if t := strings.TrimSpace(b.Title); t != "" {
		p.Title = &t
	}
	if name := strings.TrimSpace(b.NewFeatureName); name != "" {
		p.NewFeatureName = &name
	} else {
		id := b.FeatureID
		p.FeatureID = &id
	}
	return p
}

func (s *Server) addToCollections(ctx context.Context, ws, author string, c *evidence.Case, ids []string,
	warn func(error)) (cols []evidence.Collection, added []string) {
	cols, err := s.evidenceStore.ListCollections(ctx, ws, c.ProjectID)
	if err != nil {
		warn(err)
		return nil, nil
	}
	pick := map[string]bool{}
	for i := range cols {
		if cols[i].Mode == evidence.ModePick {
			pick[cols[i].ID] = true
		}
	}
	for _, id := range ids {
		if pick[id] && !containsString(added, id) {
			added = append(added, id)
		}
	}
	if len(added) == 0 {
		return cols, nil
	}
	if _, err := s.evidenceStore.SetMembership(ctx, ws, author, []string{c.ID}, added, nil); err != nil {
		warn(err)
		return cols, nil
	}
	return cols, added
}

func (s *Server) handleDiscardNewCase(w http.ResponseWriter, r *http.Request) {
	ws, rec, _, ok := s.newCaseRecording(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	c, err := s.evidenceStore.GetCase(ctx, ws, rec.CaseID, false)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if c.State != evidence.StateDraft {
		writeEvidenceErr(w, r, apperr.Conflict("api.evidence_new_case.errors.not_draft", "key", c.Key))
		return
	}
	s.chatSvc.CancelTurn(rec.ChatID)
	if cerr := s.evidenceStore.CloseRecording(ctx, rec.ID); cerr != nil {
		writeEvidenceErr(w, r, cerr)
		return
	}
	_, paths, err := s.evidenceStore.DeleteCase(ctx, ws, c.ID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	removeEvidenceFiles(paths)
	logx.Warn(s.chatSvc.DeleteChat(ctx, rec.ChatID), "api.evidence.log.drop_recording_chat_failed", "chat", rec.ChatID)
	w.WriteHeader(http.StatusNoContent)
}

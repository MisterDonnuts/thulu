package api

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/knowledge"
	"github.com/MisterDonnuts/thulu/internal/learning"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const (
	maxMarkSummary  = 500
	maxMarkEvidence = 5
	maxEvidenceLine = 300
	maxRejectReason = 500
	proposalRoute   = "/learning/proposals/{id}/"
)

func (s *Server) SetLearning(st *learning.Store) {
	if st == nil {
		return
	}
	s.learning = &learning.Service{Store: st, Source: learningSource{s: s}}
}

func (s *Server) StartLearning(ctx context.Context) {
	if s.learning != nil {
		go s.learning.Run(ctx)
	}
}

func (s *Server) kickLearning(ctx context.Context, t *task.Task) {
	if s.learning == nil || t.WorkspaceID == "" {
		return
	}
	bg := context.WithoutCancel(ctx)
	go func() {
		_, _, err := s.learning.OnTaskClosed(bg, t.WorkspaceID, t.ID)
		logx.Warn(err, "api.learning.log.close_failed", "task", t.ID)
	}()
}

func (s *Server) learningReady(w http.ResponseWriter, r *http.Request) (string, bool) {
	if s.learning == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.learning.errors.unavailable")
		return "", false
	}
	return s.workspaceIDFromRequest(w, r)
}

func writeLearningErr(w http.ResponseWriter, r *http.Request, err error) {
	writeError(w, r, statusForStoreErr(err), err)
}

func (s *Server) handleAddLearningMark(w http.ResponseWriter, r *http.Request) {
	if s.learning == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.learning.errors.unavailable")
		return
	}
	scope := auth.APIKeyRunScope(r.Context())
	if scope.TaskID == "" || scope.TaskID != r.PathValue("id") {
		writeErrKey(w, r, http.StatusForbidden, "api.learning.errors.marks_from_runs")
		return
	}
	t, ok := s.taskForCaller(w, r, scope.TaskID)
	if !ok {
		return
	}
	var m learning.Mark
	if !decodeBody(w, r, &m) {
		return
	}
	if !validMark(&m) {
		writeLearningErr(w, r, learning.ErrMarkInvalid)
		return
	}
	set, err := s.learning.Store.Settings(r.Context(), t.WorkspaceID)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	if !set.Enabled || !set.MarksEnabled {
		writeJSON(w, http.StatusOK, map[string]any{"status": "off", "marks_left": 0})
		return
	}
	runID := firstNonEmpty(scope.Instance, scope.Agent+"|"+scope.Stage)
	sg, left, err := s.learning.Store.AddMark(r.Context(), learning.Signal{
		WorkspaceID: t.WorkspaceID, TaskID: t.ID, Agent: scope.Agent, Stage: scope.Stage,
		Evidence: learning.Evidence{Mark: &m},
	}, runID, set.MaxMarksPerRun)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": sg.ID, "marks_left": left})
}

var markKinds = []string{learning.MarkProcedure, learning.MarkFact, learning.MarkPitfall}

func validMark(m *learning.Mark) bool {
	m.Summary, m.WhyUseful = strings.TrimSpace(m.Summary), strings.TrimSpace(m.WhyUseful)
	kept := m.Evidence[:0]
	for _, e := range m.Evidence {
		if e = strings.TrimSpace(e); e != "" && len(kept) < maxMarkEvidence {
			kept = append(kept, clipBytes(e, maxEvidenceLine))
		}
	}
	m.Evidence = kept
	return slices.Contains(markKinds, m.Kind) && (m.Scope == learning.ScopeProject || m.Scope == learning.ScopeGeneral) &&
		m.Summary != "" && m.WhyUseful != "" && utf8.RuneCountInString(m.Summary) <= maxMarkSummary &&
		agentstore.ScanForSecrets([]byte(m.Summary+"\n"+m.WhyUseful+"\n"+strings.Join(m.Evidence, "\n"))) == nil
}

func (s *Server) handleLearningSignals(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	taskID := r.URL.Query().Get("task_id")
	if taskID == "" {
		writeErrKey(w, r, http.StatusBadRequest, "api.learning.errors.task_required")
		return
	}
	if _, ok := s.taskForCaller(w, r, taskID); !ok {
		return
	}
	signals, err := s.learning.Store.Signals(r.Context(), ws, taskID, time.Time{})
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	reviews, err := s.learning.Store.Reviews(r.Context(), ws, taskID, 20)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	if signals == nil {
		signals = []learning.Signal{}
	}
	if reviews == nil {
		reviews = []learning.Review{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"signals": signals, "reviews": reviews, "score": learning.Score(signals), "weights": learning.Weights,
	})
}

func (s *Server) handleListProposals(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	list, err := s.learning.Store.Proposals(r.Context(), learning.ProposalFilter{
		WorkspaceID: ws, Status: q.Get("status"), TargetType: learning.TargetType(q.Get("target_type")),
		Target: q.Get("target"), Limit: limitParam(r, 100, 500),
	})
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	for i := range list {
		s.withRecurrence(r.Context(), &list[i])
	}
	pending, err := s.learning.Store.CountPending(r.Context(), ws)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"proposals": list, "pending": pending})
}

func (s *Server) handleCountProposals(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	n, err := s.learning.Store.CountPending(r.Context(), ws)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"pending": n})
}

func (s *Server) withRecurrence(ctx context.Context, p *learning.Proposal) {
	if p.Status != learning.StatusApproved || p.DecidedAt == nil {
		return
	}
	n, err := s.learning.Store.Recurrences(ctx, p.WorkspaceID, p.FingerprintSet(), *p.DecidedAt, p.TaskIDs)
	if err != nil {
		logx.Warn(err, "api.learning.log.recurrence", "proposal", p.ID)
		return
	}
	p.Recurred = &n
}

func (s *Server) handleGetProposal(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	p, err := s.learning.Store.Proposal(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	s.withRecurrence(r.Context(), &p)
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleApproveProposal(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	var body struct {
		Text string `json:"text"`
	}
	if !decodeOptionalBody(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Text)
	if text != "" && agentstore.ScanForSecrets([]byte(text)) != nil {
		writeLearningErr(w, r, agentstore.ErrSecretInBody)
		return
	}
	p, err := s.learning.Approve(r.Context(), ws, r.PathValue("id"), actorID(r), text)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	if kind, owner, path, ok := proposalFile(&p); ok {
		s.auditContentChange(r, s.catalogTenant(r.Context(), ws), kind, owner, path, agentstore.ActionUpdated, "")
	}
	s.auditProposal(r, audit.KindLearningProposalApproved, &p, i18n.Text("api.learning.audit.approved", "title", p.Title))
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleRejectProposal(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if reason == "" || utf8.RuneCountInString(reason) > maxRejectReason {
		writeErrKey(w, r, http.StatusBadRequest, "api.learning.errors.reason_required", "max", maxRejectReason)
		return
	}
	p, err := s.learning.Reject(r.Context(), ws, r.PathValue("id"), actorID(r), reason)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	s.auditProposal(r, audit.KindLearningProposalRejected, &p, i18n.Text("api.learning.audit.rejected", "title", p.Title))
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) auditProposal(r *http.Request, kind audit.EventKind, p *learning.Proposal, summary string) {
	if s.auditStore == nil {
		return
	}
	s.auditStore.LogRequest(r, kind, p.ID, "learning_proposal", summary,
		map[string]string{"target_type": string(p.TargetType), "target": p.Target, "operation": p.Operation})
}

func proposalFile(p *learning.Proposal) (kind, owner, path string, ok bool) {
	switch p.TargetType {
	case learning.TargetProjectRule:
		return knowledge.Kind, p.Target, knowledge.RulesPath, true
	case learning.TargetProjectDoc:
		return knowledge.Kind, p.Target, knowledge.DocPath(p.Name), true
	case learning.TargetSkill:
		return agentstore.KindSkill, p.Target, agentstore.SkillPromptFile, true
	case learning.TargetGatesProfile, learning.TargetAgentPrompt, learning.TargetTeamConvention:
	}
	return "", "", "", false
}

func (s *Server) handleGetLearningSettings(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	set, err := s.learning.Store.Settings(r.Context(), ws)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	st, err := s.learning.Store.Stats(r.Context(), ws, time.Now().UTC())
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings": set, "defaults": learning.DefaultSettings(),
		"month_cost_usd": st.MonthCostUSD, "auto_apply_ready": learning.Trusted(st),
		"curator": s.curatorRoute(r.Context(), ws, set),
	})
}

type curatorView struct {
	Via   string `json:"via"`
	Name  string `json:"name,omitempty"`
	Model string `json:"model,omitempty"`
}

func (s *Server) curatorRoute(ctx context.Context, ws string, set learning.Settings) curatorView {
	ask, _, err := learningSource{s}.Asker(ctx, ws, set)
	if err != nil {
		return curatorView{Via: "none"}
	}
	switch a := ask.(type) {
	case agentCurator:
		return curatorView{Via: curatorViaAgent, Name: a.at.Name}
	case curatorAsker:
		return curatorView{Via: "profile", Name: a.profile, Model: a.model}
	}
	return curatorView{Via: "none"}
}

func (s *Server) handlePutLearningSettings(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	set, err := s.learning.Store.Settings(r.Context(), ws)
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	if !decodeBody(w, r, &set) {
		return
	}
	set.CuratorProfile, set.CuratorModel = strings.TrimSpace(set.CuratorProfile), strings.TrimSpace(set.CuratorModel)
	if set.CuratorProfile != "" && s.workspaceProfile(r.Context(), ws, set.CuratorProfile) == nil {
		writeErrKey(w, r, http.StatusBadRequest, "api.learning.errors.profile_not_found")
		return
	}
	if err := s.learning.Store.PutSettings(r.Context(), ws, actorID(r), set); err != nil {
		writeLearningErr(w, r, err)
		return
	}
	if s.auditStore != nil {
		s.auditStore.LogRequest(r, audit.KindLearningSettingsUpdated, ws, "learning", i18n.Text("api.learning.audit.settings_updated"),
			map[string]string{"enabled": strconv.FormatBool(set.Enabled), "auto_apply": strconv.FormatBool(set.AutoApply)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": set})
}

func (s *Server) handleLearningStats(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return
	}
	st, err := s.learning.Store.Stats(r.Context(), ws, time.Now().UTC())
	if err != nil {
		writeLearningErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleExportAgentsMD(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	rules, err := store.Rules(r.Context(), tenant, proj.ID)
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	docs, err := store.Docs(r.Context(), tenant, proj.ID)
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")            //i18n:ignore HTTP header value
	w.Header().Set("Content-Disposition", `attachment; filename="AGENTS.md"`) //i18n:ignore HTTP header value
	_, _ = w.Write([]byte(knowledge.AgentsMD(proj.Name, string(rules.Body), docs)))
}

func heldLearningDecision(route string) bool {
	return route == proposalRoute+"approve" || route == proposalRoute+"reject"
}

func (s *Server) describeHeldProposal(w http.ResponseWriter, r *http.Request, route string) (string, bool) {
	ws, ok := s.learningReady(w, r)
	if !ok {
		return "", false
	}
	p, err := s.learning.Store.Proposal(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeLearningErr(w, r, err)
		return "", false
	}
	if strings.HasSuffix(route, "/reject") {
		return i18n.Text("api.chats.labels.held_proposal_reject", "title", p.Title), true
	}
	return i18n.Text("api.chats.labels.held_proposal_approve", "title", p.Title), true
}

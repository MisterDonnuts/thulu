package api

import (
	"context"
	"encoding/json"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/knowledge"
	"github.com/MisterDonnuts/thulu/internal/learning"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/secrets"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/tokenopt"
	"github.com/MisterDonnuts/thulu/internal/types"
	"github.com/MisterDonnuts/thulu/internal/usage"
)

type learningSource struct{ s *Server }

const (
	maxRunSteps        = 400
	maxNoteBytes       = 1500
	curatorFallback    = "claude-haiku-5-5" //i18n:ignore model id
	curatorViaAgent    = "agent"            //i18n:ignore provider id
	curatorTurnTimeout = 15 * time.Minute
)

func (ls learningSource) Facts(ctx context.Context, ws, taskID string, since time.Time) (*learning.Facts, error) {
	s := ls.s
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil {
		return nil, err
	}
	if t == nil || t.WorkspaceID != ws {
		return nil, task.ErrNotFound
	}
	f := &learning.Facts{WorkspaceID: ws, TaskID: t.ID, Title: t.Title, ProjectIDs: t.ProjectIDs, Outcome: learning.OutcomeDone}
	if len(t.MergeSHAs) > 0 {
		f.Outcome = learning.OutcomeMerged
	}
	f.Runs = ls.runs(ctx, ws, t, since)
	if f.Questions, err = ls.questions(ctx, taskID, since); err != nil {
		return nil, err
	}
	comments, err := s.taskStore.ListComments(ctx, taskID)
	if err != nil {
		return nil, err
	}
	events, err := s.taskStore.ListEvents(ctx, taskID)
	if err != nil {
		return nil, err
	}
	approvals, err := s.taskStore.ListApprovals(ctx, taskID)
	if err != nil {
		return nil, err
	}
	f.Corrections = corrections(comments, approvals, since)
	f.Kickbacks = kickbacks(events, comments)
	f.Cuts = runnerCuts(events, since)
	f.Rounds = len(f.Kickbacks) + 1
	f.Known = ls.known(ctx, ws, t, f.Runs)
	return f, nil
}

func agentName(sess *usage.Session) string {
	if sess.AgentType != "" {
		return sess.AgentType
	}
	return sess.Agent
}

func (ls learningSource) runs(ctx context.Context, ws string, t *task.Task, since time.Time) []learning.Run {
	s := ls.s
	if s.usageStore == nil {
		return nil
	}
	logsDir := ""
	if d := s.usageStore.DataDir(); d != "" {
		logsDir = filepath.Join(d, "logs")
	}
	sessions := s.usageStore.SessionsForTask(ctx, usage.InWorkspace(ws), t.ID)
	out := make([]learning.Run, 0, len(sessions))
	for i := range sessions {
		sess := &sessions[i]
		if !sess.StartedAt.After(since) {
			continue
		}
		r := learning.Run{
			SessionID: sess.ID, Agent: agentName(sess), Stage: sess.Stage, ProjectID: sess.ProjectID,
			Started: sess.StartedAt, Finished: sess.FinishedAt, CostUSD: sess.CostUSD,
		}
		if r.ProjectID == "" && len(t.ProjectIDs) == 1 {
			r.ProjectID = t.ProjectIDs[0]
		}
		r.Steps = ls.logSteps(logsDir, sess)
		if r.Steps == nil {
			r.Steps = ls.eventSteps(ctx, sess.ID)
		}
		r.Skills = loadedSkills(r.Steps)
		out = append(out, r)
	}
	slices.SortFunc(out, func(a, b learning.Run) int { return a.Started.Compare(b.Started) })
	return out
}

func (ls learningSource) logSteps(logsDir string, sess *usage.Session) []learning.Step {
	if logsDir == "" || sess.LogsFile == "" {
		return nil
	}
	eng, err := engine.Get(sess.Engine)
	if err != nil {
		return nil
	}
	rc, err := runLogOpener(logsDir, sess)()
	if err != nil {
		return nil
	}
	defer func() { _ = rc.Close() }()
	return stepsFromEvents(eng.ParseStream(io.LimitReader(rc, 64<<20)))
}

func stepsFromEvents(events func(func(engine.Event) bool)) []learning.Step {
	steps := []learning.Step{}
	byID := map[string]int{}
	for ev := range events {
		switch ev.Kind {
		case engine.EventToolUse:
			if len(steps) >= maxRunSteps {
				continue
			}
			byID[ev.ToolUseID] = len(steps)
			steps = append(steps, learning.Step{
				Turn: len(steps) + 1, At: ev.TS, Tool: ev.ToolName, Kind: usage.ClassifyTool(ev.ToolName),
				Input: usage.InputSummary(ev.ToolName, ev.ToolInput),
			})
		case engine.EventToolResult:
			i, ok := byID[ev.ToolUseID]
			if !ok {
				continue
			}
			steps[i].IsError = ev.IsError
			if ev.IsError {
				steps[i].Result = strings.TrimSpace(ev.ResultHead + "\n" + ev.ResultTail)
			}
		default:
		}
	}
	return steps
}

func (ls learningSource) eventSteps(ctx context.Context, sessionID string) []learning.Step {
	evs, err := ls.s.usageStore.ToolEventsForSession(ctx, sessionID)
	if err != nil {
		logx.Warn(err, "api.learning.log.tool_events", "session", sessionID)
		return nil
	}
	out := make([]learning.Step, 0, min(len(evs), maxRunSteps))
	for i := range evs {
		if i >= maxRunSteps {
			break
		}
		e := &evs[i]
		input := e.InputSummary
		if e.SkillName != "" {
			input = e.SkillName
		}
		out = append(out, learning.Step{Turn: i + 1, At: e.TS, Tool: e.ToolName, Kind: e.ToolKind, Input: input, IsError: e.IsError})
	}
	return out
}

func loadedSkills(steps []learning.Step) []string {
	var out []string
	for i := range steps {
		st := &steps[i]
		name := ""
		switch {
		case st.Tool == "Skill": //i18n:ignore engine tool name
			name = st.Input
		case strings.HasPrefix(st.Input, knowledge.SkillsDir):
			name, _, _ = strings.Cut(strings.TrimPrefix(st.Input, knowledge.SkillsDir), "/")
		}
		if name != "" && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

func (ls learningSource) questions(ctx context.Context, taskID string, since time.Time) ([]learning.Answered, error) {
	qs, err := ls.s.taskStore.ListQuestions(ctx, taskID)
	if err != nil {
		return nil, err
	}
	var out []learning.Answered
	for i := range qs {
		q := &qs[i]
		if q.AnsweredAt == nil || !q.AnsweredAt.After(since) || q.Answers == nil {
			continue
		}
		var asked, answered []string
		for j, item := range q.Payload.Questions {
			asked = append(asked, item.Question)
			for _, a := range q.Answers.Answers {
				if a.QuestionIndex != j {
					continue
				}
				picked := append(slices.Clone(a.Selected), a.Other)
				answered = append(answered, strings.Join(slices.DeleteFunc(picked, func(s string) bool { return strings.TrimSpace(s) == "" }), ", "))
			}
		}
		if note := strings.TrimSpace(q.Answers.Note); note != "" {
			answered = append(answered, note)
		}
		out = append(out, learning.Answered{
			ID: q.ID, Agent: q.Agent, Stage: string(q.Stage), Question: strings.Join(asked, " / "),
			Answer: strings.Join(answered, " / "), By: q.AnsweredBy, At: *q.AnsweredAt,
		})
	}
	return out, nil
}

func corrections(comments []task.Comment, approvals []task.Approval, since time.Time) []learning.Correction {
	var out []learning.Correction
	told := map[string]bool{}
	for i := range comments {
		c := &comments[i]
		if c.Source != task.SourceUser || !c.CreatedAt.After(since) || strings.TrimSpace(c.Body) == "" || !corrects(c) {
			continue
		}
		if c.Meta != nil && c.Meta.Action == task.DecisionRequestChanges {
			told[c.Meta.ApprovalID] = true
		}
		out = append(out, learning.Correction{
			Ref: c.ID, By: c.Author, Stage: string(c.Stage), Text: clipBytes(c.Body, maxNoteBytes), At: c.CreatedAt,
		})
	}
	for i := range approvals {
		a := &approvals[i]
		decided := a.DecidedAt != nil && a.DecidedAt.After(since)
		if a.Status != task.ApprovalChangesRequested || told[a.ID] || !decided || strings.TrimSpace(a.DecidedNote) == "" {
			continue
		}
		out = append(out, learning.Correction{
			Ref: a.ID, By: a.DecidedBy, Stage: string(a.Stage), Text: clipBytes(a.DecidedNote, maxNoteBytes), At: *a.DecidedAt,
		})
	}
	return out
}

func corrects(c *task.Comment) bool {
	if c.Kind != task.CommentDecision {
		return true
	}
	return c.Meta != nil && slices.Contains(correctingDecisions, c.Meta.Action)
}

var correctingDecisions = []string{task.DecisionSendBack, task.DecisionRelaunch, task.DecisionRequestChanges}

var kickbackVias = []string{task.ViaKickBack, task.ViaChangesRequested, task.ViaVerdict}

func kickbacks(events []task.WorkflowEvent, comments []task.Comment) []learning.Kickback {
	type move struct{ From, To, Via string }
	var out []learning.Kickback
	for i := range events {
		ev := &events[i]
		if ev.Kind != task.EventStageEntered {
			continue
		}
		var m move
		if json.Unmarshal(ev.Payload, &m) != nil || !slices.Contains(kickbackVias, m.Via) || m.From == m.To {
			continue
		}
		k := learning.Kickback{From: m.From, To: m.To, Via: m.Via, At: ev.CreatedAt, Note: reportBefore(comments, m.From, ev.CreatedAt)}
		for j := i + 1; j < len(events) && !k.NextPassed; j++ {
			var next move
			later := &events[j]
			if later.Kind == task.EventStageEntered && json.Unmarshal(later.Payload, &next) == nil &&
				next.From == m.From && !slices.Contains(kickbackVias, next.Via) {
				k.NextPassed = true
			}
		}
		out = append(out, k)
	}
	return out
}

func runnerCuts(events []task.WorkflowEvent, since time.Time) []learning.Cut {
	type run struct{ Agent, Stage string }
	runs := map[string]run{}
	var out []learning.Cut
	for i := range events {
		ev := &events[i]
		switch ev.Kind {
		case task.EventAgentRunStarted:
			var r run
			if json.Unmarshal(ev.Payload, &r) == nil {
				runs[ev.RefID] = r
			}
		case task.EventRunnerStopped:
			var c task.RunnerCut
			r, ok := runs[ev.RefID]
			if !ok || json.Unmarshal(ev.Payload, &c) != nil || !c.AgentCaused() || !ev.CreatedAt.After(since) {
				continue
			}
			out = append(out, learning.Cut{Agent: r.Agent, Stage: r.Stage, Reason: c.Reason, Detail: c.Detail, At: ev.CreatedAt})
		default:
		}
	}
	return out
}

func reportBefore(comments []task.Comment, stage string, at time.Time) string {
	for i := len(comments) - 1; i >= 0; i-- {
		c := &comments[i]
		if c.CreatedAt.After(at) || string(c.Stage) != stage || c.Source == task.SourceUser {
			continue
		}
		return clipBytes(c.Body, maxNoteBytes)
	}
	return ""
}

func clipBytes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

func (ls learningSource) known(ctx context.Context, ws string, t *task.Task, runs []learning.Run) []learning.Known {
	loaded := map[string]bool{}
	for i := range runs {
		for _, sk := range runs[i].Skills {
			loaded[sk] = true
		}
	}
	lib, err := ls.library(ctx, ws, t.ProjectIDs, false)
	if err != nil {
		logx.Warn(err, "api.learning.log.library", "task", t.ID)
		return nil
	}
	var out []learning.Known
	for _, p := range lib.Projects {
		slug := knowledge.Slug(p.Name)
		for _, d := range p.Docs {
			name := knowledge.SkillName(slug, d.Name)
			out = append(out, learning.Known{
				Where: "project_doc:" + p.ID + "/" + d.Name, Name: name, Description: d.Description, Text: d.Text, Loaded: loaded[name],
			})
		}
	}
	for _, sk := range lib.Skills {
		out = append(out, learning.Known{
			Where: "skill:" + sk.Name, Name: sk.Name, Description: sk.Description, Text: sk.Text, Loaded: loaded[sk.Name],
		})
	}
	return out
}

func (ls learningSource) Library(ctx context.Context, ws string, f *learning.Facts) (learning.Library, error) {
	lib, err := ls.library(ctx, ws, f.ProjectIDs, true)
	if err != nil {
		return lib, err
	}
	for i := range f.Runs {
		if a := f.Runs[i].Agent; a != "" && !slices.Contains(lib.Agents, a) {
			lib.Agents = append(lib.Agents, a)
		}
	}
	return lib, nil
}

func (ls learningSource) library(ctx context.Context, ws string, projectIDs []string, withRules bool) (learning.Library, error) {
	s := ls.s
	var lib learning.Library
	if s.agentStore == nil {
		return lib, nil
	}
	tenant := s.catalogTenant(ctx, ws)
	ks := knowledge.New(s.agentStore)
	for _, pid := range projectIDs {
		proj, err := s.projectStore.Get(ctx, pid)
		if err != nil || proj == nil || proj.WorkspaceID != ws {
			continue
		}
		pk, err := projectKnowledge(ctx, ks, tenant, proj.ID, proj.Name, withRules)
		if err != nil {
			return lib, err
		}
		lib.Projects = append(lib.Projects, pk)
	}
	skills, err := ls.workspaceSkills(ctx, ws, tenant)
	lib.Skills = skills
	return lib, err
}

func projectKnowledge(ctx context.Context, ks *knowledge.Store, tenant, pid, name string, withRules bool) (learning.ProjectKnowledge, error) {
	pk := learning.ProjectKnowledge{ID: pid, Name: name}
	if withRules {
		rules, err := ks.Rules(ctx, tenant, pid)
		if err != nil {
			return pk, err
		}
		pk.Rules = string(rules.Body)
	}
	docs, err := ks.Docs(ctx, tenant, pid)
	if err != nil {
		return pk, err
	}
	for i := range docs {
		d := &docs[i]
		pk.Docs = append(pk.Docs, learning.Skill{Name: d.Name, Description: d.Description, Text: d.Body})
	}
	return pk, nil
}

func (ls learningSource) workspaceSkills(ctx context.Context, ws, tenant string) ([]learning.Skill, error) {
	s := ls.s
	names, err := s.agentStore.ListOwners(ctx, tenant, agentstore.KindSkill)
	if err != nil {
		return nil, err
	}
	users := skillUsers(s, ws)
	out := make([]learning.Skill, 0, len(names))
	for _, name := range names {
		files, err := s.agentStore.ReadOwner(ctx, tenant, agentstore.KindSkill, name)
		if err != nil {
			return out, err
		}
		sk := learning.Skill{Name: name, Agents: users[name]}
		for i := range files {
			f := &files[i]
			switch f.Path {
			case agentstore.SkillMetaFile:
				sk.Description, err = knowledge.SkillDescription(f.Body)
				logx.Warn(err, "api.learning.log.skill_meta", "skill", name)
			case agentstore.SkillPromptFile:
				sk.Text = string(f.Body)
			}
		}
		out = append(out, sk)
	}
	return out, nil
}

func skillUsers(s *Server, ws string) map[string]int {
	out := map[string]int{}
	src := s.agents(ws)
	if src == nil {
		return out
	}
	all, err := src.All()
	if err != nil {
		return out
	}
	for i := range all {
		seen := map[string]bool{}
		for _, list := range all[i].SkillsByStage {
			for _, sk := range list {
				if !seen[sk] {
					seen[sk] = true
					out[sk]++
				}
			}
		}
	}
	return out
}

type curatorAsker struct {
	s       *Server
	target  tokenopt.Target
	model   string
	profile string
}

func (a curatorAsker) Ask(ctx context.Context, system, user string, maxOut int) (learning.Answer, error) {
	temp := 0.0
	ans, err := a.s.tokenOpt.worker.Ask(ctx, a.target, a.model, tokenopt.Prompt{System: system, User: user, MaxOut: maxOut, Temperature: &temp})
	out := learning.Answer{Text: ans.Text, Model: ans.Model, InputTokens: ans.InputTokens, OutputTokens: ans.OutputTokens, CostUSD: ans.CostUSD}
	if out.Model == "" {
		out.Model = a.model
	}
	if out.CostUSD == 0 && a.s.usageStore != nil {
		if p, ok := a.s.usageStore.PricingForModel(ctx, out.Model); ok {
			out.CostUSD = p.Cost(int(out.InputTokens), int(out.OutputTokens), 0, 0)
		}
	}
	return out, err
}

type agentCurator struct {
	s  *Server
	ws string
	at *types.AgentType
}

func (a agentCurator) Ask(ctx context.Context, system, user string, _ int) (learning.Answer, error) {
	ctx, cancel := context.WithTimeout(ctx, curatorTurnTimeout)
	defer cancel()
	reply, err := a.s.chatSvc.Ask(ctx, a.ws, a.at, chat.TopicCuration, system+"\n\n"+user,
		map[string]string{"source": "learning_curator"})
	if err != nil {
		return learning.Answer{}, err
	}
	return learning.Answer{Text: reply.Text, Model: a.at.Model, InputTokens: reply.InputTokens}, nil
}

func (ls learningSource) Asker(ctx context.Context, ws string, set learning.Settings) (learning.Asker, string, error) {
	if set.CuratorProfile == "" && ls.s.chatSvc != nil {
		if at, err := ls.s.chatSvc.AgentOfKind(ws, types.AgentKindCurator, nil); err == nil && at != nil {
			return agentCurator{s: ls.s, ws: ws, at: at}, curatorViaAgent, nil
		}
	}
	return ls.profileAsker(ctx, ws, set)
}

func (ls learningSource) profileAsker(ctx context.Context, ws string, set learning.Settings) (learning.Asker, string, error) {
	s := ls.s
	if s.secretsStore == nil || s.tokenOpt.worker.Send == nil {
		return nil, "", apperr.Precondition("api.learning.errors.no_curator")
	}
	var ids []string
	if set.CuratorProfile != "" {
		ids = []string{set.CuratorProfile}
	} else {
		profiles, err := s.secretsStore.ListLLMProfiles(ctx, ws)
		if err != nil {
			return nil, "", err
		}
		slices.SortStableFunc(profiles, func(a, b *secrets.LLMProfile) int { return boolRank(b.IsDefault) - boolRank(a.IsDefault) })
		for _, p := range profiles {
			ids = append(ids, p.ID)
		}
	}
	for _, id := range ids {
		target, err := s.tokenOptTarget(ctx, ws, id)
		if err != nil {
			continue
		}
		p := s.workspaceProfile(ctx, ws, id)
		model := strings.TrimSpace(firstNonEmpty(strings.TrimSpace(set.CuratorModel), p.SmallFastModel, p.Model))
		if model == "" && target.Provider == tokenopt.ProviderAnthropic {
			model = curatorFallback
		}
		if model == "" {
			continue
		}
		return curatorAsker{s: s, target: target, model: model, profile: p.Name}, target.Provider, nil
	}
	return nil, "", apperr.Precondition("api.learning.errors.no_curator")
}

func boolRank(b bool) int {
	if b {
		return 1
	}
	return 0
}

func proposalActor(p *learning.Proposal, by string) string { return by + " · proposal:" + p.ID } //i18n:ignore revision actor label

func (ls learningSource) Apply(ctx context.Context, p *learning.Proposal, by string) (int64, error) {
	s := ls.s
	if s.agentStore == nil {
		return 0, apperr.Unavailable("api.knowledge.errors.no_store")
	}
	tenant := s.catalogTenant(ctx, p.WorkspaceID)
	actor := proposalActor(p, by)
	var err error
	switch p.TargetType {
	case learning.TargetProjectRule:
		err = ls.applyRules(ctx, tenant, p, actor)
	case learning.TargetProjectDoc:
		err = ls.applyDoc(ctx, tenant, p, actor)
	case learning.TargetSkill:
		err = ls.applySkill(ctx, tenant, p, actor)
	case learning.TargetGatesProfile, learning.TargetAgentPrompt, learning.TargetTeamConvention:
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	s.catalogs.Clear()
	return ls.latestRevision(ctx, tenant, p), nil
}

func (ls learningSource) applyRules(ctx context.Context, tenant string, p *learning.Proposal, actor string) error {
	if err := ls.ownProject(ctx, p); err != nil {
		return err
	}
	ks := knowledge.New(ls.s.agentStore)
	cur, err := ks.Rules(ctx, tenant, p.Target)
	if err != nil {
		return err
	}
	next, ok := learning.ApplyText(string(cur.Body), p.Operation, p.OldText, p.NewText)
	if !ok {
		return learning.ErrStale
	}
	_, err = ks.PutRules(ctx, tenant, p.Target, next, actor)
	return err
}

func (ls learningSource) applyDoc(ctx context.Context, tenant string, p *learning.Proposal, actor string) error {
	if err := ls.ownProject(ctx, p); err != nil {
		return err
	}
	ks := knowledge.New(ls.s.agentStore)
	doc := knowledge.Doc{Name: p.Name, Description: p.Description, Body: p.NewText}
	if p.Operation == learning.OpPatch {
		cur, err := ks.Doc(ctx, tenant, p.Target, p.Name)
		if err != nil {
			return err
		}
		body, ok := learning.ApplyText(cur.Body, p.Operation, p.OldText, p.NewText)
		if !ok {
			return learning.ErrStale
		}
		doc.Description, doc.Body = cur.Description, body
	}
	_, err := ks.PutDoc(ctx, tenant, p.Target, doc, actor)
	return err
}

func (ls learningSource) ownProject(ctx context.Context, p *learning.Proposal) error {
	proj, err := ls.s.projectStore.Get(ctx, p.Target)
	if err != nil || proj == nil || proj.WorkspaceID != p.WorkspaceID {
		return apperr.NotFound("api.projects.errors.project_not_found", "project", p.Target)
	}
	return nil
}

func (ls learningSource) applySkill(ctx context.Context, tenant string, p *learning.Proposal, actor string) error {
	st := ls.s.agentStore
	switch p.Operation {
	case learning.OpDelete:
		_, err := st.DeleteOwner(ctx, tenant, agentstore.KindSkill, p.Target)
		return err
	case learning.OpCreate:
		meta, err := knowledge.SkillMeta(p.Target, p.Description)
		if err != nil {
			return err
		}
		if _, err = st.PutFile(ctx, tenant, agentstore.KindSkill, p.Target, agentstore.SkillMetaFile, meta, actor); err != nil {
			return err
		}
		_, err = st.PutFile(ctx, tenant, agentstore.KindSkill, p.Target, agentstore.SkillPromptFile, []byte(p.NewText+"\n"), actor)
		return err
	case learning.OpPatch, learning.OpSuggest:
	}
	cur, err := st.ReadFile(ctx, tenant, agentstore.KindSkill, p.Target, agentstore.SkillPromptFile)
	if err != nil {
		return err
	}
	next, ok := learning.ApplyText(string(cur.Body), p.Operation, p.OldText, p.NewText)
	if !ok {
		return learning.ErrStale
	}
	_, err = st.PutFile(ctx, tenant, agentstore.KindSkill, p.Target, agentstore.SkillPromptFile, []byte(next), actor)
	return err
}

func (ls learningSource) latestRevision(ctx context.Context, tenant string, p *learning.Proposal) int64 {
	kind, owner, path, ok := proposalFile(p)
	if !ok {
		return 0
	}
	revs, err := ls.s.agentStore.ListRevisions(ctx, tenant, kind, owner, path, 1)
	if err != nil || len(revs) == 0 {
		return 0
	}
	return revs[0].ID
}

func (ls learningSource) SkillUsage(ctx context.Context, ws string, since time.Time) (map[string]int, error) {
	out := map[string]int{}
	if ls.s.usageStore == nil {
		return out, nil
	}
	rows, err := ls.s.usageStore.BySkill(ctx, usage.Filter{Scope: usage.InWorkspace(ws), From: since}.Defaults())
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.Skill] = r.Sessions
	}
	return out, nil
}

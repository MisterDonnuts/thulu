package learning

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/logx"
)

type Source interface {
	Facts(ctx context.Context, ws, taskID string, since time.Time) (*Facts, error)
	Library(ctx context.Context, ws string, f *Facts) (Library, error)
	Asker(ctx context.Context, ws string, set Settings) (Asker, string, error)
	Apply(ctx context.Context, p *Proposal, by string) (int64, error)
	SkillUsage(ctx context.Context, ws string, since time.Time) (map[string]int, error)
}

type Service struct {
	Store  *Store
	Source Source
	Now    func() time.Time

	kick chan struct{}
	once sync.Once
}

const (
	pollEvery        = time.Minute
	housekeepEvery   = 6 * time.Hour
	consolidateEvery = 7 * 24 * time.Hour
	unusedAfter      = 30 * 24 * time.Hour
	markSlack        = 2 * time.Minute
	AutoApplyActor   = "learning:auto" //i18n:ignore actor id in the revision history
)

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) kicker() chan struct{} {
	s.once.Do(func() { s.kick = make(chan struct{}, 1) })
	return s.kick
}

func (s *Service) Kick() {
	select {
	case s.kicker() <- struct{}{}:
	default:
	}
}

func (s *Service) OnTaskClosed(ctx context.Context, ws, taskID string) ([]Signal, *Review, error) {
	set, err := s.Store.Settings(ctx, ws)
	if err != nil || !set.Enabled {
		return nil, nil, err
	}
	since, err := s.Store.LastReviewAt(ctx, ws, taskID)
	if err != nil {
		return nil, nil, err
	}
	f, err := s.Source.Facts(ctx, ws, taskID, since)
	if err != nil {
		return nil, nil, err
	}
	if f.Baselines, err = s.Store.Baselines(ctx, ws); err != nil {
		return nil, nil, err
	}
	f.Since = since
	marks, err := s.Store.MarksOf(ctx, ws, taskID, since)
	if err != nil {
		return nil, nil, err
	}
	marks = WeighMarks(f, linkMarks(f.Runs, marks))
	for i := range marks {
		err = s.Store.UpdateMark(ctx, &marks[i])
		if err != nil {
			return nil, nil, err
		}
	}
	saved, err := s.Store.SaveSignals(ctx, Detect(f))
	if err != nil {
		return nil, nil, err
	}
	for i := range f.Runs {
		logx.Warn(s.Store.RecordRun(ctx, ws, &f.Runs[i]), "learning.log.record_run", "session", f.Runs[i].SessionID)
	}
	all := slices.Concat(marks, saved)
	if !ShouldReview(all, set.TriggerScore) {
		return all, nil, nil
	}
	rv, err := s.Store.CreateReview(ctx, ws, taskID, Score(all), since)
	if err != nil {
		return all, nil, err
	}
	s.Kick()
	return all, &rv, nil
}

func linkMarks(runs []Run, marks []Signal) []Signal {
	out := make([]Signal, len(marks))
	copy(out, marks)
	for i := range out {
		m := &out[i]
		for j := range runs {
			r := &runs[j]
			if r.Agent != m.Agent || (m.Stage != "" && r.Stage != m.Stage) {
				continue
			}
			if !m.At.Before(r.Started.Add(-markSlack)) && (r.Finished.IsZero() || !m.At.After(r.Finished.Add(markSlack))) {
				m.SessionID, m.ProjectID = r.SessionID, r.ProjectID
				break
			}
		}
	}
	return out
}

func (s *Service) Run(ctx context.Context) {
	logx.Warn(s.Store.RequeueStale(ctx), "learning.log.requeue")
	poll := time.NewTicker(pollEvery)
	house := time.NewTicker(housekeepEvery)
	defer poll.Stop()
	defer house.Stop()
	s.housekeep(ctx)
	for {
		for s.RunOne(ctx) {
		}
		select {
		case <-ctx.Done():
			return
		case <-s.kicker():
		case <-poll.C:
		case <-house.C:
			s.housekeep(ctx)
		}
	}
}

func (s *Service) RunOne(ctx context.Context) bool {
	rv, err := s.Store.ClaimNext(ctx)
	if err != nil {
		logx.Warn(err, "learning.log.claim")
		return false
	}
	if rv == nil {
		return false
	}
	if err := s.review(ctx, rv); err != nil {
		rv.Status, rv.Error = ReviewFailed, err.Error()
		logx.Warn(err, "learning.log.review_failed", "task", rv.TaskID)
	}
	logx.Warn(s.Store.FinishReview(ctx, rv), "learning.log.finish", "review", rv.ID)
	return true
}

func (s *Service) review(ctx context.Context, rv *Review) error {
	set, err := s.Store.Settings(ctx, rv.WorkspaceID)
	if err != nil {
		return err
	}
	if !set.Enabled {
		rv.Status = ReviewDone
		return nil
	}
	spent, err := s.Store.MonthCost(ctx, rv.WorkspaceID, s.now())
	if err != nil {
		return err
	}
	if spent >= set.MonthlyBudgetUSD {
		rv.Status = ReviewWaitingBudget
		return nil
	}
	var since time.Time
	if rv.Since != nil {
		since = *rv.Since
	}
	f, err := s.Source.Facts(ctx, rv.WorkspaceID, rv.TaskID, since)
	if err != nil {
		return err
	}
	signals, err := s.Store.Signals(ctx, rv.WorkspaceID, rv.TaskID, since)
	if err != nil {
		return err
	}
	lib, err := s.Source.Library(ctx, rv.WorkspaceID, f)
	if err != nil {
		return err
	}
	rejections, err := s.Store.Rejections(ctx, rv.WorkspaceID, maxRejections)
	if err != nil {
		return err
	}
	ask, provider, err := s.Source.Asker(ctx, rv.WorkspaceID, set)
	if err != nil {
		return err
	}
	d := &Digest{Facts: f, Signals: signals, Library: lib, Rejections: rejections}
	unchecked := false
	props, _, ans, err := Curate(ctx, ask, d, func(h string) bool {
		bad, lookupErr := s.Store.WasRejected(ctx, rv.WorkspaceID, h)
		logx.Warn(lookupErr, "learning.log.rejected_lookup", "review", rv.ID)
		unchecked = unchecked || lookupErr != nil
		return bad
	})
	rv.Model, rv.Provider, rv.InputTokens, rv.OutputTokens, rv.CostUSD = ans.Model, provider, ans.InputTokens, ans.OutputTokens, ans.CostUSD
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(signals))
	for i := range signals {
		ids = append(ids, signals[i].ID)
	}
	if err := s.Store.AttachSignals(ctx, rv.ID, ids); err != nil {
		return err
	}
	for i := range props {
		props[i].ReviewID = rv.ID
		p, _, err := s.Store.AddProposal(ctx, props[i])
		if err != nil {
			return err
		}
		rv.Lessons++
		if !unchecked {
			s.autoApply(ctx, set, &p, lib)
		}
	}
	rv.Status = ReviewDone
	return nil
}

func (s *Service) autoApply(ctx context.Context, set Settings, p *Proposal, lib Library) {
	if !set.AutoApply {
		return
	}
	st, err := s.Store.Stats(ctx, p.WorkspaceID, s.now())
	if err != nil {
		logx.Warn(err, "learning.log.auto_apply", "proposal", p.ID)
		return
	}
	users := 0
	if sk := findSkill(lib.Skills, p.Target); sk != nil {
		users = sk.Agents
	}
	if !CanAutoApply(set, st, p, users) {
		return
	}
	_, err = s.Approve(ctx, p.WorkspaceID, p.ID, AutoApplyActor, "")
	logx.Warn(err, "learning.log.auto_apply", "proposal", p.ID)
}

func (s *Service) Approve(ctx context.Context, ws, id, by, text string) (Proposal, error) {
	p, err := s.Store.Proposal(ctx, ws, id)
	if err != nil {
		return p, err
	}
	if p.Status != StatusPending {
		return p, ErrNotPending
	}
	if text != "" {
		p.NewText = text
	}
	var rev int64
	if p.TargetType.Applies() {
		if rev, err = s.Source.Apply(ctx, &p, by); err != nil {
			return p, err
		}
	}
	return s.Store.Decide(ctx, ws, id, StatusApproved, "", by, text, rev)
}

func (s *Service) Reject(ctx context.Context, ws, id, by, reason string) (Proposal, error) {
	return s.Store.Decide(ctx, ws, id, StatusRejected, reason, by, "", 0)
}

func (s *Service) housekeep(ctx context.Context) {
	now := s.now()
	_, err := s.Store.Expire(ctx, now)
	logx.Warn(err, "learning.log.expire")
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	n, err := s.Store.RequeueWaiting(ctx, monthStart)
	logx.Warn(err, "learning.log.requeue")
	if n > 0 {
		s.Kick()
	}
	wss, err := s.Store.EnabledWorkspaces(ctx)
	if err != nil {
		logx.Warn(err, "learning.log.consolidate", "workspace", "*")
		return
	}
	for _, ws := range wss {
		logx.Warn(s.Consolidate(ctx, ws), "learning.log.consolidate", "workspace", ws)
	}
}

func (s *Service) Consolidate(ctx context.Context, ws string) error {
	set, err := s.Store.Settings(ctx, ws)
	if err != nil || !set.Enabled {
		return err
	}
	now := s.now()
	last, err := s.Store.LastConsolidation(ctx, ws)
	if err != nil || now.Sub(last) < consolidateEvery {
		return err
	}
	created, err := s.Store.Proposals(ctx, ProposalFilter{WorkspaceID: ws, Status: StatusApproved, TargetType: TargetSkill, Limit: 500})
	if err != nil {
		return err
	}
	used, err := s.Source.SkillUsage(ctx, ws, now.Add(-unusedAfter))
	if err != nil {
		return err
	}
	for i := range created {
		p := &created[i]
		if p.Operation != OpCreate || p.DecidedAt == nil || now.Sub(*p.DecidedAt) < unusedAfter || used[p.Target] > 0 {
			continue
		}
		if _, _, err := s.Store.AddProposal(ctx, Proposal{
			WorkspaceID: ws, TaskIDs: []string{}, TargetType: TargetSkill, Target: p.Target, Operation: OpDelete,
			Title: p.Target, NewText: p.Target, Rationale: "", Signals: []Signal{}, Confidence: ConfidenceLow,
		}); err != nil {
			return err
		}
	}
	return s.Store.MarkConsolidated(ctx, ws, now)
}

package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// Biblioteca.

type LibraryEnv struct {
	EnvironmentID string  `json:"environment_id"`
	RunsHere      bool    `json:"runs_here"`
	Outcome       *string `json:"outcome"`
}

type LibraryCaseRow struct {
	ID            string       `json:"id"`
	Key           string       `json:"key"`
	Title         string       `json:"title"`
	Outcome       *string      `json:"outcome"`
	SafeForProd   bool         `json:"safe_for_prod"`
	HasTake       bool         `json:"has_take"`
	History       []RunSquare  `json:"history"`
	Envs          []LibraryEnv `json:"envs"`
	CollectionIDs []string     `json:"collection_ids"`
	featureID     string
}

type LibraryFeature struct {
	ID       string           `json:"id"`
	Name     string           `json:"name"`
	Critical bool             `json:"critical"`
	Status   string           `json:"status"`
	Passing  int              `json:"passing"`
	Total    int              `json:"total"`
	Cases    []LibraryCaseRow `json:"cases"`
}

type LibraryResponse struct {
	PrimaryEnvironment *EnvRef          `json:"primary_environment"`
	Environments       []EnvRef         `json:"environments"`
	Counts             map[string]int   `json:"counts"`
	Features           []LibraryFeature `json:"features"`
	NoFeature          []LibraryCaseRow `json:"no_feature"`
}

const (
	FilterAll      = "all"
	FilterFailing  = "failing"
	FilterArchived = "archived"
)

// projectEnvs: the project's non-sandbox environments plus the standalone ones its collections target,
// by label.
func (s *Store) projectEnvs(ctx context.Context, ws, projectID string, cols []Collection) ([]Environment, error) {
	var out []Environment
	if projectID != "" {
		envs, err := s.envsWhere(ctx, `e.workspace_id = ? AND e.project_id = ? AND e.kind = 'project'`, ws, projectID)
		if err != nil {
			return nil, err
		}
		out = append(out, envs...)
	}
	seen := map[string]bool{}
	for i := range out {
		seen[out[i].ID] = true
	}
	for i := range cols {
		for _, id := range cols[i].EnvironmentIDs {
			if seen[id] {
				continue
			}
			e, err := s.GetEnvironment(ctx, ws, id)
			if err != nil || e.Kind == KindSandbox {
				continue
			}
			seen[id] = true
			out = append(out, *e)
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return strings.ToLower(out[a].Label()) < strings.ToLower(out[b].Label()) })
	return out, nil
}

// primaryEnv: the first non-production project environment with a URL, else the one with most runs
// of the project's cases.
func (s *Store) primaryEnv(ctx context.Context, ws, projectID string, envs []Environment) *Environment {
	for i := range envs {
		e := &envs[i]
		if e.Kind == KindProject && e.BaseURL != "" && !s.isProduction(ctx, e) {
			return e
		}
	}
	var id string
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT r.environment_id FROM evidence_runs r
		JOIN evidence_cases k ON k.id = r.case_id JOIN evidence_environments e ON e.id = r.environment_id
		WHERE k.workspace_id = ? AND k.project_id = ? AND e.kind <> 'sandbox'
		GROUP BY r.environment_id ORDER BY COUNT(*) DESC LIMIT 1`), ws, projectID).Scan(&id); err == nil {
		for i := range envs {
			if envs[i].ID == id {
				return &envs[i]
			}
		}
		if e, err := s.GetEnvironment(ctx, ws, id); err == nil {
			return e
		}
	}
	if len(envs) > 0 {
		return &envs[0]
	}
	return nil
}

// membership: pick-mode collection ids by case id.
func (s *Store) membership(ctx context.Context, cols []Collection) (map[string][]string, error) {
	out := map[string][]string{}
	for i := range cols {
		if cols[i].Mode != ModePick {
			continue
		}
		ids, err := s.CollectionCaseIDs(ctx, cols[i].ID)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			out[id] = append(out[id], cols[i].ID)
		}
	}
	return out, nil
}

// runsHere: the collections of a case whose environments include env, and whether it runs there
// (production only with safe_for_prod).
func (s *Store) runsHere(ctx context.Context, c *Case, e *Environment, cols []Collection, member map[string][]string) []string {
	var via []string
	for i := range cols {
		col := &cols[i]
		if !containsStr(col.EnvironmentIDs, e.ID) {
			continue
		}
		in := col.Mode == ModeAll && (col.ProjectID == "" || col.ProjectID == c.ProjectID)
		in = in || containsStr(member[c.ID], col.ID)
		if in {
			via = append(via, col.ID)
		}
	}
	if len(via) > 0 && s.isProduction(ctx, e) && !c.SafeForProd {
		return nil
	}
	return via
}

func resultOutcome(c *Case, envID string) *string {
	r, ok := c.Results[envID]
	if !ok {
		return nil
	}
	o := r.Outcome
	return &o
}

func (s *Store) Library(ctx context.Context, ws, projectID, filter, q string) (*LibraryResponse, error) {
	if projectID == ProjectNone {
		projectID = ""
	}
	out := &LibraryResponse{Environments: []EnvRef{}, Features: []LibraryFeature{}, NoFeature: []LibraryCaseRow{},
		Counts: map[string]int{FilterAll: 0, FilterFailing: 0, FilterArchived: 0}}
	if err := s.libraryCounts(ctx, ws, projectID, out.Counts); err != nil {
		return nil, err
	}
	cols, err := s.collectionsWhere(ctx, `c.workspace_id = ? AND c.project_id = ?`, ws, projectID)
	if err != nil {
		return nil, err
	}
	envs, err := s.projectEnvs(ctx, ws, projectID, cols)
	if err != nil {
		return nil, err
	}
	for i := range envs {
		out.Environments = append(out.Environments, s.envRef(ctx, &envs[i]))
	}
	primary := s.primaryEnv(ctx, ws, projectID, envs)
	if primary != nil {
		ref := s.envRef(ctx, primary)
		out.PrimaryEnvironment = &ref
	}
	q = strings.TrimSpace(q)
	cases, err := s.libraryCases(ctx, ws, projectID, filter, q)
	if err != nil {
		return nil, err
	}
	member, err := s.membership(ctx, cols)
	if err != nil {
		return nil, err
	}
	feats, err := s.ListFeatures(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	lc := libraryContext{primary: primary, envs: envs, cols: cols, member: member}
	rows := make([]LibraryCaseRow, 0, len(cases))
	for i := range cases {
		row, err := s.libraryRow(ctx, &cases[i], &lc)
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	narrowed := filter == FilterFailing || filter == FilterArchived || q != ""
	groupByFeature(out, rows, feats, narrowed)
	return out, nil
}

func (s *Store) libraryCounts(ctx context.Context, ws, projectID string, counts map[string]int) error {
	var all, failing, archived int
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FILTER (WHERE state = 'library'),
			COUNT(*) FILTER (WHERE state = 'library' AND status IN ('fail', 'blocked', 'flaky')),
			COUNT(*) FILTER (WHERE state = 'archived')
		FROM evidence_cases WHERE workspace_id = ? AND project_id = ?`), ws, projectID).Scan(&all, &failing, &archived); err != nil {
		return apperr.Wrap(err, "evidence.errors.list_cases")
	}
	counts[FilterAll], counts[FilterFailing], counts[FilterArchived] = all, failing, archived
	return nil
}

// The accented letters a search ignores, and what each reads as: "titulo" finds "Título", as the web's
// pickers do, since people type without accents. Both strings list the same number of letters, in the
// same order. A fixed map rather than unaccent(): no migration installs that extension.
const (
	accentFrom = "áàâäãåéèêëíìîïóòôöõúùûüñçýÿÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇÝ"
	accentTo   = "aaaaaaeeeeiiiiooooouuuuncyyAAAAAAEEEEIIIIOOOOOUUUUNCY"
)

// accentFold is the SQL that drops the accents of expr; ILIKE then ignores case.
func accentFold(expr string) string {
	return "translate(" + expr + ", '" + accentFrom + "', '" + accentTo + "')"
}

// libraryCases: the project's cases that the filter and the search q (already trimmed) keep, with their
// latest results.
func (s *Store) libraryCases(ctx context.Context, ws, projectID, filter, q string) ([]Case, error) {
	where := `c.workspace_id = ? AND c.project_id = ? AND c.state = 'library'`
	args := []any{ws, projectID}
	switch filter {
	case FilterFailing:
		where += ` AND c.status IN ('fail', 'blocked', 'flaky')`
	case FilterArchived:
		where = `c.workspace_id = ? AND c.project_id = ? AND c.state = 'archived'`
	}
	if q != "" {
		where += ` AND (c.key ILIKE ? ESCAPE '\' OR ` + accentFold("c.title") + ` ILIKE ` + accentFold("?") + ` ESCAPE '\')`
		like := "%" + likeEscape(q) + "%"
		args = append(args, like, like)
	}
	cases, err := s.queryCases(ctx, where, caseOrderByKey, args)
	if err != nil {
		return nil, err
	}
	if err := s.attachLatest(ctx, ws, cases); err != nil {
		return nil, err
	}
	return cases, nil
}

// libraryContext is what every library row reads: the primary env (nil when the project has none), the
// project's envs and collections, and the collection ids each case is a member of.
type libraryContext struct {
	primary *Environment
	envs    []Environment
	cols    []Collection
	member  map[string][]string
}

func (s *Store) libraryRow(ctx context.Context, c *Case, lc *libraryContext) (LibraryCaseRow, error) {
	row := LibraryCaseRow{ID: c.ID, Key: c.Key, Title: c.Title, SafeForProd: c.SafeForProd, HasTake: c.HasTake,
		History: []RunSquare{}, Envs: []LibraryEnv{}, CollectionIDs: []string{}, featureID: c.FeatureID}
	for j := range lc.cols {
		if (lc.cols[j].Mode == ModeAll && c.State == StateLibrary) || containsStr(lc.member[c.ID], lc.cols[j].ID) {
			row.CollectionIDs = append(row.CollectionIDs, lc.cols[j].ID)
		}
	}
	if lc.primary != nil {
		row.Outcome = resultOutcome(c, lc.primary.ID)
		var err error
		if row.History, err = s.caseHistory(ctx, c.ID, lc.primary.ID, historyShort); err != nil {
			return row, err
		}
	}
	for j := range lc.envs {
		e := &lc.envs[j]
		row.Envs = append(row.Envs, LibraryEnv{EnvironmentID: e.ID, Outcome: resultOutcome(c, e.ID),
			RunsHere: c.State == StateLibrary && len(s.runsHere(ctx, c, e, lc.cols, lc.member)) > 0})
	}
	return row, nil
}

// groupByFeature files the rows under their features, in the features' order. A narrowed list (a
// filter or a search) leaves out features with no rows.
func groupByFeature(out *LibraryResponse, rows []LibraryCaseRow, feats []Feature, narrowed bool) {
	byFeature := map[string][]LibraryCaseRow{}
	for i := range rows {
		if rows[i].featureID == "" {
			out.NoFeature = append(out.NoFeature, rows[i])
			continue
		}
		byFeature[rows[i].featureID] = append(byFeature[rows[i].featureID], rows[i])
	}
	for i := range feats {
		f := &feats[i]
		list := byFeature[f.ID]
		delete(byFeature, f.ID)
		if len(list) == 0 && narrowed {
			continue
		}
		lf := LibraryFeature{ID: f.ID, Name: f.Name, Critical: f.Critical, Status: f.Status, Cases: []LibraryCaseRow{}}
		for j := range list {
			lf.Total++
			if list[j].Outcome != nil && *list[j].Outcome == OutcomePass {
				lf.Passing++
			}
			lf.Cases = append(lf.Cases, list[j])
		}
		out.Features = append(out.Features, lf)
	}
	// A feature of another project (should not happen) leaves its cases under no feature.
	for _, list := range byFeature {
		out.NoFeature = append(out.NoFeature, list...)
	}
}

// Case page (5.4).

type CaseFeature struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Critical bool   `json:"critical"`
}

type RunsOn struct {
	Environment EnvRef   `json:"environment"`
	Via         []string `json:"via"`
}

type CaseOrigin struct {
	TaskID      string `json:"task_id"`
	BoardID     string `json:"board_id"`
	TaskKey     string `json:"task_key"`
	TestCaseKey string `json:"test_case_key"`
	ApprovedAt  string `json:"approved_at"`
	ApprovedBy  string `json:"approved_by"`
	CandidateID string `json:"candidate_id"`
}

type CaseEnvResults struct {
	Environment EnvRef      `json:"environment"`
	Latest      *CaseResult `json:"latest"`
	History     []RunSquare `json:"history"`
}

type ChangedDeploy struct {
	BatchID    string `json:"batch_id"`
	Trigger    string `json:"trigger"`
	TriggerRef string `json:"trigger_ref"`
	URL        string `json:"url"`
	At         string `json:"at"`
}

type TaskRef struct {
	TaskID  string `json:"task_id"`
	BoardID string `json:"board_id"`
	TaskKey string `json:"task_key"`
}

type LastPass struct {
	RunID string `json:"run_id"`
	At    string `json:"at"`
}

type Band struct {
	Outcome          string          `json:"outcome"`
	Code             string          `json:"code"`
	Args             map[string]any  `json:"args"`
	Since            string          `json:"since"`
	LastPass         *LastPass       `json:"last_pass"`
	ChangedSincePass []ChangedDeploy `json:"changed_since_pass"`
	TaskOpened       *TaskRef        `json:"task_opened"`
}

type SelectedBatch struct {
	ID             string `json:"id"`
	CollectionID   string `json:"collection_id"`
	CollectionName string `json:"collection_name"`
	Trigger        string `json:"trigger"`
	TriggerRef     string `json:"trigger_ref"`
	CreatedBy      string `json:"created_by"`
	TaskID         string `json:"task_id"`
	BoardID        string `json:"board_id"`
}

type SelectedRun struct {
	EnvironmentID string         `json:"environment_id"`
	Run           *Run           `json:"run"`
	Batch         SelectedBatch  `json:"batch"`
	Band          Band           `json:"band"`
	Steps         []StepView     `json:"steps"`
	Findings      []FindingGroup `json:"findings"`
	VideoID       string         `json:"video_id"`
	PosterID      string         `json:"poster_id"`
	TakeID        string         `json:"take_id"`
	ReportMD      string         `json:"report_md"`
}

type CasePage struct {
	Case        *Case            `json:"case"`
	Feature     *CaseFeature     `json:"feature"`
	Collections []NameRef        `json:"collections"`
	RunsOn      []RunsOn         `json:"runs_on"`
	SecretsUsed []string         `json:"secrets_used"`
	Origin      *CaseOrigin      `json:"origin"`
	Results     []CaseEnvResults `json:"results"`
	Selected    *SelectedRun     `json:"selected"`
	Steps       []StepView       `json:"steps,omitempty"`
}

const (
	BandPassed         = "passed"
	BandCheckFailed    = "check_failed"
	BandStepFailed     = "step_failed"
	BandBlocked        = "blocked"
	BandAppUnavailable = "app_unavailable"
	BandRunnerFailed   = "runner_failed"
)

const historyLong = 20

var needKinds = map[string]bool{"account": true, "third_party_account": true, "environment": true, "device": true,
	"judgment": true}

func secretsUsed(take json.RawMessage) []string {
	out := []string{}
	steps := parseRawSteps(take)
	for i := range steps {
		if sec := steps[i].Secret; sec != "" && !containsStr(out, sec) {
			out = append(out, sec)
		}
	}
	sort.Strings(out)
	return out
}

// CasePage builds the case page for a case of any state but retired.
func (s *Store) CasePage(ctx context.Context, ws, ref, envID, runID string) (*CasePage, error) {
	c, err := s.GetCase(ctx, ws, ref, true)
	if err != nil {
		return nil, err
	}
	if c.State == StateRetired {
		return nil, apperr.NotFound("evidence.errors.case_not_found", "ref", ref)
	}
	one := []Case{*c}
	if err := s.attachLatest(ctx, ws, one); err != nil {
		return nil, err
	}
	*c = one[0]
	if c.Results == nil {
		c.Results = map[string]CaseResult{}
	}
	page := &CasePage{Case: c, Collections: []NameRef{}, RunsOn: []RunsOn{}, SecretsUsed: secretsUsed(c.Take),
		Results: []CaseEnvResults{}}
	if c.FeatureID != "" {
		if f, ferr := s.GetFeature(ctx, ws, c.FeatureID); ferr == nil {
			page.Feature = &CaseFeature{ID: f.ID, Name: f.Name, Critical: f.Critical}
		}
	}
	if err := s.casePlacement(ctx, ws, c, page); err != nil {
		return nil, err
	}
	page.Origin = s.caseOrigin(ctx, ws, c)
	if err := s.caseSelection(ctx, ws, c, page, envID, runID); err != nil {
		return nil, err
	}
	return page, nil
}

// caseSelection fills the run the page shows, or the take's steps alone when there is none.
func (s *Store) caseSelection(ctx context.Context, ws string, c *Case, page *CasePage, envID, runID string) error {
	sel, err := s.selectRun(ctx, ws, c, envID, runID)
	if err != nil {
		return err
	}
	if sel == nil {
		page.Steps = BuildStepView(c.Take, nil)
		return nil
	}
	page.Selected, err = s.selectedRun(ctx, ws, c, sel)
	return err
}

// casePlacement fills the page's collections, where the case runs, and its results per env.
func (s *Store) casePlacement(ctx context.Context, ws string, c *Case, page *CasePage) error {
	cols, err := s.collectionsWhere(ctx, `c.workspace_id = ? AND c.project_id = ?`, ws, c.ProjectID)
	if err != nil {
		return err
	}
	member, err := s.membership(ctx, cols)
	if err != nil {
		return err
	}
	for i := range cols {
		if (cols[i].Mode == ModeAll && c.State == StateLibrary) || containsStr(member[c.ID], cols[i].ID) {
			page.Collections = append(page.Collections, NameRef{ID: cols[i].ID, Name: cols[i].Name})
		}
	}
	envs, err := s.projectEnvs(ctx, ws, c.ProjectID, cols)
	if err != nil {
		return err
	}
	refs := map[string]EnvRef{}
	for i := range envs {
		e := &envs[i]
		refs[e.ID] = s.envRef(ctx, e)
		if c.State != StateLibrary {
			continue
		}
		if via := s.runsHere(ctx, c, e, cols, member); len(via) > 0 {
			page.RunsOn = append(page.RunsOn, RunsOn{Environment: refs[e.ID], Via: via})
		}
	}
	page.Results, err = s.caseEnvResults(ctx, ws, c, envs, refs)
	return err
}

// caseEnvResults: every env with a result or in the project, by label.
func (s *Store) caseEnvResults(ctx context.Context, ws string, c *Case, envs []Environment,
	refs map[string]EnvRef) ([]CaseEnvResults, error) {
	resultEnvs := append([]Environment(nil), envs...)
	for id := range c.Results {
		if _, ok := refs[id]; ok {
			continue
		}
		if e, gerr := s.GetEnvironment(ctx, ws, id); gerr == nil {
			refs[id] = s.envRef(ctx, e)
			resultEnvs = append(resultEnvs, *e)
		}
	}
	out := []CaseEnvResults{}
	for i := range resultEnvs {
		e := &resultEnvs[i]
		er := CaseEnvResults{Environment: refs[e.ID]}
		if r, ok := c.Results[e.ID]; ok {
			er.Latest = &r
		}
		var err error
		if er.History, err = s.caseHistory(ctx, c.ID, e.ID, historyLong); err != nil {
			return nil, err
		}
		out = append(out, er)
	}
	return out, nil
}

func (s *Store) caseOrigin(ctx context.Context, ws string, c *Case) *CaseOrigin {
	var o CaseOrigin
	var at sql.NullTime
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT id, task_id, test_case_key, decided_by, decided_at FROM evidence_candidates
		WHERE workspace_id = ? AND result_case_id = ? AND state IN ('approved', 'merged') ORDER BY decided_at DESC LIMIT 1`),
		ws, c.ID).Scan(&o.CandidateID, &o.TaskID, &o.TestCaseKey, &o.ApprovedBy, &at)
	switch {
	case err == nil:
		o.ApprovedAt = nullTimeStr(at)
	case c.SourceTaskID != "":
		o = CaseOrigin{TaskID: c.SourceTaskID, TestCaseKey: c.SourceCaseKey, ApprovedAt: rfc(c.CreatedAt), ApprovedBy: c.CreatedBy}
	default:
		return nil
	}
	o.TaskKey, o.BoardID = s.newTaskRefs().get(ctx, o.TaskID)
	return &o
}

// selectRun picks the run to show: the given one (of this case), else the newest finished run on the
// given env, else on the env with the newest result.
func (s *Store) selectRun(ctx context.Context, ws string, c *Case, envID, runID string) (*Run, error) {
	if runID != "" {
		r, err := s.GetRun(ctx, ws, runID)
		if err != nil || r.CaseID != c.ID {
			return nil, apperr.NotFound("evidence.errors.run_not_found", "id", runID)
		}
		return r, nil
	}
	if envID == "" {
		var newest time.Time
		for id := range c.Results {
			if at := c.Results[id].FinishedAt; at.After(newest) {
				newest, envID = at, id
			}
		}
	}
	if envID == "" {
		return nil, nil
	}
	var id string
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT r.id FROM evidence_runs r WHERE r.case_id = ? AND r.environment_id = ?
		AND r.finished_at IS NOT NULL AND `+mainLineCond+` ORDER BY r.finished_at DESC LIMIT 1`), c.ID, envID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	return s.GetRun(ctx, ws, id)
}

func (s *Store) selectedRun(ctx context.Context, ws string, c *Case, r *Run) (*SelectedRun, error) {
	b, err := s.GetBatch(ctx, ws, r.BatchID)
	if err != nil {
		return nil, err
	}
	take := r.Take
	if len(take) == 0 {
		take = c.Take
	}
	sel := &SelectedRun{EnvironmentID: r.EnvironmentID, Run: r, Steps: BuildStepView(take, r),
		Findings: GroupFindings(take, r.Findings), VideoID: r.VideoID, PosterID: r.PosterID, TakeID: r.TakeID,
		ReportMD: r.ReportMD,
		Batch: SelectedBatch{ID: b.ID, CollectionID: b.CollectionID, CollectionName: b.CollectionName, Trigger: b.Trigger,
			TriggerRef: b.TriggerRef, CreatedBy: b.CreatedBy, TaskID: b.TaskID, BoardID: b.BoardID}}
	sel.Run.Take = nil
	sel.Band = bandOf(r, sel.Steps)
	if res, ok := c.Results[r.EnvironmentID]; ok && res.RunID == r.ID {
		sel.Band.Since = rfc(res.Since)
	} else if r.FinishedAt != nil {
		sel.Band.Since = rfc(*r.FinishedAt)
	}
	if res, ok := c.Results[r.EnvironmentID]; ok && res.LastPassRunID != "" && res.LastPassAt != nil {
		sel.Band.LastPass = &LastPass{RunID: res.LastPassRunID, At: rfc(*res.LastPassAt)}
	}
	if sel.Band.Outcome != OutcomePass && sel.Band.LastPass != nil {
		if sel.Band.ChangedSincePass, err = s.deploysBetween(ctx, ws, r.EnvironmentID, *c.Results[r.EnvironmentID].LastPassAt,
			b.CreatedAt); err != nil {
			return nil, err
		}
	}
	if b.CollectionID != "" {
		if task := s.CollectionAlert(ctx, b.CollectionID, r.EnvironmentID); task != "" {
			key, board := s.newTaskRefs().get(ctx, task)
			sel.Band.TaskOpened = &TaskRef{TaskID: task, BoardID: board, TaskKey: key}
		}
	}
	return sel, nil
}

func bandOf(r *Run, steps []StepView) Band {
	band := Band{Outcome: r.Outcome, Args: map[string]any{}, ChangedSincePass: []ChangedDeploy{}}
	switch r.Outcome {
	case OutcomePass, OutcomeFlaky:
		band.Code = BandPassed
	case OutcomeFail:
		failBand(&band, steps)
	case OutcomeBlocked:
		band.Code = BandBlocked
		band.Args["need_kind"], band.Args["need_label"] = "", ""
		for _, f := range r.Failures {
			if needKinds[f.Kind] {
				band.Args["need_kind"], band.Args["need_label"] = f.Kind, f.Label
				break
			}
		}
	default:
		band.Code = BandRunnerFailed
		if r.OutcomeCause == CauseAppUnavailable {
			band.Code = BandAppUnavailable
		}
		band.Args["cause"] = r.OutcomeCause
	}
	return band
}

// failBand names the first failed check, else the first step with an error.
func failBand(band *Band, steps []StepView) {
	for i := range steps {
		for _, ch := range steps[i].Checks {
			if ch.Pass != nil && !*ch.Pass {
				band.Code = BandCheckFailed
				band.Args["step"], band.Args["check"] = steps[i].Index, ch.Label
				return
			}
		}
	}
	band.Code = BandStepFailed
	for i := range steps {
		if steps[i].Error != "" {
			band.Args["step"], band.Args["check"] = steps[i].Index, steps[i].Label
			return
		}
	}
}

func (s *Store) deploysBetween(ctx context.Context, ws, envID string, from, to time.Time) ([]ChangedDeploy, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT b.id, b.trigger, b.trigger_ref, b.source_commit, b.created_at,
			COALESCE(p.repo_url, '')
		FROM evidence_batches b JOIN evidence_environments e ON e.id = b.environment_id
		LEFT JOIN projects p ON p.id = e.project_id
		WHERE b.workspace_id = ? AND b.environment_id = ? AND b.trigger = 'deploy' AND b.created_at > ? AND b.created_at <= ?
		ORDER BY b.created_at`), ws, envID, from, to)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	out := []ChangedDeploy{}
	for rows.Next() {
		var d ChangedDeploy
		var commit, repoURL string
		var at time.Time
		if err = rows.Scan(&d.BatchID, &d.Trigger, &d.TriggerRef, &commit, &at, &repoURL); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_batches")
		}
		d.At = rfc(at)
		if repo, ok := GitHubRepo(repoURL); ok && commit != "" {
			d.URL = "https://github.com/" + repo + "/commit/" + commit
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// Alert tasks of collections (section 9): one open task per (collection, env).

func (s *Store) CollectionAlert(ctx context.Context, collectionID, envID string) string {
	var task string
	// No row and a failed read both mean no alert task to show.
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT task_id FROM evidence_collection_alerts WHERE collection_id = ?
		AND environment_id = ?`), collectionID, envID).Scan(&task); err != nil {
		return ""
	}
	return task
}

func (s *Store) SetCollectionAlert(ctx context.Context, collectionID, envID, taskID string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO evidence_collection_alerts (collection_id, environment_id, task_id, created_at)
		VALUES (?,?,?,?) ON CONFLICT (collection_id, environment_id) DO UPDATE SET task_id = EXCLUDED.task_id,
		created_at = EXCLUDED.created_at`), collectionID, envID, taskID, time.Now().UTC())
	return err
}

func (s *Store) ClearCollectionAlert(ctx context.Context, collectionID, envID string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM evidence_collection_alerts WHERE collection_id = ? AND environment_id = ?`),
		collectionID, envID)
	return err
}

// FailedKeysOf: keys of the runs of a batch whose outcome is fail or blocked.
func (s *Store) FailedKeysOf(ctx context.Context, b *Batch) ([]string, error) {
	sq, err := s.squaresOf(ctx, []Batch{*b}, s.newTaskRefs())
	if err != nil {
		return nil, err
	}
	return append(sq[0].FailedKeys, sq[0].BlockedKeys...), nil
}

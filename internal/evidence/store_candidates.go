package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// A candidate as stored.
type Candidate struct {
	ID                    string
	WorkspaceID           string
	ProjectID             string
	TaskID                string
	TestCaseID            string
	TestCaseKey           string
	Title                 string
	Position              int
	CaseID                string
	Suggestion            string
	ReasonCode            string
	ReasonArgs            map[string]any
	MergeIntoCaseID       string
	PairOf                string
	Similarity            float64
	ProposedFeatureID     string
	ProposedCollectionIDs []string
	ProdSafe              bool
	ProdSafeReason        string
	ProdSafeArgs          map[string]any
	MainBatchID           string
	MainResult            string
	MainPassed            int
	MainTotal             int
	State                 string
	ResultCaseID          string
	Undo                  json.RawMessage
	DecidedBy             string
	DecidedAt             *time.Time
	CreatedAt             time.Time
	ExpiresAt             time.Time
}

type KeyRef struct {
	ID  string `json:"id"`
	Key string `json:"key"`
}

type MergeInto struct {
	ID          string    `json:"id"`
	Key         string    `json:"key"`
	Title       string    `json:"title"`
	Collections []NameRef `json:"collections"`
}

type MainRun struct {
	RunID   string `json:"run_id"`
	Outcome string `json:"outcome"`
	At      string `json:"at"`
}

type CandidateRow struct {
	ID          string     `json:"id"`
	TaskID      string     `json:"task_id"`
	TestCaseID  string     `json:"test_case_id"`
	TestCaseKey string     `json:"test_case_key"`
	Title       string     `json:"title"`
	Suggestion  string     `json:"suggestion"`
	MergeInto   *MergeInto `json:"merge_into"`
	PairOf      string     `json:"pair_of"`
	Pair        []string   `json:"pair"`
	PairKeys    []string   `json:"pair_keys"`
	MainResult  string     `json:"main_result"`
	MainPassed  int        `json:"main_passed"`
	MainTotal   int        `json:"main_total"`
	MainRuns    []MainRun  `json:"main_runs"`
	Recommended bool       `json:"recommended"`
	State       string     `json:"state"`
	ResultCase  *KeyRef    `json:"result_case"`
	ExpiresAt   string     `json:"expires_at"`
	CaseID      string     `json:"-"`
	Position    int        `json:"-"`
}

type CandidateReason struct {
	Code string         `json:"code"`
	Args map[string]any `json:"args"`
}

type CandidateProposal struct {
	FeatureID      string          `json:"feature_id"`
	FeatureName    string          `json:"feature_name"`
	CollectionIDs  []string        `json:"collection_ids"`
	ProdSafe       bool            `json:"prod_safe"`
	ProdSafeReason CandidateReason `json:"prod_safe_reason"`
}

type RecordingStats struct {
	Steps      int    `json:"steps"`
	Checks     int    `json:"checks"`
	RecordedAt string `json:"recorded_at"`
}

type CandidateSimilar struct {
	Case      MergeIntoCase  `json:"case"`
	Candidate RecordingStats `json:"candidate"`
	Library   RecordingStats `json:"library"`
}

type MergeIntoCase struct {
	ID    string `json:"id"`
	Key   string `json:"key"`
	Title string `json:"title"`
}

type CandidateDetail struct {
	CandidateRow
	Reason   CandidateReason   `json:"reason"`
	Proposal CandidateProposal `json:"proposal"`
	Similar  *CandidateSimilar `json:"similar"`
}

type CandidateGroup struct {
	TaskID string `json:"-"`
	// When the task merged (or its candidates were made): the candidates' expiry minus 30 days.
	MergedAt   time.Time      `json:"-"`
	Candidates []CandidateRow `json:"candidates"`
}

type Decision struct {
	Action         string    `json:"action"`
	FeatureID      *string   `json:"feature_id"`
	NewFeatureName string    `json:"new_feature_name"`
	CollectionIDs  *[]string `json:"collection_ids"`
	ProdSafe       *bool     `json:"prod_safe"`
	Title          *string   `json:"title"`
	ByPerson       bool      `json:"-"`
}

const (
	ActionApprove       = "approve"
	ActionMerge         = "merge"
	ActionAddNew        = "add_new"
	ActionApproveMerged = "approve_merged"
	ActionSeparate      = "separate"
	ActionDiscard       = "discard"
)

type DecisionMessage struct {
	Code string         `json:"code"`
	Args map[string]any `json:"args"`
}

type DecisionResult struct {
	Candidate     CandidateRow    `json:"candidate"`
	Case          *KeyRef         `json:"case"`
	Message       DecisionMessage `json:"message"`
	NextID        *string         `json:"next_id"`
	DroppedChecks []string        `json:"dropped_checks"`
}

type candidateUndo struct {
	PrevState     string `json:"prev_state"`
	StagingCaseID string `json:"staging_case_id"`
	CreatedKey    string `json:"created_key"`
	PrevKey       string `json:"prev_key"`
	PrevFeatureID string `json:"prev_feature_id"`
	// The feature the approval created ("Nueva funcionalidad…"); undo deletes it if no case is left in it.
	CreatedFeatureID string            `json:"created_feature_id,omitempty"`
	PrevTitle        string            `json:"prev_title"`
	PrevSafe         bool              `json:"prev_safe"`
	PrevTake         json.RawMessage   `json:"prev_take,omitempty"`
	TargetCaseID     string            `json:"target_case_id"`
	TargetPrevTake   json.RawMessage   `json:"target_prev_take,omitempty"`
	TargetPrevSrc    string            `json:"target_prev_take_source"`
	TargetPrevSafe   bool              `json:"target_prev_safe"`
	TargetPrevAt     *time.Time        `json:"target_prev_take_at"`
	MovedRunIDs      []string          `json:"moved_run_ids"`
	AddedMembers     []string          `json:"added_memberships"`
	Secondary        []json.RawMessage `json:"secondary,omitempty"`
	SecondaryID      string            `json:"secondary_id,omitempty"`
}

//i18n:ignore SQL column list
const candidateCols = `x.id, x.workspace_id, x.project_id, x.task_id, x.test_case_id, x.test_case_key, x.title, x.position,
	x.case_id, x.suggestion, x.reason_code, x.reason_args::text, x.merge_into_case_id, x.pair_of, x.similarity,
	x.proposed_feature_id, x.proposed_collection_ids::text, x.prod_safe, x.prod_safe_reason, x.prod_safe_args::text,
	x.main_batch_id, x.main_result, x.main_passed, x.main_total, x.state, x.result_case_id, x.undo::text, x.decided_by,
	x.decided_at, x.created_at, x.expires_at`

func scanCandidate(r rowScanner) (Candidate, error) {
	var c Candidate
	var reasonArgs, cols, safeArgs, undo string
	var decided sql.NullTime
	err := r.Scan(&c.ID, &c.WorkspaceID, &c.ProjectID, &c.TaskID, &c.TestCaseID, &c.TestCaseKey, &c.Title, &c.Position,
		&c.CaseID, &c.Suggestion, &c.ReasonCode, &reasonArgs, &c.MergeIntoCaseID, &c.PairOf, &c.Similarity,
		&c.ProposedFeatureID, &cols, &c.ProdSafe, &c.ProdSafeReason, &safeArgs, &c.MainBatchID, &c.MainResult,
		&c.MainPassed, &c.MainTotal, &c.State, &c.ResultCaseID, &undo, &c.DecidedBy, &decided, &c.CreatedAt, &c.ExpiresAt)
	if err != nil {
		return c, err
	}
	for _, j := range []struct {
		raw string
		dst any
	}{{reasonArgs, &c.ReasonArgs}, {cols, &c.ProposedCollectionIDs}, {safeArgs, &c.ProdSafeArgs}} {
		if err := json.Unmarshal([]byte(j.raw), j.dst); err != nil {
			return c, err
		}
	}
	if c.ReasonArgs == nil {
		c.ReasonArgs = map[string]any{}
	}
	if c.ProdSafeArgs == nil {
		c.ProdSafeArgs = map[string]any{}
	}
	if c.ProposedCollectionIDs == nil {
		c.ProposedCollectionIDs = []string{}
	}
	c.Undo = json.RawMessage(undo)
	c.DecidedAt, c.CreatedAt, c.ExpiresAt = timePtr(decided), c.CreatedAt.UTC(), c.ExpiresAt.UTC()
	return c, nil
}

func objText(v any) string {
	b, err := json.Marshal(v)
	if err != nil || string(b) == "null" {
		return "{}"
	}
	return string(b)
}

func (s *Store) candidatesWhere(ctx context.Context, q queryRows, where string, args ...any) ([]Candidate, error) {
	rows, err := q.QueryContext(ctx, s.rb(`SELECT `+candidateCols+` FROM evidence_candidates x WHERE `+where+
		` ORDER BY x.position, x.created_at, x.id`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_candidates")
	}
	defer rows.Close()
	out := []Candidate{}
	for rows.Next() {
		c, scanErr := scanCandidate(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_candidates")
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

type queryRows interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func (s *Store) GetCandidateRow(ctx context.Context, ws, id string) (*Candidate, error) {
	c, err := scanCandidate(s.db.QueryRowContext(ctx, s.rb(`SELECT `+candidateCols+` FROM evidence_candidates x
		WHERE x.workspace_id = ? AND x.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.candidate_not_found", "id", id)
	}
	return &c, nil
}

// UpsertCandidates records the eligible test cases of a task as candidates. Known test cases are left
// alone, so merge then Done calls it twice harmlessly; a test case already in the library is skipped.
// Returns the new candidates that have a recording, for main verification.
func (s *Store) UpsertCandidates(ctx context.Context, ws, taskID string, srcs []CandidateSource) ([]Candidate, error) {
	var created []Candidate
	for i := range srcs {
		src := &srcs[i]
		var linked int
		if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FROM evidence_cases WHERE workspace_id = ?
			AND source_test_case_id = ? AND state <> 'retired' AND state <> 'candidate'`), ws, src.TestCaseID).Scan(&linked); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.insert_candidate")
		}
		if linked > 0 {
			continue
		}
		ok, suggestion, reason := ClassifySource(*src)
		if !ok {
			continue
		}
		c, err := s.insertCandidate(ctx, ws, taskID, *src, suggestion, reason)
		if err != nil {
			return nil, err
		}
		if c != nil {
			created = append(created, *c)
		}
	}
	if len(created) == 0 {
		return nil, nil
	}
	if err := s.dedupCandidates(ctx, ws, taskID, created); err != nil {
		return nil, err
	}
	var withCase []Candidate
	for i := range created {
		c, err := s.GetCandidateRow(ctx, ws, created[i].ID)
		if err != nil {
			return nil, err
		}
		if c.CaseID != "" {
			withCase = append(withCase, *c)
		}
	}
	return withCase, nil
}

func (s *Store) insertCandidate(ctx context.Context, ws, taskID string, src CandidateSource, suggestion, reason string) (*Candidate, error) {
	now := time.Now().UTC()
	from := now
	if src.MergedAt != nil {
		from = *src.MergedAt
	}
	c := Candidate{ID: newID(), WorkspaceID: ws, ProjectID: src.ProjectID, TaskID: taskID, TestCaseID: src.TestCaseID,
		TestCaseKey: src.TestCaseKey, Title: src.Title, Position: src.Position, Suggestion: suggestion, ReasonCode: reason,
		ReasonArgs: map[string]any{}, MainResult: MainNotRun, State: CandidatePending, CreatedAt: now,
		ExpiresAt: from.Add(candidateTTL), ProposedCollectionIDs: []string{}}
	if reason == ReasonNoRecording {
		c.ReasonArgs["why"] = noRecordingWhy(src)
	}
	v := ProdSafe(src.Take, nil)
	c.ProdSafe, c.ProdSafeReason, c.ProdSafeArgs = v.Safe, v.Code, v.Args
	res, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO evidence_candidates (id, workspace_id, project_id, task_id,
		test_case_id, test_case_key, title, position, suggestion, reason_code, reason_args, prod_safe, prod_safe_reason,
		prod_safe_args, main_result, state, created_at, expires_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,CAST(? AS jsonb),?,?,CAST(? AS jsonb),?,?,?,?)
		ON CONFLICT (workspace_id, test_case_id) DO NOTHING`), c.ID, ws, c.ProjectID, taskID, c.TestCaseID, c.TestCaseKey,
		c.Title, c.Position, c.Suggestion, c.ReasonCode, objText(c.ReasonArgs), c.ProdSafe, c.ProdSafeReason,
		objText(c.ProdSafeArgs), c.MainResult, c.State, c.CreatedAt, c.ExpiresAt)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_candidate")
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	if suggestion == SuggestAdd {
		staging, err := s.CreateCase(ctx, ws, "system", Case{Title: src.Title, Description: src.Description,
			Steps: src.Steps, Expected: src.Expected, Priority: normalizePriority(src.Priority), ProjectID: src.ProjectID,
			SourceTaskID: taskID, SourceCaseKey: src.TestCaseKey, SourceTestCaseID: src.TestCaseID, Take: src.Take,
			TakeSource: SourceTask, State: StateCandidate})
		if err != nil {
			return nil, err
		}
		c.CaseID = staging.ID
		if _, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET case_id = ? WHERE id = ?`), c.CaseID, c.ID); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.insert_candidate")
		}
	}
	return &c, nil
}

func normalizePriority(p string) string {
	if ValidPriority(p) {
		return p
	}
	return PriorityMedium
}

type sigCand struct {
	c    Candidate
	take json.RawMessage
	sig  []string
	at   time.Time
}

func (s *Store) caseTake(ctx context.Context, caseID string) (json.RawMessage, *time.Time) {
	var take sql.NullString
	var at sql.NullTime
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT take::text, take_updated_at FROM evidence_cases WHERE id = ?`),
		caseID).Scan(&take, &at); err != nil || !take.Valid {
		return nil, nil
	}
	return json.RawMessage(take.String), timePtr(at)
}

// dedupCandidates: same steps as a library case → merge; two new ones of the task alike → one pair;
// alike a pending one of another task → the older recording is discarded.
func (s *Store) dedupCandidates(ctx context.Context, ws, taskID string, created []Candidate) error {
	news := s.sigCands(ctx, created)
	merged, err := s.markLibraryDuplicates(ctx, ws, news)
	if err != nil {
		return err
	}
	paired, err := s.pairAlike(ctx, news, merged)
	if err != nil {
		return err
	}
	if err := s.discardOlderAlike(ctx, ws, taskID, news, func(id string) bool { return merged[id] || paired[id] }); err != nil {
		return err
	}
	for i := range news {
		if err := s.propose(ctx, ws, news[i].c.ID); err != nil {
			return err
		}
	}
	return nil
}

// sigCands reads the recordings of the new candidates that have one.
func (s *Store) sigCands(ctx context.Context, created []Candidate) []sigCand {
	var news []sigCand
	for i := range created {
		if created[i].CaseID == "" {
			continue
		}
		take, at := s.caseTake(ctx, created[i].CaseID)
		sc := sigCand{c: created[i], take: take, sig: StepSignature(take)}
		if at != nil {
			sc.at = *at
		}
		news = append(news, sc)
	}
	return news
}

// markLibraryDuplicates suggests a merge for each new candidate alike a library case; returns their ids.
func (s *Store) markLibraryDuplicates(ctx context.Context, ws string, news []sigCand) (map[string]bool, error) {
	merged := map[string]bool{}
	for i := range news {
		n := &news[i]
		target, sim, err := s.FindDuplicate(ctx, ws, n.c.ProjectID, n.take, n.c.CaseID)
		if err != nil {
			return nil, err
		}
		if target == nil {
			continue
		}
		merged[n.c.ID] = true
		if err := s.setSuggestion(ctx, n.c.ID, SuggestMerge, ReasonSameAsLibrary, map[string]any{"key": target.Key},
			target.ID, "", sim); err != nil {
			return nil, err
		}
	}
	return merged, nil
}

// pairAlike pairs two new candidates of the task with alike steps; the one with more checks is the
// primary. Returns the ids of every paired candidate.
func (s *Store) pairAlike(ctx context.Context, news []sigCand, merged map[string]bool) (map[string]bool, error) {
	paired := map[string]bool{}
	taken := func(c *sigCand) bool { return merged[c.c.ID] || paired[c.c.ID] }
	for i := range news {
		for j := i + 1; j < len(news); j++ {
			a, b := &news[i], &news[j]
			if taken(a) || taken(b) {
				continue
			}
			sim, ok := similar(a.sig, b.sig)
			if !ok {
				continue
			}
			primary, secondary := a, b
			if verifyCount(b.take) > verifyCount(a.take) {
				primary, secondary = b, a
			}
			paired[a.c.ID], paired[b.c.ID] = true, true
			args := map[string]any{"keys": []string{primary.c.TestCaseKey, secondary.c.TestCaseKey}}
			if err := s.setSuggestion(ctx, primary.c.ID, SuggestAddMerged, ReasonPairSameSteps, args, "", "", sim); err != nil {
				return nil, err
			}
			if err := s.setSuggestion(ctx, secondary.c.ID, SuggestAddMerged, ReasonPairSameSteps, args, "", primary.c.ID, sim); err != nil {
				return nil, err
			}
		}
	}
	return paired, nil
}

// discardOlderAlike: a new candidate alike a pending one of another task of the project → the older
// recording of the two is suggested for discard.
func (s *Store) discardOlderAlike(ctx context.Context, ws, taskID string, news []sigCand, skip func(string) bool) error {
	others, err := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.state = 'pending' AND x.task_id <> ?
		AND x.case_id <> '' AND x.suggestion = 'add'`, ws, taskID)
	if err != nil {
		return err
	}
	refs := s.newTaskRefs()
	for i := range news {
		if skip(news[i].c.ID) {
			continue
		}
		if err := s.discardOlderOf(ctx, &news[i], others, refs); err != nil {
			return err
		}
	}
	return nil
}

// discardOlderOf compares one new candidate with the pending ones of other tasks; it stops at the
// first comparison that discards the new one.
func (s *Store) discardOlderOf(ctx context.Context, n *sigCand, others []Candidate, refs *taskRefs) error {
	for j := range others {
		o := &others[j]
		if o.ProjectID != n.c.ProjectID {
			continue
		}
		otake, oat := s.caseTake(ctx, o.CaseID)
		sim, ok := similar(n.sig, StepSignature(otake))
		if !ok {
			continue
		}
		older, newer := o, &n.c
		if oat != nil && oat.After(n.at) {
			older, newer = &n.c, o
		}
		key, _ := refs.get(ctx, newer.TaskID)
		if err := s.setSuggestion(ctx, older.ID, SuggestDiscard, ReasonSameAsCandidate,
			map[string]any{"test_case_key": newer.TestCaseKey, "task_key": key}, "", "", sim); err != nil {
			return err
		}
		if older.ID == n.c.ID {
			return nil
		}
	}
	return nil
}

func (s *Store) setSuggestion(ctx context.Context, id, suggestion, reason string, args map[string]any, mergeInto, pairOf string,
	sim float64) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET suggestion = ?, reason_code = ?,
		reason_args = CAST(? AS jsonb), merge_into_case_id = ?, pair_of = ?, similarity = ? WHERE id = ?`),
		suggestion, reason, objText(args), mergeInto, pairOf, sim, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	return nil
}

// FindDuplicate: the library case of the project with a take most alike, at 0.85 or more.
func (s *Store) FindDuplicate(ctx context.Context, ws, projectID string, take json.RawMessage, exclude string) (*Case, float64, error) {
	sig := StepSignature(take)
	if len(sig) < 2 {
		return nil, 0, nil
	}
	var takeText sql.NullString
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+caseCols+`, c.take::text FROM evidence_cases c
		WHERE c.workspace_id = ? AND c.project_id = ? AND c.state = 'library' AND c.take IS NOT NULL AND c.id <> ?`),
		ws, projectID, exclude)
	if err != nil {
		return nil, 0, apperr.Wrap(err, "evidence.errors.list_cases")
	}
	defer rows.Close()
	var best *Case
	bestSim := 0.0
	for rows.Next() {
		c, scanErr := scanCase(rows, &takeText)
		if scanErr != nil {
			return nil, 0, apperr.Wrap(scanErr, "evidence.errors.list_cases")
		}
		sim, ok := similar(sig, StepSignature(json.RawMessage(takeText.String)))
		if ok && sim > bestSim {
			cc := c
			best, bestSim = &cc, sim
		}
	}
	return best, bestSim, rows.Err()
}

// propose fills a candidate's feature and collections: the merge target's feature, else the most
// common among the task's library cases, else the feature sharing a word of the title.
func (s *Store) propose(ctx context.Context, ws, id string) error {
	c, err := s.GetCandidateRow(ctx, ws, id)
	if err != nil {
		return err
	}
	feature, err := s.proposedFeature(ctx, ws, c)
	if err != nil {
		return err
	}
	cols := []string{}
	if feature != "" {
		if cols, err = s.queryIDs(ctx, s.db, `SELECT col.id FROM evidence_collections col
			WHERE col.workspace_id = ? AND col.project_id = ? AND col.mode = 'pick'
			AND (SELECT COUNT(*) FROM evidence_collection_cases m JOIN evidence_cases k ON k.id = m.case_id
				WHERE m.collection_id = col.id AND k.feature_id = ? AND k.state = 'library') * 2 >=
				(SELECT COUNT(*) FROM evidence_cases k WHERE k.feature_id = ? AND k.state = 'library')
			AND (SELECT COUNT(*) FROM evidence_cases k WHERE k.feature_id = ? AND k.state = 'library') > 0
			ORDER BY col.position`, ws, c.ProjectID, feature, feature, feature); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
	}
	_, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET proposed_feature_id = ?,
		proposed_collection_ids = CAST(? AS jsonb) WHERE id = ?`), feature, jsonText(cols), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	return nil
}

// proposedFeature: the merge target's feature, else the most common among the task's library cases,
// else the project's feature sharing most words with the title; "" when none applies.
func (s *Store) proposedFeature(ctx context.Context, ws string, c *Candidate) (string, error) {
	if c.MergeIntoCaseID != "" {
		feature, err := s.optionalString(ctx, `SELECT feature_id FROM evidence_cases WHERE id = ?`, c.MergeIntoCaseID)
		if err != nil || feature != "" {
			return feature, err
		}
	}
	feature, err := s.optionalString(ctx, `SELECT feature_id FROM evidence_cases WHERE workspace_id = ? AND source_task_id = ?
		AND state = 'library' AND feature_id <> '' GROUP BY feature_id ORDER BY COUNT(*) DESC, feature_id LIMIT 1`,
		ws, c.TaskID)
	if err != nil || feature != "" {
		return feature, err
	}
	feats, err := s.ListFeatures(ctx, ws, c.ProjectID)
	if err != nil {
		return "", err
	}
	words := titleWords(c.Title)
	best := 0
	for i := range feats {
		n := 0
		for w := range titleWords(feats[i].Name) {
			if words[w] {
				n++
			}
		}
		if n > best {
			best, feature = n, feats[i].ID
		}
	}
	return feature, nil
}

// optionalString reads a one-column string row; "" when there is no row.
func (s *Store) optionalString(ctx context.Context, query string, args ...any) (string, error) {
	var v string
	err := s.db.QueryRowContext(ctx, s.rb(query), args...).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	return v, nil
}

// MarkMainPending records the main verification batch of these candidates.
func (s *Store) MarkMainPending(ctx context.Context, ids []string, batchID string) error {
	for _, id := range ids {
		if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET main_batch_id = ?, main_result = 'pending',
			reason_code = CASE WHEN suggestion = 'add' THEN 'main_pending' ELSE reason_code END,
			reason_args = CASE WHEN suggestion = 'add' THEN '{}'::jsonb ELSE reason_args END WHERE id = ?`), batchID, id); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
	}
	return nil
}

// MarkMainNotRun: main verification could not run (no Sandbox, not merged).
func (s *Store) MarkMainNotRun(ctx context.Context, ids []string, why string) error {
	for _, id := range ids {
		if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET main_result = 'not_run',
			reason_code = CASE WHEN suggestion = 'add' THEN 'main_not_run' ELSE reason_code END,
			reason_args = CASE WHEN suggestion = 'add' THEN CAST(? AS jsonb) ELSE reason_args END WHERE id = ?`),
			objText(map[string]any{"why": why}), id); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
	}
	return nil
}

func (s *Store) mainRuns(ctx context.Context, batchID, caseID string) ([]*Run, error) {
	if batchID == "" || caseID == "" {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+runCols+runFrom+` WHERE r.batch_id = ? AND r.case_id = ?
		ORDER BY r.position`), batchID, caseID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	defer rows.Close()
	var out []*Run
	for rows.Next() {
		r, scanErr := scanRun(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_runs")
		}
		out = append(out, &r)
	}
	return out, rows.Err()
}

// OnMainBatch reads a finished main verification: all counted runs passed → pass; any failed →
// fail, and an add becomes a discard; nothing counted → not_run.
func (s *Store) OnMainBatch(ctx context.Context, b *Batch) error {
	cands, err := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.main_batch_id = ?`, b.WorkspaceID, b.ID)
	if err != nil {
		return err
	}
	for i := range cands {
		c := &cands[i]
		runs, err := s.mainRuns(ctx, b.ID, c.CaseID)
		if err != nil {
			return err
		}
		t := tallyMainRuns(runs)
		v := mainVerdict(c, t)
		take, _ := s.caseTake(ctx, c.CaseID)
		ps := ProdSafe(take, runs)
		if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET main_result = ?, main_passed = ?,
			main_total = ?, suggestion = ?, reason_code = ?, reason_args = CAST(? AS jsonb), prod_safe = ?,
			prod_safe_reason = ?, prod_safe_args = CAST(? AS jsonb) WHERE id = ?`), v.result, t.passed, t.total, v.suggestion,
			v.reason, objText(v.args), ps.Safe, ps.Code, objText(ps.Args), c.ID); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
	}
	return nil
}

// mainTally counts a candidate's main runs: not_run ones do not count; check is the first failed
// check of the first failed run.
type mainTally struct {
	passed, total int
	failed        bool
	check         string
}

func tallyMainRuns(runs []*Run) mainTally {
	var t mainTally
	for _, r := range runs {
		switch r.Outcome {
		case OutcomePass:
			t.passed++
			t.total++
		case OutcomeNotRun, "":
		default:
			t.total++
			if r.Outcome != OutcomeFail {
				continue
			}
			t.failed = true
			if t.check != "" {
				continue
			}
			for _, ch := range r.Checks {
				if !ch.Pass {
					t.check = ch.Label
					break
				}
			}
		}
	}
	return t
}

type mainOutcome struct {
	result, reason, suggestion string
	args                       map[string]any
}

func mainVerdict(c *Candidate, t mainTally) mainOutcome {
	v := mainOutcome{result: MainNotRun, reason: ReasonMainNotRun, suggestion: c.Suggestion,
		args: map[string]any{"why": MainWhySandboxFailed}}
	switch {
	case t.total == 0:
	case t.failed || t.passed < t.total:
		v.result, v.reason = MainFail, ReasonMainFailed
		v.args = map[string]any{"passed": t.passed, "total": t.total, "check": t.check}
		if c.Suggestion == SuggestAdd || c.Suggestion == SuggestAddMerged {
			v.suggestion = SuggestDiscard
		}
	default:
		v.result, v.reason, v.args = MainPass, ReasonMainPassed, map[string]any{"passed": t.passed, "total": t.total}
	}
	if c.Suggestion != SuggestAdd && v.suggestion == c.Suggestion {
		// merge / pair reasons stay; the main result is in its own columns.
		v.reason, v.args = c.ReasonCode, c.ReasonArgs
	}
	return v
}

func recommended(suggestion string) bool {
	return suggestion == SuggestAdd || suggestion == SuggestMerge || suggestion == SuggestAddMerged
}

// candidateRows decorates stored candidates for Por revisar; secondaries of a pair fold under their
// primary.
func (s *Store) candidateRows(ctx context.Context, cands []Candidate, fold bool) ([]CandidateRow, error) {
	byID := map[string]*Candidate{}
	secondaries := map[string][]*Candidate{}
	for i := range cands {
		byID[cands[i].ID] = &cands[i]
		if cands[i].PairOf != "" {
			secondaries[cands[i].PairOf] = append(secondaries[cands[i].PairOf], &cands[i])
		}
	}
	out := []CandidateRow{}
	for i := range cands {
		c := &cands[i]
		if fold && c.PairOf != "" && byID[c.PairOf] != nil {
			continue
		}
		row, err := s.candidateRow(ctx, c)
		if err != nil {
			return nil, err
		}
		if sec := secondaries[c.ID]; len(sec) > 0 {
			row.Pair, row.PairKeys = []string{c.ID}, []string{c.TestCaseKey}
			for _, x := range sec {
				row.Pair = append(row.Pair, x.ID)
				row.PairKeys = append(row.PairKeys, x.TestCaseKey)
			}
		}
		out = append(out, row)
	}
	return out, nil
}

func (s *Store) candidateRow(ctx context.Context, c *Candidate) (CandidateRow, error) {
	row := CandidateRow{ID: c.ID, TaskID: c.TaskID, TestCaseID: c.TestCaseID, TestCaseKey: c.TestCaseKey, Title: c.Title,
		Suggestion: c.Suggestion, PairOf: c.PairOf, MainResult: c.MainResult, MainPassed: c.MainPassed,
		MainTotal: c.MainTotal, MainRuns: []MainRun{}, Recommended: recommended(c.Suggestion), State: c.State,
		ExpiresAt: rfc(c.ExpiresAt), CaseID: c.CaseID, Position: c.Position}
	if c.CaseID != "" {
		var title string
		if err := s.db.QueryRowContext(ctx, s.rb(`SELECT title FROM evidence_cases WHERE id = ?`), c.CaseID).Scan(&title); err == nil {
			row.Title = title
		}
	}
	if c.MergeIntoCaseID != "" {
		mi, err := s.mergeInto(ctx, c.MergeIntoCaseID)
		if err != nil {
			return row, err
		}
		row.MergeInto = mi
	}
	runs, err := s.mainRuns(ctx, c.MainBatchID, c.CaseID)
	if err != nil {
		return row, err
	}
	if c.State == CandidateMerged && c.ResultCaseID != "" && len(runs) == 0 {
		if runs, err = s.mainRuns(ctx, c.MainBatchID, c.ResultCaseID); err != nil {
			return row, err
		}
	}
	for _, r := range runs {
		if r.FinishedAt == nil {
			continue
		}
		row.MainRuns = append(row.MainRuns, MainRun{RunID: r.ID, Outcome: r.Outcome, At: rfc(*r.FinishedAt)})
	}
	if c.ResultCaseID != "" {
		var k KeyRef
		if err := s.db.QueryRowContext(ctx, s.rb(`SELECT id, key FROM evidence_cases WHERE id = ?`), c.ResultCaseID).Scan(&k.ID, &k.Key); err == nil {
			row.ResultCase = &k
		}
	}
	return row, nil
}

// mergeInto: the library case a candidate would merge into, with its collections; nil when the case is gone.
func (s *Store) mergeInto(ctx context.Context, caseID string) (*MergeInto, error) {
	mi := MergeInto{Collections: []NameRef{}}
	var ws, projectID string
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT id, key, title, workspace_id, project_id FROM evidence_cases WHERE id = ?`),
		caseID).Scan(&mi.ID, &mi.Key, &mi.Title, &ws, &projectID); err != nil {
		return nil, nil
	}
	// Where the case runs: the collections that picked it and the project's whole-library ones,
	// which run it without a member row (the library counts them the same way).
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT col.id, col.name FROM evidence_collections col
		WHERE col.id IN (SELECT m.collection_id FROM evidence_collection_cases m WHERE m.case_id = ?)
			OR (col.mode = 'all' AND col.workspace_id = ? AND col.project_id = ?)
		ORDER BY col.position`), mi.ID, ws, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_candidates")
	}
	defer rows.Close()
	for rows.Next() {
		var n NameRef
		if err := rows.Scan(&n.ID, &n.Name); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_candidates")
		}
		mi.Collections = append(mi.Collections, n)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_candidates")
	}
	return &mi, nil
}

// ListCandidates: pending ones, or the ones decided since a time ("Revisados ahora"), grouped by task.
func (s *Store) ListCandidates(ctx context.Context, ws, projectID, state string, since time.Time) ([]CandidateGroup, map[string]int, error) {
	pid := projectID
	if pid == ProjectNone {
		pid = ""
	}
	where, args := `x.workspace_id = ? AND x.project_id = ? AND x.state = 'pending'`, []any{ws, pid}
	if state == "decided" {
		where, args = `x.workspace_id = ? AND x.project_id = ? AND x.state IN ('approved', 'merged', 'discarded')
			AND x.decided_at >= ?`, []any{ws, pid, since}
	}
	cands, err := s.candidatesWhere(ctx, s.db, where, args...)
	if err != nil {
		return nil, nil, err
	}
	rows, err := s.candidateRows(ctx, cands, true)
	if err != nil {
		return nil, nil, err
	}
	counts := map[string]int{"pending": 0, "recommended": 0, "tasks": 0}
	groups := groupCandidates(cands, rows)
	for i := range rows {
		if rows[i].State == CandidatePending {
			counts["pending"]++
			if rows[i].Recommended {
				counts["recommended"]++
			}
		}
	}
	counts["tasks"] = len(groups)
	return groups, counts, nil
}

// groupCandidates lays rows out as Por revisar lists them: one group per task, the task that merged
// last first, candidates by position inside a group. cands are the rows' candidates (and any pair
// secondaries), which say when each task merged.
func groupCandidates(cands []Candidate, rows []CandidateRow) []CandidateGroup {
	merged := map[string]time.Time{}
	for i := range cands {
		at := cands[i].ExpiresAt.Add(-candidateTTL)
		if m, ok := merged[cands[i].TaskID]; !ok || at.Before(m) {
			merged[cands[i].TaskID] = at
		}
	}
	groups := []CandidateGroup{}
	index := map[string]int{}
	for j := range rows {
		r := &rows[j]
		i, ok := index[r.TaskID]
		if !ok {
			i = len(groups)
			index[r.TaskID] = i
			groups = append(groups, CandidateGroup{TaskID: r.TaskID, MergedAt: merged[r.TaskID], Candidates: []CandidateRow{}})
		}
		groups[i].Candidates = append(groups[i].Candidates, *r)
	}
	sort.SliceStable(groups, func(a, b int) bool { return groups[a].MergedAt.After(groups[b].MergedAt) })
	for i := range groups {
		sort.SliceStable(groups[i].Candidates, func(a, b int) bool {
			return groups[i].Candidates[a].Position < groups[i].Candidates[b].Position
		})
	}
	return groups
}

// pendingOrder: ids of the project's pending candidates in the order Por revisar lists its rows (pair
// secondaries ride on their primary and are left out).
func (s *Store) pendingOrder(ctx context.Context, ws, projectID string) ([]string, error) {
	cands, err := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.project_id = ? AND x.state = 'pending'`,
		ws, projectID)
	if err != nil {
		return nil, err
	}
	rows := make([]CandidateRow, 0, len(cands))
	for i := range cands {
		if cands[i].PairOf == "" {
			rows = append(rows, CandidateRow{ID: cands[i].ID, TaskID: cands[i].TaskID, Position: cands[i].Position})
		}
	}
	var ids []string
	for _, g := range groupCandidates(cands, rows) {
		for i := range g.Candidates {
			ids = append(ids, g.Candidates[i].ID)
		}
	}
	return ids, nil
}

// nextPending: the first row after decided in the list as it was (before), still pending now (after);
// else the first pending row, as the list wraps.
func nextPending(before, after []string, decided string) *string {
	still := make(map[string]bool, len(after))
	for _, id := range after {
		still[id] = true
	}
	at := slices.Index(before, decided)
	for _, id := range before[at+1:] {
		if still[id] {
			return &id
		}
	}
	if len(after) > 0 {
		return &after[0]
	}
	return nil
}

// CandidateDetail is a candidate with its reason, proposal and the library case it resembles.
func (s *Store) CandidateDetail(ctx context.Context, ws, id string) (*CandidateDetail, *Candidate, error) {
	c, err := s.GetCandidateRow(ctx, ws, id)
	if err != nil {
		return nil, nil, err
	}
	cands := []Candidate{*c}
	if c.PairOf == "" {
		sec, serr := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.pair_of = ?`, ws, c.ID)
		if serr != nil {
			return nil, nil, serr
		}
		cands = append(cands, sec...)
	}
	rows, err := s.candidateRows(ctx, cands, true)
	if err != nil {
		return nil, nil, err
	}
	d := &CandidateDetail{CandidateRow: rows[0], Reason: CandidateReason{Code: c.ReasonCode, Args: c.ReasonArgs}}
	if d.Reason.Code == "" {
		d.Reason.Code = ReasonMainNotRun
	}
	d.Proposal = CandidateProposal{FeatureID: c.ProposedFeatureID, CollectionIDs: c.ProposedCollectionIDs,
		ProdSafe: c.ProdSafe, ProdSafeReason: CandidateReason{Code: c.ProdSafeReason, Args: c.ProdSafeArgs}}
	if d.Proposal.ProdSafeReason.Code == "" {
		d.Proposal.ProdSafeReason.Code = ProdSafeNotVerified
	}
	if c.ProposedFeatureID != "" {
		if f, err := s.GetFeature(ctx, ws, c.ProposedFeatureID); err == nil {
			d.Proposal.FeatureName = f.Name
		}
	}
	if c.MergeIntoCaseID != "" && c.CaseID != "" {
		lib, lerr := s.GetCase(ctx, ws, c.MergeIntoCaseID, true)
		cand, cerr := s.GetCase(ctx, ws, c.CaseID, true)
		if lerr == nil && cerr == nil {
			d.Similar = &CandidateSimilar{Case: MergeIntoCase{ID: lib.ID, Key: lib.Key, Title: lib.Title},
				Candidate: recordingStats(cand), Library: recordingStats(lib)}
		}
	}
	return d, c, nil
}

func recordingStats(c *Case) RecordingStats {
	st := RecordingStats{Steps: len(BuildStepView(c.Take, nil)), Checks: verifyCount(c.Take)}
	if c.TakeUpdatedAt != nil {
		st.RecordedAt = rfc(*c.TakeUpdatedAt)
	}
	return st
}

// DecideCandidate applies a person's decision in one transaction.
func (s *Store) DecideCandidate(ctx context.Context, ws, id, by string, d Decision) (*DecisionResult, error) {
	c, err := s.GetCandidateRow(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	if c.State != CandidatePending {
		return nil, apperr.Conflict("evidence.errors.candidate_decided")
	}
	featureID, err := s.decisionFeature(ctx, ws, c, &d)
	if err != nil {
		return nil, err
	}
	cols := c.ProposedCollectionIDs
	if d.CollectionIDs != nil {
		cols = *d.CollectionIDs
	}
	// next_id is the row after this one in the list, so the list's order is read before deciding.
	before, err := s.pendingOrder(ctx, ws, c.ProjectID)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	opts := approveOpts{featureID: featureID, collections: cols, safe: c.ProdSafe, title: d.Title,
		newFeature: strings.TrimSpace(d.NewFeatureName)}
	if d.ProdSafe != nil {
		opts.safe = *d.ProdSafe
	}
	res, err := s.applyDecision(ctx, tx, ws, by, c, &d, opts)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	updated, err := s.GetCandidateRow(ctx, ws, c.ID)
	if err != nil {
		return nil, err
	}
	if res.Candidate, err = s.candidateRow(ctx, updated); err != nil {
		return nil, err
	}
	if after, err := s.pendingOrder(ctx, ws, c.ProjectID); err == nil {
		res.NextID = nextPending(before, after, c.ID)
	}
	return res, nil
}

// decisionFeature: the feature the decision files the case under (the proposal unless the person
// picked one), checked to be of the candidate's project. A feature the person named is created by
// applyDecision, in the decision's transaction. A discard or a merge files nothing.
func (s *Store) decisionFeature(ctx context.Context, ws string, c *Candidate, d *Decision) (string, error) {
	featureID := c.ProposedFeatureID
	if d.FeatureID != nil {
		featureID = strings.TrimSpace(*d.FeatureID)
	}
	if !filesUnderFeature(d.Action) || strings.TrimSpace(d.NewFeatureName) != "" {
		return featureID, nil
	}
	if featureID != "" {
		f, err := s.GetFeature(ctx, ws, featureID)
		if err != nil {
			return "", err
		}
		if f.ProjectID != c.ProjectID {
			return "", apperr.Invalid("evidence.errors.feature_other_project")
		}
	}
	return featureID, nil
}

// filesUnderFeature: the actions that add a library case, and so file it under a feature.
func filesUnderFeature(action string) bool {
	switch action {
	case ActionApprove, ActionAddNew, ActionApproveMerged, ActionSeparate:
		return true
	}
	return false
}

// lockPendingCandidate takes the workspace lock and the candidate's row, and refuses one decided meanwhile.
func (s *Store) lockPendingCandidate(ctx context.Context, tx *sql.Tx, ws, id string) error {
	if err := s.lockWorkspace(ctx, tx, ws); err != nil {
		return apperr.Wrap(err, "evidence.errors.lock")
	}
	var st string
	if err := tx.QueryRowContext(ctx, s.rb(`SELECT state FROM evidence_candidates WHERE id = ? FOR UPDATE`), id).Scan(&st); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	if st != CandidatePending {
		return apperr.Conflict("evidence.errors.candidate_decided")
	}
	return nil
}

func (s *Store) applyDecision(ctx context.Context, tx *sql.Tx, ws, by string, c *Candidate, d *Decision,
	opts approveOpts) (*DecisionResult, error) {
	if err := s.lockPendingCandidate(ctx, tx, ws, c.ID); err != nil {
		return nil, err
	}
	if opts.newFeature != "" && filesUnderFeature(d.Action) {
		id, err := s.insertFeature(ctx, tx, ws, by, Feature{ProjectID: c.ProjectID, Name: opts.newFeature}, d.ByPerson)
		if err != nil {
			return nil, err
		}
		opts.featureID, opts.createdFeatureID = id, id
	}
	now := time.Now().UTC()
	res := &DecisionResult{DroppedChecks: []string{}}
	var k *KeyRef
	var err error
	code := ""
	switch d.Action {
	case ActionApprove, ActionAddNew:
		k, err = s.approveTx(ctx, tx, ws, by, c, opts, now, nil)
		code = "approved"
	case ActionMerge:
		k, err = s.mergeTx(ctx, tx, ws, by, c, d.ProdSafe != nil && *d.ProdSafe, now)
		code = "merged"
	case ActionApproveMerged, ActionSeparate:
		var dropped []string
		k, dropped, err = s.pairTx(ctx, tx, ws, by, c, opts, now, d.Action == ActionSeparate)
		res.DroppedChecks = dropped
		code = "approved_merged"
		if d.Action == ActionSeparate {
			code = "approved_separate"
		}
	case ActionDiscard:
		err = s.discardTx(ctx, tx, by, c, now)
		code = "discarded"
	default:
		return nil, apperr.Invalid("evidence.errors.decision_invalid", "action", d.Action)
	}
	if err != nil {
		return nil, err
	}
	res.Case, res.Message = k, DecisionMessage{Code: code, Args: map[string]any{}}
	if k != nil {
		res.Message.Args["key"] = k.Key
	}
	return res, nil
}

type approveOpts struct {
	featureID   string
	collections []string
	safe        bool
	title       *string
	// newFeature is the name of a feature to create and file the case under; createdFeatureID is
	// its id once created, kept in the undo.
	newFeature       string
	createdFeatureID string
}

func (s *Store) lockedCase(ctx context.Context, tx *sql.Tx, id string) (*Case, json.RawMessage, error) {
	var take sql.NullString
	c, err := scanCase(tx.QueryRowContext(ctx, s.rb(`SELECT `+caseCols+`, c.take::text FROM evidence_cases c
		WHERE c.id = ? FOR UPDATE`), id), &take)
	if err != nil {
		return nil, nil, notFound(err, "evidence.errors.case_not_found", "ref", id)
	}
	if take.Valid {
		return &c, json.RawMessage(take.String), nil
	}
	return &c, nil, nil
}

func (s *Store) approveTx(ctx context.Context, tx *sql.Tx, ws, by string, c *Candidate, o approveOpts, now time.Time,
	undo *candidateUndo) (*KeyRef, error) {
	if c.CaseID == "" {
		return nil, apperr.Conflict("evidence.errors.candidate_no_recording")
	}
	staging, _, err := s.lockedCase(ctx, tx, c.CaseID)
	if err != nil {
		return nil, err
	}
	if staging.State != StateCandidate {
		return nil, apperr.Conflict("evidence.errors.candidate_decided")
	}
	u := candidateUndo{PrevState: CandidatePending, StagingCaseID: staging.ID, PrevKey: staging.Key,
		PrevFeatureID: staging.FeatureID, PrevTitle: staging.Title, PrevSafe: staging.SafeForProd, AddedMembers: []string{}}
	if undo != nil {
		u.PrevTake, u.Secondary, u.SecondaryID = undo.PrevTake, undo.Secondary, undo.SecondaryID
	}
	u.CreatedFeatureID = o.createdFeatureID
	key, err := s.nextKey(ctx, tx, ws)
	if err != nil {
		return nil, err
	}
	u.CreatedKey = key
	title := staging.Title
	if o.title != nil {
		if title, err = normalizeTitle(*o.title); err != nil {
			return nil, err
		}
	}
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'library', key = ?, feature_id = ?,
		safe_for_prod = ?, title = ?, updated_by = ?, updated_at = ? WHERE id = ?`), key, o.featureID, o.safe, title, by,
		now, staging.ID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_case")
	}
	if u.AddedMembers, err = s.addToPickCollections(ctx, tx, ws, by, c.ProjectID, staging.ID, o.collections, now); err != nil {
		return nil, err
	}
	if err := s.markDecided(ctx, tx, c.ID, CandidateApproved, staging.ID, by, now, u); err != nil {
		return nil, err
	}
	return &KeyRef{ID: staging.ID, Key: key}, nil
}

// addToPickCollections adds the case to each listed pick collection of the workspace that is of its
// project (or of none); others are skipped. Returns the collections it was not already in.
func (s *Store) addToPickCollections(ctx context.Context, tx *sql.Tx, ws, by, projectID, caseID string, cols []string,
	now time.Time) ([]string, error) {
	added := []string{}
	for _, colID := range cols {
		var mode, project string
		if err := tx.QueryRowContext(ctx, s.rb(`SELECT mode, project_id FROM evidence_collections WHERE workspace_id = ? AND id = ?`),
			ws, colID).Scan(&mode, &project); err != nil || mode != ModePick || (project != "" && project != projectID) {
			continue
		}
		r, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_collection_cases (collection_id, case_id, added_by, added_at)
			VALUES (?,?,?,?) ON CONFLICT DO NOTHING`), colID, caseID, by, now)
		if err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.update_collection")
		}
		if n, _ := r.RowsAffected(); n == 0 {
			continue
		}
		added = append(added, colID)
		if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_collections SET version = version + 1 WHERE id = ?`), colID); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.update_collection")
		}
	}
	return added, nil
}

func (s *Store) markDecided(ctx context.Context, tx *sql.Tx, id, state, result, by string, now time.Time, u candidateUndo) error {
	if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET state = ?, result_case_id = ?, decided_by = ?,
		decided_at = ?, undo = CAST(? AS jsonb) WHERE id = ?`), state, result, by, now, objText(u), id); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	return nil
}

func (s *Store) mergeTx(ctx context.Context, tx *sql.Tx, ws, by string, c *Candidate, keepSafe bool, now time.Time) (*KeyRef, error) {
	if c.CaseID == "" {
		return nil, apperr.Conflict("evidence.errors.candidate_no_recording")
	}
	if c.MergeIntoCaseID == "" {
		return nil, apperr.Conflict("evidence.errors.candidate_no_target")
	}
	target, targetTake, err := s.lockedCase(ctx, tx, c.MergeIntoCaseID)
	if err != nil || target.State != StateLibrary || target.WorkspaceID != ws {
		return nil, apperr.Conflict("evidence.errors.candidate_target_gone")
	}
	staging, take, err := s.lockedCase(ctx, tx, c.CaseID)
	if err != nil {
		return nil, err
	}
	u := candidateUndo{PrevState: CandidatePending, StagingCaseID: staging.ID, PrevKey: staging.Key,
		TargetCaseID: target.ID, TargetPrevTake: targetTake, TargetPrevSrc: target.TakeSource,
		TargetPrevSafe: target.SafeForProd, TargetPrevAt: target.TakeUpdatedAt, AddedMembers: []string{}, MovedRunIDs: []string{}}
	safe := target.SafeForProd && keepSafe
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET take = CAST(? AS jsonb), take_source = ?,
		take_updated_at = ?, safe_for_prod = ?, updated_by = ?, updated_at = ? WHERE id = ?`), nullableTake(take),
		SourceTask, now, safe, by, now, target.ID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_case")
	}
	moved, err := s.moveRuns(ctx, tx, staging.ID, target.ID, nil)
	if err != nil {
		return nil, err
	}
	u.MovedRunIDs = moved
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'retired', updated_at = ? WHERE id = ?`),
		now, staging.ID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_case")
	}
	if err := s.markDecided(ctx, tx, c.ID, CandidateMerged, target.ID, by, now, u); err != nil {
		return nil, err
	}
	return &KeyRef{ID: target.ID, Key: target.Key}, nil
}

func nullableTake(t json.RawMessage) any {
	if len(t) == 0 {
		return nil
	}
	return string(t)
}

// moveRuns moves runs between cases (only ids when given) and replays them as results of the new case.
func (s *Store) moveRuns(ctx context.Context, tx *sql.Tx, from, to string, only []string) ([]string, error) {
	q, args := `SELECT id FROM evidence_runs WHERE case_id = ? ORDER BY finished_at NULLS LAST`, []any{from}
	if only != nil {
		if len(only) == 0 {
			return []string{}, nil
		}
		//i18n:ignore SQL fragment
		q = `SELECT id FROM evidence_runs WHERE case_id = ? AND id IN (` + placeholders(len(only)) + `) ORDER BY finished_at NULLS LAST`
		for _, id := range only {
			args = append(args, id)
		}
	}
	ids, err := s.queryIDs(ctx, tx, q, args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_case")
	}
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_runs SET case_id = ? WHERE id = ?`), to, id); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.update_case")
		}
		if err := s.resultOfRun(ctx, tx, id); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

func (s *Store) pairTx(ctx context.Context, tx *sql.Tx, ws, by string, c *Candidate, o approveOpts, now time.Time,
	separate bool) (*KeyRef, []string, error) {
	if c.PairOf != "" {
		return nil, nil, apperr.Conflict("evidence.errors.candidate_not_primary")
	}
	secs, err := s.candidatesWhere(ctx, tx, `x.pair_of = ? AND x.state = 'pending'`, c.ID)
	if err != nil {
		return nil, nil, err
	}
	if separate {
		k, serr := s.approveSeparately(ctx, tx, ws, by, c, secs, o, now)
		return k, []string{}, serr
	}
	if c.CaseID == "" {
		return nil, nil, apperr.Conflict("evidence.errors.candidate_no_recording")
	}
	_, ptake, err := s.lockedCase(ctx, tx, c.CaseID)
	if err != nil {
		return nil, nil, err
	}
	merged, dropped, err := s.mergeSecondaryTakes(ctx, tx, ptake, secs)
	if err != nil {
		return nil, nil, err
	}
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET take = CAST(? AS jsonb), take_updated_at = ? WHERE id = ?`),
		nullableTake(merged), now, c.CaseID); err != nil {
		return nil, nil, apperr.Wrap(err, "evidence.errors.update_case")
	}
	u := candidateUndo{PrevTake: ptake}
	if len(secs) > 0 {
		u.SecondaryID = secs[len(secs)-1].ID
	}
	k, err := s.approveTx(ctx, tx, ws, by, c, o, now, &u)
	if err != nil {
		return nil, nil, err
	}
	for i := range secs {
		if err := s.retireSecondary(ctx, tx, &secs[i], k.ID, by, now); err != nil {
			return nil, nil, err
		}
	}
	return k, dropped, nil
}

// approveSeparately approves the primary and each secondary as cases of their own.
func (s *Store) approveSeparately(ctx context.Context, tx *sql.Tx, ws, by string, c *Candidate, secs []Candidate,
	o approveOpts, now time.Time) (*KeyRef, error) {
	k, err := s.approveTx(ctx, tx, ws, by, c, o, now, nil)
	if err != nil {
		return nil, err
	}
	for i := range secs {
		so := approveOpts{featureID: o.featureID, collections: o.collections, safe: secs[i].ProdSafe}
		if _, err := s.approveTx(ctx, tx, ws, by, &secs[i], so, now, nil); err != nil {
			return nil, err
		}
	}
	return k, nil
}

// mergeSecondaryTakes folds each secondary's checks into the primary's take; dropped lists the checks
// with no matching action.
func (s *Store) mergeSecondaryTakes(ctx context.Context, tx *sql.Tx, ptake json.RawMessage,
	secs []Candidate) (json.RawMessage, []string, error) {
	merged := ptake
	dropped := []string{}
	for i := range secs {
		_, stake, err := s.lockedCase(ctx, tx, secs[i].CaseID)
		if err != nil {
			return nil, nil, err
		}
		var d []string
		if merged, d, err = MergeTakes(merged, stake); err != nil {
			return nil, nil, err
		}
		dropped = append(dropped, d...)
	}
	return merged, dropped, nil
}

// retireSecondary retires a secondary's staging case and marks it merged into the approved case.
func (s *Store) retireSecondary(ctx context.Context, tx *sql.Tx, sec *Candidate, into, by string, now time.Time) error {
	su := candidateUndo{PrevState: CandidatePending, StagingCaseID: sec.CaseID, AddedMembers: []string{}}
	if sec.CaseID != "" {
		err := tx.QueryRowContext(ctx, s.rb(`SELECT key FROM evidence_cases WHERE id = ?`), sec.CaseID).Scan(&su.PrevKey)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return apperr.Wrap(err, "evidence.errors.update_case")
		}
		if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'retired', updated_at = ? WHERE id = ?`),
			now, sec.CaseID); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_case")
		}
	}
	return s.markDecided(ctx, tx, sec.ID, CandidateMerged, into, by, now, su)
}

func (s *Store) discardTx(ctx context.Context, tx *sql.Tx, by string, c *Candidate, now time.Time) error {
	u := candidateUndo{PrevState: CandidatePending, StagingCaseID: c.CaseID, AddedMembers: []string{}}
	if c.CaseID != "" {
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'retired', updated_at = ? WHERE id = ?
			AND state = 'candidate'`), now, c.CaseID); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_case")
		}
	}
	return s.markDecided(ctx, tx, c.ID, CandidateDiscarded, "", by, now, u)
}

// Bulk results.
type BulkResult struct {
	ID     string  `json:"id"`
	OK     bool    `json:"ok"`
	Action string  `json:"action,omitempty"`
	Case   *KeyRef `json:"case,omitempty"`
	Code   string  `json:"code,omitempty"`
	Error  string  `json:"error,omitempty"`
}

// BulkAction maps the list head's Aprobar onto each suggestion's approving action; blocked ones have
// nothing to approve.
func BulkAction(action, suggestion string) (string, bool) {
	if action == ActionDiscard {
		return ActionDiscard, true
	}
	switch suggestion {
	case SuggestAdd, SuggestDiscard:
		return ActionApprove, true
	case SuggestMerge:
		return ActionMerge, true
	case SuggestAddMerged:
		return ActionApproveMerged, true
	}
	return "", false
}

const undoWindow = 24 * time.Hour

// UndoCandidate restores a decision taken in the last 24 hours, unless its case got a new take or a
// run since.
func (s *Store) UndoCandidate(ctx context.Context, ws, id string, now time.Time) error {
	c, err := s.GetCandidateRow(ctx, ws, id)
	if err != nil {
		return err
	}
	if c.State == CandidatePending || c.State == CandidateExpired || c.DecidedAt == nil {
		return apperr.Conflict("evidence.errors.candidate_undo_stale")
	}
	if now.Sub(*c.DecidedAt) > undoWindow {
		return apperr.Conflict("evidence.errors.candidate_undo_stale")
	}
	var u candidateUndo
	if err = json.Unmarshal(c.Undo, &u); err != nil {
		return apperr.Conflict("evidence.errors.candidate_undo_stale")
	}
	if c.ResultCaseID != "" {
		var changed bool
		if err = s.db.QueryRowContext(ctx, s.rb(`SELECT
				COALESCE((SELECT take_updated_at > ? FROM evidence_cases WHERE id = ?), FALSE)
				OR EXISTS (SELECT 1 FROM evidence_runs WHERE case_id = ? AND created_at > ?)`),
			c.DecidedAt.Add(time.Second), c.ResultCaseID, c.ResultCaseID, *c.DecidedAt).Scan(&changed); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
		if changed {
			return apperr.Conflict("evidence.errors.candidate_undo_stale")
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	switch c.State {
	case CandidateApproved:
		err = s.undoApprove(ctx, tx, c, u)
	case CandidateMerged:
		err = s.undoMerge(ctx, tx, u)
	case CandidateDiscarded:
		if u.StagingCaseID != "" {
			_, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'candidate' WHERE id = ? AND state = 'retired'`),
				u.StagingCaseID)
		}
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	if err := s.markPending(ctx, tx, c.ID); err != nil {
		return err
	}
	return wrapCommit(tx.Commit())
}

func wrapCommit(err error) error {
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.commit")
	}
	return nil
}

func (s *Store) markPending(ctx context.Context, tx *sql.Tx, id string) error {
	if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET state = 'pending', result_case_id = '',
		decided_by = '', decided_at = NULL, undo = '{}'::jsonb WHERE id = ?`), id); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	return nil
}

func (s *Store) undoApprove(ctx context.Context, tx *sql.Tx, c *Candidate, u candidateUndo) error {
	if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'candidate', key = ?, feature_id = ?,
		title = ?, safe_for_prod = ? WHERE id = ?`), u.PrevKey, u.PrevFeatureID, u.PrevTitle, u.PrevSafe, u.StagingCaseID); err != nil {
		return err
	}
	for _, col := range u.AddedMembers {
		if _, err := tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_collection_cases WHERE collection_id = ? AND case_id = ?`),
			col, u.StagingCaseID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_collections SET version = version + 1 WHERE id = ?`), col); err != nil {
			return err
		}
	}
	if len(u.PrevTake) > 0 {
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET take = CAST(? AS jsonb) WHERE id = ?`),
			string(u.PrevTake), u.StagingCaseID); err != nil {
			return err
		}
	}
	// The secondaries of an approved pair go back too.
	secs, err := s.candidatesWhere(ctx, tx, `x.pair_of = ? AND x.state = 'merged' AND x.result_case_id = ?`, c.ID, u.StagingCaseID)
	if err != nil {
		return err
	}
	for i := range secs {
		if secs[i].CaseID != "" {
			if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'candidate' WHERE id = ? AND state = 'retired'`),
				secs[i].CaseID); err != nil {
				return err
			}
		}
		if err := s.markPending(ctx, tx, secs[i].ID); err != nil {
			return err
		}
	}
	return s.dropCreatedFeature(ctx, tx, u.CreatedFeatureID)
}

// dropCreatedFeature deletes the feature an approval created, unless some case is filed under it now
// (a case approved separately with it, or one a person moved there) or a pending candidate proposes it.
func (s *Store) dropCreatedFeature(ctx context.Context, tx *sql.Tx, featureID string) error {
	if featureID == "" {
		return nil
	}
	_, err := tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_features f WHERE f.id = ?
		AND NOT EXISTS (SELECT 1 FROM evidence_cases c WHERE c.feature_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM evidence_candidates x WHERE x.proposed_feature_id = f.id AND x.state = 'pending')`),
		featureID)
	return err
}

func (s *Store) undoMerge(ctx context.Context, tx *sql.Tx, u candidateUndo) error {
	if u.TargetCaseID == "" {
		// A secondary of a pair: its primary's undo restores it.
		if u.StagingCaseID != "" {
			_, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'candidate' WHERE id = ? AND state = 'retired'`),
				u.StagingCaseID)
			return err
		}
		return nil
	}
	if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET take = CAST(? AS jsonb), take_source = ?,
		take_updated_at = ?, safe_for_prod = ? WHERE id = ?`), nullableTake(u.TargetPrevTake), u.TargetPrevSrc,
		u.TargetPrevAt, u.TargetPrevSafe, u.TargetCaseID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'candidate' WHERE id = ?`), u.StagingCaseID); err != nil {
		return err
	}
	if len(u.MovedRunIDs) > 0 {
		args := []any{u.StagingCaseID}
		for _, id := range u.MovedRunIDs {
			args = append(args, id)
		}
		//i18n:ignore SQL fragment
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_runs SET case_id = ? WHERE id IN (`+placeholders(len(u.MovedRunIDs))+`)`),
			args...); err != nil {
			return err
		}
	}
	return s.rebuildResults(ctx, tx, u.TargetCaseID)
}

// rebuildResults recomputes a case's last results from its runs.
func (s *Store) rebuildResults(ctx context.Context, tx *sql.Tx, caseID string) error {
	if _, err := tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_case_results WHERE case_id = ?`), caseID); err != nil {
		return err
	}
	ids, err := s.queryIDs(ctx, tx, `SELECT id FROM evidence_runs WHERE case_id = ? AND finished_at IS NOT NULL
		ORDER BY finished_at`, caseID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.resultOfRun(ctx, tx, id); err != nil {
			return err
		}
	}
	return nil
}

// ResolveCandidatesForTestCase marks the pending candidates of a test case as approved into caseID
// (a person recorded it by hand); their staging cases retire. No-op when there are none.
func (s *Store) ResolveCandidatesForTestCase(ctx context.Context, ws, testCaseID, caseID, by string) error {
	cands, err := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.test_case_id = ? AND x.state = 'pending'`, ws, testCaseID)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	for i := range cands {
		c := &cands[i]
		if _, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_candidates SET state = 'approved', result_case_id = ?,
			decided_by = ?, decided_at = ? WHERE id = ?`), caseID, by, now, c.ID); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_candidate")
		}
		if c.CaseID != "" && c.CaseID != caseID {
			if _, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET state = 'retired', updated_at = ? WHERE id = ?`),
				now, c.CaseID); err != nil {
				return apperr.Wrap(err, "evidence.errors.update_case")
			}
		}
	}
	return nil
}

// ExpireCandidates: pending candidates past their date expire and their staging cases go; retired
// cases older than 30 days and drafts untouched for 7 days are deleted. Returns artifact paths to
// remove.
func (s *Store) ExpireCandidates(ctx context.Context, now time.Time) ([]string, error) {
	gone, err := s.caseRefs(ctx, `UPDATE evidence_candidates SET state = 'expired'
		WHERE state = 'pending' AND expires_at < ? RETURNING workspace_id, case_id`, now)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_candidate")
	}
	old, err := s.caseRefs(ctx, `SELECT workspace_id, id FROM evidence_cases
		WHERE (state = 'retired' AND updated_at < ?) OR (state = 'draft' AND updated_at < ?)`,
		now.Add(-candidateTTL), now.Add(-7*24*time.Hour))
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.delete_case")
	}
	var paths []string
	for _, r := range append(gone, old...) {
		_, p, err := s.DeleteCase(ctx, r.ws, r.id)
		if err != nil && apperr.KindOf(err) != apperr.KindNotFound {
			return paths, err
		}
		paths = append(paths, p...)
	}
	return paths, nil
}

type wsCaseRef struct{ ws, id string }

// caseRefs runs a query of (workspace_id, case_id) rows; rows with no case id are left out.
func (s *Store) caseRefs(ctx context.Context, query string, args ...any) ([]wsCaseRef, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []wsCaseRef
	for rows.Next() {
		var r wsCaseRef
		if err := rows.Scan(&r.ws, &r.id); err != nil {
			return nil, err
		}
		if r.id != "" {
			out = append(out, r)
		}
	}
	return out, rows.Err()
}

type TaskLibraryLink struct {
	CandidateID    string  `json:"candidate_id"`
	CandidateState string  `json:"candidate_state"`
	Suggestion     string  `json:"suggestion"`
	LibraryCase    *KeyRef `json:"library_case"`
}

// TaskLibraryLinks: for each test case of a task, its candidate and the library case it became.
func (s *Store) TaskLibraryLinks(ctx context.Context, ws, taskID string) (map[string]TaskLibraryLink, error) {
	out := map[string]TaskLibraryLink{}
	cands, err := s.candidatesWhere(ctx, s.db, `x.workspace_id = ? AND x.task_id = ?`, ws, taskID)
	if err != nil {
		return nil, err
	}
	for i := range cands {
		c := &cands[i]
		l := TaskLibraryLink{CandidateID: c.ID, CandidateState: c.State, Suggestion: c.Suggestion}
		if c.ResultCaseID != "" && (c.State == CandidateApproved || c.State == CandidateMerged) {
			l.LibraryCase = s.libraryKeyRef(ctx, c.ResultCaseID)
		}
		out[c.TestCaseID] = l
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT source_test_case_id, id, key FROM evidence_cases
		WHERE workspace_id = ? AND source_task_id = ? AND source_test_case_id <> '' AND state IN ('library', 'archived')
		ORDER BY created_at`), ws, taskID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_cases")
	}
	defer rows.Close()
	for rows.Next() {
		var tc string
		var k KeyRef
		if err = rows.Scan(&tc, &k.ID, &k.Key); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_cases")
		}
		l := out[tc]
		if l.LibraryCase == nil {
			kk := k
			l.LibraryCase = &kk
		}
		out[tc] = l
	}
	return out, rows.Err()
}

// libraryKeyRef: the key of a case in the library or archived; nil for any other case or none.
func (s *Store) libraryKeyRef(ctx context.Context, id string) *KeyRef {
	var k KeyRef
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT id, key FROM evidence_cases WHERE id = ? AND state IN ('library', 'archived')`),
		id).Scan(&k.ID, &k.Key); err != nil {
		return nil
	}
	return &k
}

// ExistingCaseForTestCase: a non-retired library-side case already made from this test case.
func (s *Store) ExistingCaseForTestCase(ctx context.Context, ws, testCaseID string) (*Case, error) {
	c, err := scanCase(s.db.QueryRowContext(ctx, s.rb(`SELECT `+caseCols+` FROM evidence_cases c WHERE c.workspace_id = ?
		AND c.source_test_case_id = ? AND c.state IN ('library', 'archived', 'draft') ORDER BY c.created_at LIMIT 1`),
		ws, testCaseID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_cases")
	}
	return &c, nil
}

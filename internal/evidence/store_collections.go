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
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

type Collection struct {
	ID             string     `json:"id"`
	WorkspaceID    string     `json:"-"`
	ProjectID      string     `json:"project_id"`
	Name           string     `json:"name"`
	Version        int        `json:"version"`
	Position       int        `json:"position"`
	Mode           string     `json:"mode"`
	Trigger        string     `json:"trigger"`
	Schedule       string     `json:"schedule"`
	ScheduleTZ     string     `json:"schedule_tz"`
	SchedulePreset *Preset    `json:"schedule_preset"`
	EnvironmentIDs []string   `json:"environment_ids"`
	Environments   []EnvRef   `json:"environments"`
	OnFail         string     `json:"on_fail"`
	CaseIDs        []string   `json:"case_ids"`
	CaseCount      int        `json:"case_count"`
	SafeCount      int        `json:"safe_count"`
	NextRunAt      *time.Time `json:"next_run_at"`
	DeployRepos    []string   `json:"deploy_repos"`
	Last           []EnvLast  `json:"last"`
	Squares        []Square   `json:"squares"`
	// Filled by the API for the caller's role.
	Can             CollectionCan `json:"can"`
	LastScheduledAt *time.Time    `json:"-"`
	CreatedAt       time.Time     `json:"-"`
	UpdatedBy       string        `json:"-"`
	// Members, CollectionDetail only.
	Cases []CollectionCase `json:"cases,omitempty"`
}

type CollectionCan struct {
	Edit   Permission `json:"edit"`
	Delete Permission `json:"delete"`
	Run    Permission `json:"run"`
}

type EnvLast struct {
	Environment EnvRef  `json:"environment"`
	Square      *Square `json:"square"`
}

type CollectionCase struct {
	ID          string  `json:"id"`
	Key         string  `json:"key"`
	Title       string  `json:"title"`
	FeatureID   string  `json:"feature_id"`
	FeatureName string  `json:"feature_name"`
	Outcome     *string `json:"outcome"`
	SafeForProd bool    `json:"safe_for_prod"`
	State       string  `json:"state"`
}

type CollectionInput struct {
	Name           string   `json:"name"`
	Mode           string   `json:"mode"`
	Trigger        string   `json:"trigger"`
	Schedule       string   `json:"schedule"`
	SchedulePreset *Preset  `json:"schedule_preset"`
	ScheduleTZ     string   `json:"schedule_tz"`
	EnvironmentIDs []string `json:"environment_ids"`
	OnFail         string   `json:"on_fail"`
	CaseIDs        []string `json:"case_ids"`
}

// Omitted fields keep their value; CaseIDs replaces the member list when set.
type CollectionPatch struct {
	Name           *string   `json:"name"`
	Mode           *string   `json:"mode"`
	Trigger        *string   `json:"trigger"`
	Schedule       *string   `json:"schedule"`
	SchedulePreset *Preset   `json:"schedule_preset"`
	ScheduleTZ     *string   `json:"schedule_tz"`
	EnvironmentIDs *[]string `json:"environment_ids"`
	OnFail         *string   `json:"on_fail"`
	CaseIDs        *[]string `json:"case_ids"`
}

type MembershipRequest struct {
	CaseIDs []string `json:"case_ids"`
	Add     []string `json:"add"`
	Remove  []string `json:"remove"`
}

type MembershipResult struct {
	Collections     []Collection        `json:"collections"`
	Added           map[string][]string `json:"added"`
	Removed         map[string][]string `json:"removed"`
	ProdStagingOnly map[string][]string `json:"prod_staging_only"`
	Undo            MembershipRequest   `json:"undo"`
}

//i18n:ignore SQL column list
const collectionCols = `c.id, c.workspace_id, c.project_id, c.name, c.version, c.position, c.mode, c.trigger, c.schedule,
	c.schedule_tz, c.environment_ids::text, c.on_fail, c.last_scheduled_at, c.created_at, c.updated_by`

func scanCollection(r rowScanner) (Collection, error) {
	var c Collection
	var envs string
	var last sql.NullTime
	err := r.Scan(&c.ID, &c.WorkspaceID, &c.ProjectID, &c.Name, &c.Version, &c.Position, &c.Mode, &c.Trigger,
		&c.Schedule, &c.ScheduleTZ, &envs, &c.OnFail, &last, &c.CreatedAt, &c.UpdatedBy)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal([]byte(envs), &c.EnvironmentIDs); err != nil {
		return c, err
	}
	if c.EnvironmentIDs == nil {
		c.EnvironmentIDs = []string{}
	}
	c.LastScheduledAt, c.CreatedAt = timePtr(last), c.CreatedAt.UTC()
	return c, nil
}

func (s *Store) collectionsWhere(ctx context.Context, where string, args ...any) ([]Collection, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+collectionCols+` FROM evidence_collections c WHERE `+where+
		` ORDER BY c.position, c.created_at, c.id`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_collections")
	}
	defer rows.Close()
	out := []Collection{}
	for rows.Next() {
		c, scanErr := scanCollection(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_collections")
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// collectionRow is the stored row only, scoped to the workspace.
func (s *Store) collectionRow(ctx context.Context, ws, id string) (*Collection, error) {
	c, err := scanCollection(s.db.QueryRowContext(ctx, s.rb(`SELECT `+collectionCols+` FROM evidence_collections c
		WHERE c.workspace_id = ? AND c.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.collection_not_found", "id", id)
	}
	return &c, nil
}

func (s *Store) ListCollections(ctx context.Context, ws, projectID string) ([]Collection, error) {
	pid := projectID
	if pid == ProjectNone {
		pid = ""
	}
	out, err := s.collectionsWhere(ctx, `c.workspace_id = ? AND c.project_id = ?`, ws, pid)
	if err != nil {
		return nil, err
	}
	return out, s.fillCollections(ctx, ws, out)
}

func (s *Store) GetCollection(ctx context.Context, ws, id string) (*Collection, error) {
	c, err := s.collectionRow(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	one := []Collection{*c}
	if err := s.fillCollections(ctx, ws, one); err != nil {
		return nil, err
	}
	return &one[0], nil
}

func (s *Store) CollectionCaseIDs(ctx context.Context, collectionID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT m.case_id FROM evidence_collection_cases m
		JOIN evidence_cases k ON k.id = m.case_id WHERE m.collection_id = ?
		ORDER BY CAST(SUBSTRING(k.key FROM '[0-9]+$') AS INTEGER) NULLS LAST, k.created_at`), collectionID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_collections")
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_collections")
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// EnvRefs of every environment of the workspace, by id.
func (s *Store) envRefs(ctx context.Context, ws string) (map[string]Environment, map[string]EnvRef, error) {
	envs, err := s.envsWhere(ctx, `e.workspace_id = ?`, ws)
	if err != nil {
		return nil, nil, err
	}
	byID := make(map[string]Environment, len(envs))
	refs := make(map[string]EnvRef, len(envs))
	for i := range envs {
		byID[envs[i].ID] = envs[i]
		refs[envs[i].ID] = s.envRef(ctx, &envs[i])
	}
	return byID, refs, nil
}

func (s *Store) envRef(ctx context.Context, e *Environment) EnvRef {
	return EnvRef{ID: e.ID, Label: e.Label(), Kind: e.Kind, IsProduction: s.isProduction(ctx, e)}
}

func (s *Store) fillCollections(ctx context.Context, ws string, cols []Collection) error {
	if len(cols) == 0 {
		return nil
	}
	envs, refs, err := s.envRefs(ctx, ws)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	refsCache := s.newTaskRefs()
	for i := range cols {
		c := &cols[i]
		c.SchedulePreset = nil
		if c.Trigger == CollectionOnSchedule {
			c.SchedulePreset = PresetFromCron(c.Schedule)
		}
		hasProd := fillCollectionEnvs(c, envs, refs)
		if c.Trigger == CollectionOnSchedule && len(c.Environments) > 0 {
			c.NextRunAt = NextRun(c.Schedule, c.ScheduleTZ, now)
		}
		if err := s.fillMembers(ctx, c, hasProd); err != nil {
			return err
		}
		if err := s.fillCollectionSquares(ctx, ws, c, refsCache); err != nil {
			return err
		}
	}
	return nil
}

// fillCollectionEnvs sets the collection's environments and the repos its deploys come from; it says
// whether any of the environments is production.
func fillCollectionEnvs(c *Collection, envs map[string]Environment, refs map[string]EnvRef) bool {
	c.Environments, c.DeployRepos, c.Last = []EnvRef{}, []string{}, []EnvLast{}
	hasProd := false
	for _, id := range c.EnvironmentIDs {
		ref, ok := refs[id]
		if !ok {
			continue
		}
		c.Environments = append(c.Environments, ref)
		hasProd = hasProd || ref.IsProduction
		e := envs[id]
		if repo, ok := GitHubRepo(e.RepoURL); ok && e.Kind == KindProject {
			if short := repoShortName(repo); !containsStr(c.DeployRepos, short) {
				c.DeployRepos = append(c.DeployRepos, short)
			}
		}
	}
	return hasProd
}

// fillCollectionSquares sets the squares of the collection's last ten batches and its last batch on
// each environment.
func (s *Store) fillCollectionSquares(ctx context.Context, ws string, c *Collection, refsCache *taskRefs) error {
	batches, err := s.collectionBatches(ctx, ws, c.ID, 10)
	if err != nil {
		return err
	}
	sq, err := s.squaresOf(ctx, batches, refsCache)
	if err != nil {
		return err
	}
	c.Squares = reverseSquares(sq)
	for _, ref := range c.Environments {
		last := EnvLast{Environment: ref}
		bs, err := s.findCollectionBatches(ctx, ws, c.ID, ref.ID, 1)
		if err != nil {
			return err
		}
		if len(bs) > 0 {
			one, err := s.squaresOf(ctx, bs, refsCache)
			if err != nil {
				return err
			}
			last.Square = &one[0]
		}
		c.Last = append(c.Last, last)
	}
	return nil
}

func (s *Store) fillMembers(ctx context.Context, c *Collection, hasProd bool) error {
	c.CaseIDs = []string{}
	var err error
	if c.Mode == ModePick {
		if c.CaseIDs, err = s.CollectionCaseIDs(ctx, c.ID); err != nil {
			return err
		}
		err = s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*), COUNT(*) FILTER (WHERE k.safe_for_prod)
			FROM evidence_collection_cases m JOIN evidence_cases k ON k.id = m.case_id
			WHERE m.collection_id = ? AND k.state = 'library'`), c.ID).Scan(&c.CaseCount, &c.SafeCount)
	} else {
		err = s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*), COUNT(*) FILTER (WHERE k.safe_for_prod)
			FROM evidence_cases k WHERE k.workspace_id = ? AND k.project_id = ? AND k.state = 'library'`),
			c.WorkspaceID, c.ProjectID).Scan(&c.CaseCount, &c.SafeCount)
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.list_collections")
	}
	if !hasProd {
		c.SafeCount = 0
	}
	return nil
}

func (s *Store) collectionBatches(ctx context.Context, ws, collectionID string, n int) ([]Batch, error) {
	return s.findCollectionBatches(ctx, ws, collectionID, "", n)
}

func (s *Store) findCollectionBatches(ctx context.Context, ws, collectionID, envID string, n int) ([]Batch, error) {
	where, args := s.batchWhere(ws, BatchFilter{CollectionID: collectionID, EnvironmentID: envID})
	return s.queryBatches(ctx, ws, where, args, n)
}

func reverseSquares(in []Square) []Square {
	out := make([]Square, len(in))
	for i := range in {
		out[len(in)-1-i] = in[i]
	}
	return out
}

func normalizeInput(in CollectionInput) (Collection, error) {
	c := Collection{Name: in.Name, Mode: in.Mode, Trigger: in.Trigger, Schedule: in.Schedule, ScheduleTZ: in.ScheduleTZ,
		EnvironmentIDs: in.EnvironmentIDs, OnFail: in.OnFail}
	if c.Mode == "" {
		c.Mode = ModePick
	}
	if c.Trigger == "" {
		c.Trigger = CollectionManual
	}
	if c.OnFail == "" {
		c.OnFail = OnFailWarn
	}
	if in.SchedulePreset != nil && strings.TrimSpace(in.Schedule) == "" {
		cron, err := CronFromPreset(*in.SchedulePreset)
		if err != nil {
			return c, err
		}
		c.Schedule = cron
	}
	if c.EnvironmentIDs == nil {
		c.EnvironmentIDs = []string{}
	}
	if err := validateCollection(&c); err != nil {
		return c, err
	}
	return c, nil
}

// checkTargets: non-sandbox environments of the collection's project, or standalone ones of the
// workspace.
func (s *Store) checkTargets(ctx context.Context, ws, projectID string, ids []string) ([]string, error) {
	out := []string{}
	for _, id := range ids {
		if containsStr(out, id) {
			continue
		}
		e, err := s.GetEnvironment(ctx, ws, id)
		if err != nil || e.Kind == KindSandbox || (e.Kind == KindProject && e.ProjectID != projectID) {
			return nil, apperr.Invalid("evidence.errors.collection_env_invalid", "id", id)
		}
		out = append(out, id)
	}
	return out, nil
}

// resolveMembers turns case ids or keys into library (or archived) case ids of the project.
func (s *Store) resolveMembers(ctx context.Context, ws, projectID string, refs []string) ([]Case, error) {
	if len(refs) == 0 {
		return []Case{}, nil
	}
	cond, args := caseRefs(refs)
	//i18n:ignore SQL fragment
	cond = strings.ReplaceAll(strings.ReplaceAll(cond, "(id IN", "(c.id IN"), "OR key IN", "OR c.key IN")
	cases, err := s.queryCases(ctx, "c.workspace_id = ? AND "+cond, caseOrderByKey, append([]any{ws}, args...))
	if err != nil {
		return nil, err
	}
	found := map[string]bool{}
	for i := range cases {
		c := &cases[i]
		found[c.ID], found[c.Key] = true, true
		if c.State != StateLibrary && c.State != StateArchived {
			return nil, apperr.Conflict("evidence.errors.case_not_library", "key", c.Key)
		}
		// Cases with no project run anywhere, as in migration 7.
		if projectID != "" && c.ProjectID != "" && c.ProjectID != projectID {
			return nil, apperr.Invalid("evidence.errors.collection_other_project", "key", c.Key)
		}
	}
	for _, r := range refs {
		if !found[r] {
			return nil, apperr.NotFound("evidence.errors.case_not_found", "ref", r)
		}
	}
	return cases, nil
}

func (s *Store) CreateCollection(ctx context.Context, ws, author, projectID string, in CollectionInput) (*Collection, error) {
	c, err := normalizeInput(in)
	if err != nil {
		return nil, err
	}
	if projectID == ProjectNone {
		projectID = ""
	}
	if c.EnvironmentIDs, err = s.checkTargets(ctx, ws, projectID, c.EnvironmentIDs); err != nil {
		return nil, err
	}
	members, err := s.resolveMembers(ctx, ws, projectID, in.CaseIDs)
	if err != nil {
		return nil, err
	}
	if c.Mode == ModeAll && len(members) > 0 {
		return nil, apperr.Invalid("evidence.errors.collection_all_mode")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	if nameErr := s.claimCollectionName(ctx, tx, ws, projectID, "", "", c.Name); nameErr != nil {
		return nil, nameErr
	}
	id, err := s.insertCollection(ctx, tx, ws, projectID, author, c, true)
	if err != nil {
		return nil, err
	}
	if err := s.setMembers(ctx, tx, id, author, members); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetCollection(ctx, ws, id)
}

// claimCollectionName refuses a name another collection of the project already has, ignoring case:
// Corridas, the Colecciones menus and the Resumen tell collections apart only by name. A save that
// keeps the collection's own name (prev, or only its case changed) passes, so two collections that
// shared a name before this check can still be edited. The lock serializes two saves of the same
// project until tx ends. The seeded defaults do not go through it.
func (s *Store) claimCollectionName(ctx context.Context, tx *sql.Tx, ws, projectID, exceptID, prev, name string) error {
	if prev != "" && strings.EqualFold(prev, name) {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`,
		"evidence-collection-name:"+ws+":"+projectID); err != nil {
		return apperr.Wrap(err, "evidence.errors.lock")
	}
	var taken string
	err := tx.QueryRowContext(ctx, s.rb(`SELECT name FROM evidence_collections WHERE workspace_id = ? AND project_id = ?
		AND LOWER(name) = LOWER(?) AND id <> ? LIMIT 1`), ws, projectID, name, exceptID).Scan(&taken)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.insert_collection")
	}
	return apperr.Conflict("evidence.errors.collection_name_taken", "name", taken)
}

// insertCollection puts a collection a person creates first (first), where Colecciones shows the
// draft and the copy Duplicar makes, so it does not move to the bottom on the next load; the seeded
// defaults go after the others.
func (s *Store) insertCollection(ctx context.Context, tx *sql.Tx, ws, projectID, author string, c Collection, first bool) (string, error) {
	q := `SELECT MAX(position) + 1 FROM evidence_collections WHERE workspace_id = ? AND project_id = ?`
	if first {
		q = `SELECT MIN(position) - 1 FROM evidence_collections WHERE workspace_id = ? AND project_id = ?`
	}
	var pos sql.NullInt64
	if err := tx.QueryRowContext(ctx, s.rb(q), ws, projectID).Scan(&pos); err != nil {
		return "", apperr.Wrap(err, "evidence.errors.insert_collection")
	}
	position := int(pos.Int64) // 0 for the project's first collection (NULL)
	id, now := newID(), time.Now().UTC()
	_, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_collections (id, workspace_id, project_id, name, mode, trigger,
		schedule, schedule_tz, environment_ids, on_fail, position, version, last_scheduled_at, created_by, updated_by,
		created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,CAST(? AS jsonb),?,?,1,?,?,?,?,?)`), id, ws, projectID, c.Name,
		c.Mode, c.Trigger, c.Schedule, c.ScheduleTZ, jsonText(c.EnvironmentIDs), c.OnFail, position, now, author, author, now, now)
	if err != nil {
		return "", apperr.Wrap(err, "evidence.errors.insert_collection")
	}
	return id, nil
}

func (s *Store) setMembers(ctx context.Context, tx *sql.Tx, collectionID, author string, members []Case) error {
	if _, err := tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_collection_cases WHERE collection_id = ?`), collectionID); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_collection")
	}
	now := time.Now().UTC()
	for i := range members {
		if _, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_collection_cases (collection_id, case_id, added_by, added_at)
			VALUES (?,?,?,?) ON CONFLICT DO NOTHING`), collectionID, members[i].ID, author, now); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_collection")
		}
	}
	return nil
}

// UpdateCollection saves a draft over the version it was read at: a stale one is a conflict, and the
// UI reloads keeping the draft.
func (s *Store) UpdateCollection(ctx context.Context, ws, id, author string, version int, p CollectionPatch) (*Collection, error) {
	cur, err := s.collectionRow(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	if cur.Version != version {
		return nil, apperr.Conflict("evidence.errors.collection_changed")
	}
	c, err := normalizeInput(patchedInput(cur, &p))
	if err != nil {
		return nil, err
	}
	if c.EnvironmentIDs, err = s.checkTargets(ctx, ws, cur.ProjectID, c.EnvironmentIDs); err != nil {
		return nil, err
	}
	var members []Case
	if p.CaseIDs != nil {
		if c.Mode == ModeAll && len(*p.CaseIDs) > 0 {
			return nil, apperr.Invalid("evidence.errors.collection_all_mode")
		}
		if members, err = s.resolveMembers(ctx, ws, cur.ProjectID, *p.CaseIDs); err != nil {
			return nil, err
		}
	}
	now := time.Now().UTC()
	last := cur.LastScheduledAt
	if c.Schedule != cur.Schedule || c.ScheduleTZ != cur.ScheduleTZ || c.Trigger != cur.Trigger {
		// A new schedule counts from now, not from the last tick of the old one.
		last = &now
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	if nameErr := s.claimCollectionName(ctx, tx, ws, cur.ProjectID, id, cur.Name, c.Name); nameErr != nil {
		return nil, nameErr
	}
	res, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_collections SET name = ?, mode = ?, trigger = ?, schedule = ?,
		schedule_tz = ?, environment_ids = CAST(? AS jsonb), on_fail = ?, last_scheduled_at = ?, version = version + 1,
		updated_by = ?, updated_at = ? WHERE id = ? AND version = ?`), c.Name, c.Mode, c.Trigger, c.Schedule, c.ScheduleTZ,
		jsonText(c.EnvironmentIDs), c.OnFail, last, author, now, id, version)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_collection")
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, apperr.Conflict("evidence.errors.collection_changed")
	}
	if p.CaseIDs != nil {
		if err := s.setMembers(ctx, tx, id, author, members); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetCollection(ctx, ws, id)
}

// patchedInput is the stored collection with the patch's fields over it.
func patchedInput(cur *Collection, p *CollectionPatch) CollectionInput {
	in := CollectionInput{Name: cur.Name, Mode: cur.Mode, Trigger: cur.Trigger, Schedule: cur.Schedule,
		ScheduleTZ: cur.ScheduleTZ, EnvironmentIDs: cur.EnvironmentIDs, OnFail: cur.OnFail}
	setStr := func(dst *string, v *string) {
		if v != nil {
			*dst = *v
		}
	}
	setStr(&in.Name, p.Name)
	setStr(&in.Mode, p.Mode)
	setStr(&in.Trigger, p.Trigger)
	setStr(&in.Schedule, p.Schedule)
	setStr(&in.ScheduleTZ, p.ScheduleTZ)
	setStr(&in.OnFail, p.OnFail)
	if p.SchedulePreset != nil && p.Schedule == nil {
		in.Schedule, in.SchedulePreset = "", p.SchedulePreset
	}
	if p.EnvironmentIDs != nil {
		in.EnvironmentIDs = *p.EnvironmentIDs
	}
	return in
}

// Batches keep collection_id; their collection_name then reads empty.
func (s *Store) DeleteCollection(ctx context.Context, ws, id string) error {
	c, err := s.collectionRow(ctx, ws, id)
	if err != nil {
		return err
	}
	if _, err = s.db.ExecContext(ctx, s.rb(`DELETE FROM evidence_collections WHERE id = ?`), c.ID); err != nil {
		return apperr.Wrap(err, "evidence.errors.delete_collection")
	}
	return nil
}

// SetMembership applies the Colecciones menu at once and returns the body that undoes it.
func (s *Store) SetMembership(ctx context.Context, ws, author string, caseRefs, add, remove []string) (*MembershipResult, error) {
	if len(caseRefs) == 0 {
		return nil, apperr.Invalid("evidence.errors.membership_no_cases")
	}
	cols, order, err := s.membershipCollections(ctx, ws, append(append([]string{}, add...), remove...))
	if err != nil {
		return nil, err
	}
	cases, err := s.resolveMembers(ctx, ws, "", caseRefs)
	if err != nil {
		return nil, err
	}
	for _, id := range order {
		if perr := checkCasesProject(cols[id], cases); perr != nil {
			return nil, perr
		}
	}
	_, refs, err := s.envRefs(ctx, ws)
	if err != nil {
		return nil, err
	}
	m := membershipChange{res: &MembershipResult{Added: map[string][]string{}, Removed: map[string][]string{},
		ProdStagingOnly: map[string][]string{}, Collections: []Collection{}}, changed: map[string]bool{},
		author: author, now: time.Now().UTC()}
	prod := map[string]bool{}
	for _, id := range add {
		for _, eid := range cols[id].EnvironmentIDs {
			prod[id] = prod[id] || refs[eid].IsProduction
		}
	}
	if err := s.applyMembership(ctx, &m, cases, add, remove, order, prod); err != nil {
		return nil, err
	}
	res := m.res
	res.Undo = membershipUndo(res, cases, m.changed, order)
	for _, id := range order {
		c, err := s.GetCollection(ctx, ws, id)
		if err != nil {
			return nil, err
		}
		res.Collections = append(res.Collections, *c)
	}
	return res, nil
}

// checkCasesProject refuses a case of another project than the collection's; a collection or case with
// no project fits anywhere.
func checkCasesProject(col *Collection, cases []Case) error {
	for i := range cases {
		if col.ProjectID != "" && cases[i].ProjectID != "" && cases[i].ProjectID != col.ProjectID {
			return apperr.Invalid("evidence.errors.collection_other_project", "key", cases[i].Key)
		}
	}
	return nil
}

// applyMembership adds and removes the cases in one transaction; prod says which added-to collections
// reach production.
func (s *Store) applyMembership(ctx context.Context, m *membershipChange, cases []Case, add, remove, order []string,
	prod map[string]bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range add {
		if err := s.addMembers(ctx, tx, m, id, cases, prod[id]); err != nil {
			return err
		}
	}
	for _, id := range remove {
		if err := s.removeMembers(ctx, tx, m, id, cases); err != nil {
			return err
		}
	}
	if err := s.bumpChangedCollections(ctx, tx, m, order); err != nil {
		return err
	}
	return wrapCommit(tx.Commit())
}

// membershipCollections reads each named collection once, in order; a collection in mode all has no
// members to change.
func (s *Store) membershipCollections(ctx context.Context, ws string, ids []string) (map[string]*Collection, []string, error) {
	cols := map[string]*Collection{}
	order := []string{}
	for _, id := range ids {
		if _, ok := cols[id]; ok {
			continue
		}
		c, err := s.collectionRow(ctx, ws, id)
		if err != nil {
			return nil, nil, err
		}
		if c.Mode == ModeAll {
			return nil, nil, apperr.Invalid("evidence.errors.collection_all_mode")
		}
		cols[id] = c
		order = append(order, id)
	}
	return cols, order, nil
}

// membershipChange collects what SetMembership did: the result and the keys of the cases it moved.
type membershipChange struct {
	res     *MembershipResult
	changed map[string]bool
	author  string
	now     time.Time
}

// addMembers adds the cases to a collection; on one that reaches production, a case not safe for it
// is listed as staging only.
func (s *Store) addMembers(ctx context.Context, tx *sql.Tx, m *membershipChange, id string, cases []Case, prod bool) error {
	for i := range cases {
		r, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_collection_cases (collection_id, case_id, added_by, added_at)
			VALUES (?,?,?,?) ON CONFLICT DO NOTHING`), id, cases[i].ID, m.author, m.now)
		if err != nil {
			return apperr.Wrap(err, "evidence.errors.update_collection")
		}
		if n, _ := r.RowsAffected(); n == 0 {
			continue
		}
		m.res.Added[id] = append(m.res.Added[id], cases[i].Key)
		m.changed[cases[i].Key] = true
		if prod && !cases[i].SafeForProd {
			m.res.ProdStagingOnly[id] = append(m.res.ProdStagingOnly[id], cases[i].Key)
		}
	}
	return nil
}

func (s *Store) removeMembers(ctx context.Context, tx *sql.Tx, m *membershipChange, id string, cases []Case) error {
	for i := range cases {
		r, err := tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_collection_cases WHERE collection_id = ? AND case_id = ?`),
			id, cases[i].ID)
		if err != nil {
			return apperr.Wrap(err, "evidence.errors.update_collection")
		}
		if n, _ := r.RowsAffected(); n > 0 {
			m.res.Removed[id] = append(m.res.Removed[id], cases[i].Key)
			m.changed[cases[i].Key] = true
		}
	}
	return nil
}

// bumpChangedCollections moves the version of each collection whose members changed.
func (s *Store) bumpChangedCollections(ctx context.Context, tx *sql.Tx, m *membershipChange, order []string) error {
	for _, id := range order {
		if len(m.res.Added[id]) == 0 && len(m.res.Removed[id]) == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, s.rb(`UPDATE evidence_collections SET version = version + 1, updated_by = ?,
			updated_at = ? WHERE id = ?`), m.author, m.now, id); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_collection")
		}
	}
	return nil
}

// membershipUndo is the request that reverts the change: the moved cases, removed from where they
// were added and added back where they were removed.
func membershipUndo(res *MembershipResult, cases []Case, changed map[string]bool, order []string) MembershipRequest {
	undo := MembershipRequest{CaseIDs: []string{}, Add: []string{}, Remove: []string{}}
	for i := range cases {
		if changed[cases[i].Key] {
			undo.CaseIDs = append(undo.CaseIDs, cases[i].Key)
		}
	}
	sort.Strings(undo.CaseIDs)
	for _, id := range order {
		if len(res.Added[id]) > 0 {
			undo.Remove = append(undo.Remove, id)
		}
		if len(res.Removed[id]) > 0 {
			undo.Add = append(undo.Add, id)
		}
	}
	return undo
}

// EnsureDefaultCollections seeds "Smoke" and "Completa de noche" once per project. Completa de noche
// starts with no environment: nothing runs against a real one until a person picks where.
func (s *Store) EnsureDefaultCollections(ctx context.Context, ws, projectID, tz, locale string) error {
	if projectID == "" || projectID == ProjectNone {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "evidence-seed:"+projectID); err != nil {
		return apperr.Wrap(err, "evidence.errors.lock")
	}
	var seeded sql.NullTime
	err = tx.QueryRowContext(ctx, s.rb(`SELECT collections_seeded_at FROM evidence_projects WHERE project_id = ?`),
		projectID).Scan(&seeded)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return apperr.Wrap(err, "evidence.errors.seed_collections")
	}
	if seeded.Valid {
		return nil
	}
	envIDs, err := s.queryIDs(ctx, tx, `SELECT e.id FROM evidence_environments e
		LEFT JOIN project_environments pe ON pe.id = e.project_environment_id
		WHERE e.workspace_id = ? AND e.kind = 'project' AND e.project_id = ? ORDER BY LOWER(COALESCE(pe.name, e.name))`,
		ws, projectID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.seed_collections")
	}
	smoke := Collection{Name: i18n.T(locale, "evidence.collections.default_smoke"), Mode: ModePick,
		Trigger: CollectionOnDeploy, ScheduleTZ: "UTC", EnvironmentIDs: envIDs, OnFail: OnFailTask}
	nightly := Collection{Name: i18n.T(locale, "evidence.collections.default_nightly"), Mode: ModeAll,
		Trigger: CollectionOnSchedule, Schedule: "0 3 * * *", ScheduleTZ: validTZ(tz), EnvironmentIDs: []string{},
		OnFail: OnFailTask}
	for _, c := range []*Collection{&smoke, &nightly} {
		if _, err = s.insertCollection(ctx, tx, ws, projectID, "system", *c, false); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_projects (project_id, workspace_id, collections_seeded_at)
		VALUES (?,?,?) ON CONFLICT (project_id) DO UPDATE SET collections_seeded_at = EXCLUDED.collections_seeded_at`),
		projectID, ws, time.Now().UTC()); err != nil {
		return apperr.Wrap(err, "evidence.errors.seed_collections")
	}
	if err = tx.Commit(); err != nil {
		return apperr.Wrap(err, "evidence.errors.commit")
	}
	return nil
}

// ScheduledCollections: every schedule collection with somewhere to run.
func (s *Store) ScheduledCollections(ctx context.Context) ([]Collection, error) {
	//i18n:ignore SQL fragment
	return s.collectionsWhere(ctx, `c.trigger = 'schedule' AND c.schedule <> '' AND jsonb_array_length(c.environment_ids) > 0`)
}

// DeployCollections: the deploy collections of these workspaces.
func (s *Store) DeployCollections(ctx context.Context, workspaces []string) ([]Collection, error) {
	if len(workspaces) == 0 {
		return nil, nil
	}
	args := make([]any, 0, len(workspaces))
	for _, ws := range workspaces {
		args = append(args, ws)
	}
	//i18n:ignore SQL fragment
	return s.collectionsWhere(ctx, `c.trigger = 'deploy' AND c.workspace_id IN (`+placeholders(len(workspaces))+`)`, args...)
}

func (s *Store) MarkCollectionScheduled(ctx context.Context, id string, t time.Time) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_collections SET last_scheduled_at = ? WHERE id = ?`), t.UTC(), id)
	return err
}

// AttachCollections lists, on each environment, the collections that target it, and derives the old
// schedule fields from them for the project page cards.
func (s *Store) AttachCollections(ctx context.Context, ws string, envs []Environment) error {
	cols, err := s.collectionsWhere(ctx, `c.workspace_id = ?`, ws)
	if err != nil {
		return err
	}
	for i := range envs {
		e := &envs[i]
		e.Collections = []EnvCollection{}
		e.Schedule, e.ScheduleTZ, e.OnDeploy, e.ScheduleProjectID, e.ScheduleTag, e.LastScheduledAt = "", "UTC", false, "", "", nil
		for j := range cols {
			c := &cols[j]
			if !containsStr(c.EnvironmentIDs, e.ID) {
				continue
			}
			e.Collections = append(e.Collections, EnvCollection{ID: c.ID, Name: c.Name, Trigger: c.Trigger})
			switch {
			case c.Trigger == CollectionOnSchedule && e.Schedule == "":
				e.Schedule, e.ScheduleTZ, e.LastScheduledAt = c.Schedule, c.ScheduleTZ, c.LastScheduledAt
			case c.Trigger == CollectionOnDeploy:
				e.OnDeploy = true
			}
		}
	}
	return nil
}

// CollectionCases lists a collection's cases for its detail: members in pick mode, every library case
// of the project in mode all; by feature, then key.
func (s *Store) CollectionCases(ctx context.Context, ws string, c *Collection) ([]CollectionCase, error) {
	var where string
	args := []any{ws}
	if c.Mode == ModePick {
		where = `k.id IN (SELECT case_id FROM evidence_collection_cases WHERE collection_id = ?)`
		args = append(args, c.ID)
	} else {
		where = `k.project_id = ? AND k.state = 'library'`
		args = append(args, c.ProjectID)
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT k.id, k.key, k.title, k.feature_id, COALESCE(f.name, ''), k.status,
			k.safe_for_prod, k.state, EXISTS (SELECT 1 FROM evidence_case_results cr WHERE cr.case_id = k.id)
		FROM evidence_cases k LEFT JOIN evidence_features f ON f.id = k.feature_id
		WHERE k.workspace_id = ? AND `+where+`
		ORDER BY COALESCE(f.position, 1000000), LOWER(COALESCE(f.name, '')),
			CAST(SUBSTRING(k.key FROM '[0-9]+$') AS INTEGER) NULLS LAST`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_collections")
	}
	defer rows.Close()
	out := []CollectionCase{}
	for rows.Next() {
		var cc CollectionCase
		var status string
		var ran bool
		if err = rows.Scan(&cc.ID, &cc.Key, &cc.Title, &cc.FeatureID, &cc.FeatureName, &status, &cc.SafeForProd,
			&cc.State, &ran); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_collections")
		}
		cc.Outcome = caseOutcome(status, ran)
		out = append(out, cc)
	}
	return out, rows.Err()
}

// caseOutcome reads Case.Status as an outcome; nil without a result.
func caseOutcome(status string, ran bool) *string {
	if !ran {
		return nil
	}
	switch status {
	case OutcomePass, OutcomeFail, OutcomeBlocked, OutcomeFlaky:
		return &status
	}
	nr := OutcomeNotRun
	return &nr
}

// TargetEnvironments: where a collection of the project may run, by label.
func (s *Store) TargetEnvironments(ctx context.Context, ws, projectID string) ([]EnvRef, error) {
	envs, err := s.envsWhere(ctx, `e.workspace_id = ? AND ((e.kind = 'project' AND e.project_id = ?) OR e.kind = 'standalone')`,
		ws, projectID)
	if err != nil {
		return nil, err
	}
	out := make([]EnvRef, 0, len(envs))
	for i := range envs {
		out = append(out, s.envRef(ctx, &envs[i]))
	}
	sort.SliceStable(out, func(a, b int) bool { return strings.ToLower(out[a].Label) < strings.ToLower(out[b].Label) })
	return out, nil
}

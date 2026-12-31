package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	FlowActive    = "active"
	FlowProposed  = "proposed"
	FlowDiscarded = "discarded"

	FlowByPerson = "person"
	FlowInduced  = "induced"
)

const migration16 = `
	CREATE TABLE IF NOT EXISTS evidence_flows (
		id           TEXT PRIMARY KEY,
		workspace_id TEXT NOT NULL,
		project_id   TEXT NOT NULL,
		name         TEXT NOT NULL,
		description  TEXT NOT NULL DEFAULT '',
		params       JSONB NOT NULL DEFAULT '[]'::jsonb,
		start_path   TEXT NOT NULL DEFAULT '',
		steps        JSONB NOT NULL,
		version      INTEGER NOT NULL DEFAULT 1,
		state        TEXT NOT NULL,
		source       TEXT NOT NULL,
		seen_in      INTEGER NOT NULL DEFAULT 0,
		created_by   TEXT NOT NULL DEFAULT '',
		updated_by   TEXT NOT NULL DEFAULT '',
		created_at   TIMESTAMPTZ NOT NULL,
		updated_at   TIMESTAMPTZ NOT NULL
	);
	CREATE UNIQUE INDEX IF NOT EXISTS evidence_flows_name ON evidence_flows (workspace_id, project_id, name)
		WHERE state <> 'discarded';
	CREATE TABLE IF NOT EXISTS evidence_flow_versions (
		flow_id     TEXT NOT NULL REFERENCES evidence_flows(id) ON DELETE CASCADE,
		version     INTEGER NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		params      JSONB NOT NULL DEFAULT '[]'::jsonb,
		start_path  TEXT NOT NULL DEFAULT '',
		steps       JSONB NOT NULL,
		created_by  TEXT NOT NULL DEFAULT '',
		created_at  TIMESTAMPTZ NOT NULL,
		PRIMARY KEY (flow_id, version)
	);`

const (
	maxFlowSteps  = 200
	maxFlowParams = 20
)

var (
	flowNameRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,59}$`)
	flowParamRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,39}$`)
)

type Flow struct {
	ID          string          `json:"id"`
	ProjectID   string          `json:"project_id"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Params      []string        `json:"params"`
	StartPath   string          `json:"start_path"`
	Steps       json.RawMessage `json:"steps"`
	Version     int             `json:"version"`
	State       string          `json:"state"`
	Source      string          `json:"source"`
	SeenIn      int             `json:"seen_in"`
	UsedBy      []KeyRef        `json:"used_by"`
	CreatedBy   string          `json:"created_by"`
	UpdatedBy   string          `json:"updated_by"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
}

type FlowVersion struct {
	Version     int             `json:"version"`
	Description string          `json:"description"`
	Params      []string        `json:"params"`
	StartPath   string          `json:"start_path"`
	Steps       json.RawMessage `json:"steps"`
	CreatedBy   string          `json:"created_by"`
	CreatedAt   time.Time       `json:"created_at"`
}

type FlowInput struct {
	Name        string          `json:"name"`
	Description *string         `json:"description,omitempty"`
	Params      *[]string       `json:"params,omitempty"`
	StartPath   *string         `json:"start_path,omitempty"`
	Steps       json.RawMessage `json:"steps,omitempty"`
}

//i18n:ignore SQL column list
const flowCols = `f.id, f.project_id, f.name, f.description, f.params::text, f.start_path, f.steps::text, f.version,
	f.state, f.source, f.seen_in, f.created_by, f.updated_by, f.created_at, f.updated_at`

func scanFlow(r rowScanner) (Flow, error) {
	var f Flow
	var params, steps string
	if err := r.Scan(&f.ID, &f.ProjectID, &f.Name, &f.Description, &params, &f.StartPath, &steps, &f.Version,
		&f.State, &f.Source, &f.SeenIn, &f.CreatedBy, &f.UpdatedBy, &f.CreatedAt, &f.UpdatedAt); err != nil {
		return f, err
	}
	f.Steps = json.RawMessage(steps)
	f.CreatedAt, f.UpdatedAt = f.CreatedAt.UTC(), f.UpdatedAt.UTC()
	f.UsedBy = []KeyRef{}
	return f, json.Unmarshal([]byte(params), &f.Params)
}

func validateFlow(f *Flow) error {
	f.Name = strings.TrimSpace(f.Name)
	if !flowNameRe.MatchString(f.Name) {
		return apperr.Invalid("evidence.errors.flow_name", "name", f.Name)
	}
	if len(f.Params) > maxFlowParams {
		return apperr.Invalid("evidence.errors.flow_too_many_params", "max", maxFlowParams)
	}
	for _, p := range f.Params {
		if !flowParamRe.MatchString(p) {
			return apperr.Invalid("evidence.errors.flow_param", "param", p)
		}
	}
	var steps []json.RawMessage
	if err := json.Unmarshal(f.Steps, &steps); err != nil || len(steps) == 0 || len(steps) > maxFlowSteps {
		return apperr.Invalid("evidence.errors.flow_steps", "max", maxFlowSteps)
	}
	for _, raw := range steps {
		if st := parseStep(raw); st.Kind == "" || (st.Kind == "use" && st.Flow == f.Name) {
			return apperr.Invalid("evidence.errors.flow_steps", "max", maxFlowSteps)
		}
	}
	f.StartPath = strings.TrimSpace(f.StartPath)
	return nil
}

func (s *Store) ListFlows(ctx context.Context, ws, projectID string) ([]Flow, error) {
	all, err := s.flowsWhere(ctx, ws, projectID, "")
	if err != nil {
		return nil, err
	}
	out := []Flow{}
	for _, state := range []string{FlowActive, FlowProposed} {
		for i := range all {
			if all[i].State == state {
				out = append(out, all[i])
			}
		}
	}
	return out, s.attachFlowUsers(ctx, ws, projectID, out)
}

func (s *Store) attachFlowUsers(ctx context.Context, ws, projectID string, flows []Flow) error {
	if len(flows) == 0 {
		return nil
	}
	entries, err := s.libraryEntries(ctx, ws, []string{projectID}, true, "")
	if err != nil {
		return err
	}
	byName := make(map[string]*Flow, len(flows))
	for i := range flows {
		byName[flows[i].Name] = &flows[i]
	}
	for i := range entries {
		for name := range flowsCalled(entries[i].take) {
			if f := byName[name]; f != nil {
				f.UsedBy = append(f.UsedBy, KeyRef{ID: entries[i].c.ID, Key: entries[i].c.Key})
			}
		}
	}
	return nil
}

func flowsCalled(take json.RawMessage) map[string]bool {
	out := map[string]bool{}
	steps := parseRawSteps(take)
	for i := range steps {
		if steps[i].Kind == "use" && steps[i].Flow != "" {
			out[steps[i].Flow] = true
		}
	}
	return out
}

func (s *Store) GetFlow(ctx context.Context, ws, id string) (*Flow, error) {
	f, err := scanFlow(s.db.QueryRowContext(ctx, s.rb(`SELECT `+flowCols+` FROM evidence_flows f
		WHERE f.workspace_id = ? AND f.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.flow_not_found", "id", id)
	}
	flows := []Flow{f}
	if err := s.attachFlowUsers(ctx, ws, f.ProjectID, flows); err != nil {
		return nil, err
	}
	return &flows[0], nil
}

func (s *Store) CreateFlow(ctx context.Context, ws, projectID, author string, in FlowInput) (*Flow, error) {
	f := Flow{ID: newID(), ProjectID: projectID, Name: in.Name, Steps: in.Steps, Params: []string{}, State: FlowActive,
		Source: FlowByPerson, Version: 1, CreatedBy: author, UpdatedBy: author}
	applyFlowInput(&f, in)
	return s.insertFlow(ctx, ws, &f)
}

func applyFlowInput(f *Flow, in FlowInput) {
	if in.Description != nil {
		f.Description = strings.TrimSpace(*in.Description)
	}
	if in.Params != nil {
		f.Params = append([]string{}, *in.Params...)
	}
	if in.StartPath != nil {
		f.StartPath = *in.StartPath
	}
	if len(in.Steps) > 0 {
		f.Steps = in.Steps
	}
}

func (s *Store) insertFlow(ctx context.Context, ws string, f *Flow) (*Flow, error) {
	if err := validateFlow(f); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	f.CreatedAt, f.UpdatedAt = now, now
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_flows (id, workspace_id, project_id, name, description,
		params, start_path, steps, version, state, source, seen_in, created_by, updated_by, created_at, updated_at)
		VALUES (?,?,?,?,?,CAST(? AS jsonb),?,CAST(? AS jsonb),?,?,?,?,?,?,?,?)`), f.ID, ws, f.ProjectID, f.Name,
		f.Description, jsonText(f.Params), f.StartPath, string(f.Steps), f.Version, f.State, f.Source, f.SeenIn,
		f.CreatedBy, f.UpdatedBy, now, now); err != nil {
		return nil, flowWriteErr(err, f.Name)
	}
	if verr := s.insertFlowVersion(ctx, tx, f); verr != nil {
		return nil, verr
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	f.UsedBy = []KeyRef{}
	return f, nil
}

func flowWriteErr(err error, name string) error {
	if strings.Contains(err.Error(), "evidence_flows_name") {
		return apperr.Conflict("evidence.errors.flow_name_taken", "name", name)
	}
	return apperr.Wrap(err, "evidence.errors.save_flow")
}

func (s *Store) insertFlowVersion(ctx context.Context, tx *sql.Tx, f *Flow) error {
	_, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_flow_versions (flow_id, version, description, params,
		start_path, steps, created_by, created_at) VALUES (?,?,?,CAST(? AS jsonb),?,CAST(? AS jsonb),?,?)`),
		f.ID, f.Version, f.Description, jsonText(f.Params), f.StartPath, string(f.Steps), f.UpdatedBy, f.UpdatedAt)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.save_flow")
	}
	return nil
}

func (s *Store) UpdateFlow(ctx context.Context, ws, id, author string, in FlowInput) (*Flow, error) {
	f, err := s.GetFlow(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	applyFlowInput(f, in)
	if verr := validateFlow(f); verr != nil {
		return nil, verr
	}
	f.Version++
	f.UpdatedBy, f.UpdatedAt = author, time.Now().UTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_flows SET description = ?, params = CAST(? AS jsonb),
		start_path = ?, steps = CAST(? AS jsonb), version = ?, updated_by = ?, updated_at = ? WHERE id = ?`),
		f.Description, jsonText(f.Params), f.StartPath, string(f.Steps), f.Version, author, f.UpdatedAt, f.ID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	if verr := s.insertFlowVersion(ctx, tx, f); verr != nil {
		return nil, verr
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	return f, nil
}

func (s *Store) DecideFlow(ctx context.Context, ws, id, author string, approve bool) (*Flow, error) {
	state := FlowDiscarded
	if approve {
		state = FlowActive
	}
	res, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_flows SET state = ?, updated_by = ?, updated_at = ?
		WHERE workspace_id = ? AND id = ? AND state = 'proposed'`), state, author, time.Now().UTC(), ws, id)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, apperr.Conflict("evidence.errors.flow_not_proposed", "id", id)
	}
	return s.GetFlow(ctx, ws, id)
}

func (s *Store) FlowVersions(ctx context.Context, ws, id string) ([]FlowVersion, error) {
	if _, err := s.GetFlow(ctx, ws, id); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT version, description, params::text, start_path, steps::text,
		created_by, created_at FROM evidence_flow_versions WHERE flow_id = ? ORDER BY version DESC`), id)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_flows")
	}
	defer rows.Close()
	out := []FlowVersion{}
	for rows.Next() {
		var v FlowVersion
		var params, steps string
		if err = rows.Scan(&v.Version, &v.Description, &params, &v.StartPath, &steps, &v.CreatedBy, &v.CreatedAt); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_flows")
		}
		v.Steps, v.CreatedAt = json.RawMessage(steps), v.CreatedAt.UTC()
		if err = json.Unmarshal([]byte(params), &v.Params); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_flows")
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) RunnerLibrary(ctx context.Context, ws, projectID string) (json.RawMessage, error) {
	flows, err := s.ActiveFlows(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	type runnerFlow struct {
		Description string          `json:"description,omitempty"`
		Params      []string        `json:"params,omitempty"`
		Start       string          `json:"start,omitempty"`
		Steps       json.RawMessage `json:"steps"`
	}
	byName := make(map[string]runnerFlow, len(flows))
	for i := range flows {
		f := &flows[i]
		byName[f.Name] = runnerFlow{Description: cut(f.Description, 300), Params: f.Params, Start: f.StartPath, Steps: f.Steps}
	}
	out, err := json.Marshal(map[string]any{"flows": byName})
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_flows")
	}
	return out, nil
}

func (s *Store) ActiveFlows(ctx context.Context, ws, projectID string) ([]Flow, error) {
	if projectID == "" {
		return nil, nil
	}
	return s.flowsWhere(ctx, ws, projectID, FlowActive)
}

func (s *Store) flowsWhere(ctx context.Context, ws, projectID, state string) ([]Flow, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+flowCols+` FROM evidence_flows f
		WHERE f.workspace_id = ? AND f.project_id = ? AND (? = '' OR f.state = ?) ORDER BY f.name`),
		ws, projectID, state, state)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_flows")
	}
	defer rows.Close()
	out := []Flow{}
	for rows.Next() {
		f, scanErr := scanFlow(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_flows")
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

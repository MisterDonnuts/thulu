package evidence

import (
	"context"
	"database/sql"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// A functionality of a project; library cases group under one.
const (
	FeatureActive   = "active"
	FeatureProposed = "proposed"
)

const maxFeatureName = 60

type Feature struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"project_id"`
	Name      string    `json:"name"`
	Critical  bool      `json:"critical"`
	Status    string    `json:"status"`
	Position  int       `json:"position"`
	Cases     int       `json:"cases"`
	Passing   int       `json:"passing"`
	CreatedBy string    `json:"-"`
	CreatedAt time.Time `json:"-"`
}

type FeaturePatch struct {
	Name     *string `json:"name,omitempty"`
	Critical *bool   `json:"critical,omitempty"`
	Status   *string `json:"status,omitempty"`
	Position *int    `json:"position,omitempty"`
}

//i18n:ignore SQL column list
const featureCols = `f.id, f.project_id, f.name, f.critical, f.status, f.position, f.created_by, f.created_at,
	(SELECT COUNT(*) FROM evidence_cases k WHERE k.feature_id = f.id AND k.state = 'library'),
	(SELECT COUNT(*) FROM evidence_cases k WHERE k.feature_id = f.id AND k.state = 'library' AND k.status = 'pass')`

func scanFeature(r rowScanner) (Feature, error) {
	var f Feature
	err := r.Scan(&f.ID, &f.ProjectID, &f.Name, &f.Critical, &f.Status, &f.Position, &f.CreatedBy, &f.CreatedAt,
		&f.Cases, &f.Passing)
	f.CreatedAt = f.CreatedAt.UTC()
	return f, err
}

func normalizeFeatureName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return "", apperr.Invalid("evidence.errors.feature_name_required")
	}
	if utf8.RuneCountInString(name) > maxFeatureName {
		return "", apperr.Invalid("evidence.errors.feature_name_too_long", "max", maxFeatureName)
	}
	return name, nil
}

func (s *Store) ListFeatures(ctx context.Context, ws, projectID string) ([]Feature, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+featureCols+` FROM evidence_features f
		WHERE f.workspace_id = ? AND f.project_id = ? ORDER BY f.position, LOWER(f.name)`), ws, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_features")
	}
	defer rows.Close()
	out := []Feature{}
	for rows.Next() {
		f, scanErr := scanFeature(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_features")
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func (s *Store) GetFeature(ctx context.Context, ws, id string) (*Feature, error) {
	f, err := scanFeature(s.db.QueryRowContext(ctx, s.rb(`SELECT `+featureCols+` FROM evidence_features f
		WHERE f.workspace_id = ? AND f.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.feature_not_found", "id", id)
	}
	return &f, nil
}

// An API key only proposes a feature; a person's is active at once.
func (s *Store) CreateFeature(ctx context.Context, ws, author string, in Feature, byPerson bool) (*Feature, error) {
	id, err := s.insertFeature(ctx, s.db, ws, author, in, byPerson)
	if err != nil {
		return nil, err
	}
	return s.GetFeature(ctx, ws, id)
}

// insertFeature adds a feature at the end of its project's list and returns its id; q is the store's
// database or a transaction the feature must live or die with.
func (s *Store) insertFeature(ctx context.Context, q queryer, ws, author string, in Feature, byPerson bool) (string, error) {
	name, err := normalizeFeatureName(in.Name)
	if err != nil {
		return "", err
	}
	status := FeatureActive
	if !byPerson {
		status = FeatureProposed
	}
	var pos sql.NullInt64
	if err = q.QueryRowContext(ctx, s.rb(`SELECT MAX(position) FROM evidence_features WHERE workspace_id = ? AND project_id = ?`),
		ws, in.ProjectID).Scan(&pos); err != nil {
		return "", apperr.Wrap(err, "evidence.errors.insert_feature")
	}
	id, now := newID(), time.Now().UTC()
	_, err = q.ExecContext(ctx, s.rb(`INSERT INTO evidence_features (id, workspace_id, project_id, name, critical, status,
		position, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`), id, ws, in.ProjectID, name,
		in.Critical && byPerson, status, int(pos.Int64)+1, author, now, now)
	if isUniqueViolation(err) {
		return "", apperr.Conflict("evidence.errors.feature_name_taken", "name", name)
	}
	if err != nil {
		return "", apperr.Wrap(err, "evidence.errors.insert_feature")
	}
	return id, nil
}

func (s *Store) UpdateFeature(ctx context.Context, ws, id string, p FeaturePatch) (*Feature, error) {
	f, err := s.GetFeature(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	if p.Name != nil {
		if f.Name, err = normalizeFeatureName(*p.Name); err != nil {
			return nil, err
		}
	}
	if p.Critical != nil {
		f.Critical = *p.Critical
	}
	if p.Status != nil {
		if *p.Status != FeatureActive {
			return nil, apperr.Invalid("evidence.errors.feature_status_invalid", "status", *p.Status)
		}
		f.Status = *p.Status
	}
	if p.Position != nil {
		f.Position = *p.Position
	}
	_, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_features SET name = ?, critical = ?, status = ?, position = ?,
		updated_at = ? WHERE id = ?`), f.Name, f.Critical, f.Status, f.Position, time.Now().UTC(), f.ID)
	if isUniqueViolation(err) {
		return nil, apperr.Conflict("evidence.errors.feature_name_taken", "name", f.Name)
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_feature")
	}
	return s.GetFeature(ctx, ws, id)
}

// Its cases stay, under "Sin funcionalidad".
func (s *Store) DeleteFeature(ctx context.Context, ws, id string) error {
	f, err := s.GetFeature(ctx, ws, id)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET feature_id = '' WHERE workspace_id = ? AND feature_id = ?`),
		ws, f.ID); err != nil {
		return apperr.Wrap(err, "evidence.errors.delete_feature")
	}
	if _, err = tx.ExecContext(ctx, s.rb(`DELETE FROM evidence_features WHERE id = ?`), f.ID); err != nil {
		return apperr.Wrap(err, "evidence.errors.delete_feature")
	}
	if err = tx.Commit(); err != nil {
		return apperr.Wrap(err, "evidence.errors.commit")
	}
	return nil
}

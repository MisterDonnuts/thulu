package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const (
	RecordingModeRerecord = "rerecord"
	RecordingModeNew      = "new"
)

const migration8 = `ALTER TABLE evidence_recordings
  ADD COLUMN IF NOT EXISTS mode            TEXT NOT NULL DEFAULT 'rerecord',
  ADD COLUMN IF NOT EXISTS what            TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_label   TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_secrets JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS feature_name    TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS replay_batch_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_evidence_recordings_open_new
  ON evidence_recordings(workspace_id, created_by, status) WHERE mode = 'new';`

type RecordingMeta struct {
	Mode           string         `json:"mode"`
	What           string         `json:"what"`
	AccountLabel   string         `json:"account_label"`
	AccountSecrets []string       `json:"account_secrets"`
	FeatureName    string         `json:"feature_name"`
	ReplayBatchID  string         `json:"replay_batch_id"`
	Executor       types.Executor `json:"executor"`
}

//i18n:ignore SQL migration
const migration14 = `ALTER TABLE evidence_recordings ADD COLUMN IF NOT EXISTS executor JSONB NOT NULL DEFAULT '{}';
UPDATE evidence_recordings SET executor = '{"kind": "decision", "provider": "jev"}' WHERE driver = 'jev' AND executor = '{}'`

const recordingMetaCols = `mode, what, account_label, account_secrets, feature_name, replay_batch_id, executor`

func scanRecordingWithMeta(r rowScanner) (Recording, RecordingMeta, error) {
	var rec Recording
	var m RecordingMeta
	var saved sql.NullTime
	var secrets, executor []byte
	err := r.Scan(&rec.ID, &rec.WorkspaceID, &rec.CaseID, &rec.EnvironmentID, &rec.ChatID, &rec.Status,
		&rec.CreatedBy, &rec.CreatedAt, &saved,
		&m.Mode, &m.What, &m.AccountLabel, &secrets, &m.FeatureName, &m.ReplayBatchID, &executor)
	if err != nil {
		return rec, m, err
	}
	rec.CreatedAt, rec.SavedAt = rec.CreatedAt.UTC(), timePtr(saved)
	m.AccountSecrets = []string{}
	if len(secrets) > 0 {
		if jerr := json.Unmarshal(secrets, &m.AccountSecrets); jerr != nil {
			m.AccountSecrets = []string{}
		}
	}
	m.Executor = executorOf(executor)
	return rec, m, nil
}

func executorOf(raw []byte) types.Executor {
	var e types.Executor
	if len(raw) == 0 || json.Unmarshal(raw, &e) != nil {
		return types.Executor{}
	}
	return e.Normalize()
}

func (s *Store) CreateNewCaseRecording(ctx context.Context, ws, caseID, envID, chatID, author string, m RecordingMeta) (*Recording, error) {
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings SET status = 'closed'
		WHERE workspace_id = ? AND case_id = ? AND status = 'open'`), ws, caseID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_recording")
	}
	if m.AccountSecrets == nil {
		m.AccountSecrets = []string{}
	}
	rec := Recording{ID: newID(), WorkspaceID: ws, CaseID: caseID, EnvironmentID: envID, ChatID: chatID,
		Status: RecordingOpen, CreatedBy: author, CreatedAt: time.Now().UTC()}
	_, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO evidence_recordings (`+recordingCols+`, `+recordingMetaCols+`)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
		rec.ID, ws, caseID, envID, chatID, rec.Status, author, rec.CreatedAt, nil,
		RecordingModeNew, m.What, m.AccountLabel, jsonText(m.AccountSecrets), m.FeatureName, m.ReplayBatchID, jsonText(m.Executor.Normalize()))
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_recording")
	}
	return &rec, nil
}

func (s *Store) GetRecording(ctx context.Context, ws, id string) (*Recording, *RecordingMeta, error) {
	rec, m, err := scanRecordingWithMeta(s.db.QueryRowContext(ctx, s.rb(`SELECT `+recordingCols+`, `+recordingMetaCols+`
		FROM evidence_recordings WHERE workspace_id = ? AND id = ?`), ws, id))
	if err != nil {
		return nil, nil, notFound(err, "evidence.recordings.errors.not_found", "id", id)
	}
	return &rec, &m, nil
}

func (s *Store) RecordingMetaFor(ctx context.Context, id string) (*RecordingMeta, error) {
	_, m, err := scanRecordingWithMeta(s.db.QueryRowContext(ctx, s.rb(`SELECT `+recordingCols+`, `+recordingMetaCols+`
		FROM evidence_recordings WHERE id = ?`), id))
	if err != nil {
		return nil, notFound(err, "evidence.recordings.errors.not_found", "id", id)
	}
	return &m, nil
}

func (s *Store) SetRecordingReplay(ctx context.Context, id, batchID, featureName string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings
		SET replay_batch_id = ?, feature_name = CASE WHEN ? = '' THEN feature_name ELSE ? END WHERE id = ?`),
		batchID, featureName, featureName, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.recordings.errors.update")
	}
	return nil
}

func (s *Store) SetRecordingExecutor(ctx context.Context, id string, e types.Executor) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings SET executor = ? WHERE id = ?`), jsonText(e.Normalize()), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.recordings.errors.update")
	}
	return nil
}

func (s *Store) ListOpenNewRecordings(ctx context.Context, ws, projectID, author string) ([]Recording, []RecordingMeta, error) {
	q := `SELECT ` + prefixCols("r.", recordingCols) + `, ` + prefixCols("r.", recordingMetaCols) + `
		FROM evidence_recordings r JOIN evidence_cases c ON c.id = r.case_id
		WHERE r.workspace_id = ? AND r.created_by = ? AND r.status = 'open' AND r.mode = 'new'`
	args := []any{ws, author}
	if projectID != "" {
		q += ` AND c.project_id = ?`
		args = append(args, projectID)
	}
	q += ` ORDER BY r.created_at DESC LIMIT 50`
	rows, err := s.db.QueryContext(ctx, s.rb(q), args...)
	if err != nil {
		return nil, nil, apperr.Wrap(err, "evidence.errors.list_recordings")
	}
	defer rows.Close()
	recs, metas := []Recording{}, []RecordingMeta{}
	for rows.Next() {
		rec, m, scanErr := scanRecordingWithMeta(rows)
		if scanErr != nil {
			return nil, nil, apperr.Wrap(scanErr, "evidence.errors.list_recordings")
		}
		recs, metas = append(recs, rec), append(metas, m)
	}
	return recs, metas, rows.Err()
}

func (s *Store) CloseRecording(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings SET status = 'closed' WHERE id = ?`), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.recordings.errors.update")
	}
	return nil
}

func prefixCols(prefix, cols string) string {
	parts := strings.Split(cols, ",")
	for i, c := range parts {
		parts[i] = prefix + strings.TrimSpace(c)
	}
	return strings.Join(parts, ", ")
}

func (s *Store) LibraryCaseFromTestCase(ctx context.Context, ws, testCaseID string) (string, bool) {
	var key string
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT key FROM evidence_cases
		WHERE workspace_id = ? AND source_test_case_id = ? AND state IN ('library', 'archived') LIMIT 1`),
		ws, testCaseID).Scan(&key)
	return key, err == nil
}

package evidence

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/secretbox"
)

const LabelJev = secretbox.LabelJevKey

const (
	JevDefaultBaseURL    = "https://api.typesafe.ai"
	JevDefaultDailyLimit = 2000
	jevMaxDailyLimit     = 100000
	jevMaxKey            = 400
)

//i18n:ignore SQL migration
const migration10 = `
			ALTER TABLE evidence_recordings ADD COLUMN IF NOT EXISTS driver TEXT NOT NULL DEFAULT 'agent';
			CREATE TABLE IF NOT EXISTS jev_settings (
				workspace_id TEXT PRIMARY KEY,
				key_sealed   TEXT NOT NULL DEFAULT '',
				key_hint     TEXT NOT NULL DEFAULT '',
				base_url     TEXT NOT NULL DEFAULT '',
				daily_limit  INTEGER NOT NULL DEFAULT 0,
				updated_by   TEXT NOT NULL DEFAULT '',
				updated_at   TIMESTAMPTZ NOT NULL
			);
			CREATE TABLE IF NOT EXISTS jev_usage (
				workspace_id TEXT NOT NULL,
				day          DATE NOT NULL,
				calls        INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (workspace_id, day)
			);`

const (
	JevImagesOff    = "off"
	JevImagesDoubt  = "doubt"
	JevImagesAlways = "always"
)

//i18n:ignore SQL migration
const migration13 = `ALTER TABLE jev_settings ADD COLUMN IF NOT EXISTS images TEXT NOT NULL DEFAULT 'off'`

type JevSettings struct {
	Configured bool       `json:"configured"`
	KeyHint    string     `json:"key_hint"`
	BaseURL    string     `json:"base_url"`
	DailyLimit int        `json:"daily_limit"`
	Images     string     `json:"images"`
	UsedToday  int        `json:"used_today"`
	UpdatedBy  string     `json:"updated_by"`
	UpdatedAt  *time.Time `json:"updated_at"`
}

type JevInput struct {
	Key        *string `json:"key"`
	BaseURL    *string `json:"base_url"`
	DailyLimit *int    `json:"daily_limit"`
	Images     *string `json:"images"`
}

type queryRow interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type jevRow struct {
	sealed, hint, baseURL, by, images string
	limit                             int
	at                                time.Time
}

func (s *Store) jevRow(ctx context.Context, q queryRow, ws string) (*jevRow, error) {
	var r jevRow
	err := q.QueryRowContext(ctx, s.rb(`SELECT key_sealed, key_hint, base_url, daily_limit, images, updated_by, updated_at
		FROM jev_settings WHERE workspace_id = ?`), ws).Scan(&r.sealed, &r.hint, &r.baseURL, &r.limit, &r.images, &r.by, &r.at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.jev_read")
	}
	return &r, nil
}

func (s *Store) GetJevSettings(ctx context.Context, ws string) (*JevSettings, error) {
	out := &JevSettings{BaseURL: JevDefaultBaseURL, DailyLimit: JevDefaultDailyLimit, Images: JevImagesOff}
	r, err := s.jevRow(ctx, s.db, ws)
	if err != nil {
		return nil, err
	}
	if r != nil {
		at := r.at.UTC()
		out.Configured, out.KeyHint, out.UpdatedBy, out.UpdatedAt, out.Images = r.sealed != "", r.hint, r.by, &at, r.images
		if r.baseURL != "" {
			out.BaseURL = r.baseURL
		}
		if r.limit > 0 {
			out.DailyLimit = r.limit
		}
	}
	used, err := s.jevUsedToday(ctx, ws)
	if err != nil {
		return nil, err
	}
	out.UsedToday = used
	return out, nil
}

func (s *Store) SetJevSettings(ctx context.Context, ws, by string, in JevInput) (*JevSettings, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	r, err := s.jevRow(ctx, tx, ws)
	if err != nil {
		return nil, err
	}
	if r == nil {
		r = &jevRow{images: JevImagesOff}
	}
	err = applyJevInput(r, in)
	if err != nil {
		return nil, err
	}
	r.by, r.at = by, time.Now().UTC()
	_, err = tx.ExecContext(ctx, s.rb(`INSERT INTO jev_settings (workspace_id, key_sealed, key_hint, base_url, daily_limit, images,
		updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (workspace_id) DO UPDATE SET key_sealed = EXCLUDED.key_sealed, key_hint = EXCLUDED.key_hint,
		base_url = EXCLUDED.base_url, daily_limit = EXCLUDED.daily_limit, images = EXCLUDED.images, updated_by = EXCLUDED.updated_by,
		updated_at = EXCLUDED.updated_at`), ws, r.sealed, r.hint, r.baseURL, r.limit, r.images, r.by, r.at)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.jev_save")
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetJevSettings(ctx, ws)
}

func applyJevInput(r *jevRow, in JevInput) error {
	if in.Key != nil {
		key := strings.TrimSpace(*in.Key)
		switch {
		case key == "":
			r.sealed, r.hint = "", ""
		case len(key) > jevMaxKey || strings.ContainsAny(key, " \t\r\n"):
			return apperr.Invalid("evidence.errors.jev_key_invalid")
		default:
			sealed, err := secretbox.Encrypt(LabelJev, key)
			if err != nil {
				return apperr.Wrap(err, "evidence.errors.jev_save")
			}
			r.sealed, r.hint = sealed, keyHint(key)
		}
	}
	if in.BaseURL != nil {
		base := strings.TrimRight(strings.TrimSpace(*in.BaseURL), "/")
		if base == JevDefaultBaseURL {
			base = ""
		}
		if base != "" && !validJevBase(base) {
			return apperr.Invalid("evidence.errors.jev_base_url_invalid")
		}
		r.baseURL = base
	}
	if in.DailyLimit != nil {
		if *in.DailyLimit < 1 || *in.DailyLimit > jevMaxDailyLimit {
			return apperr.Invalid("evidence.errors.jev_limit_invalid", "max", jevMaxDailyLimit)
		}
		r.limit = *in.DailyLimit
	}
	if in.Images != nil {
		switch *in.Images {
		case JevImagesOff, JevImagesDoubt, JevImagesAlways:
			r.images = *in.Images
		default:
			return apperr.Invalid("evidence.errors.jev_images_invalid")
		}
	}
	return nil
}

func validJevBase(base string) bool {
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	if u.Scheme == "https" {
		return true
	}
	host := u.Hostname()
	return u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1")
}

func keyHint(key string) string {
	if len(key) <= 8 {
		return "…"
	}
	return "…" + key[len(key)-4:]
}

func (s *Store) DeleteJevSettings(ctx context.Context, ws string) error {
	if _, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM jev_settings WHERE workspace_id = ?`), ws); err != nil {
		return apperr.Wrap(err, "evidence.errors.jev_save")
	}
	return nil
}

func (s *Store) JevKey(ctx context.Context, ws string) (key, baseURL string, err error) {
	r, err := s.jevRow(ctx, s.db, ws)
	if err != nil {
		return "", "", err
	}
	if r == nil || r.sealed == "" {
		return "", "", apperr.Precondition("evidence.errors.jev_not_configured")
	}
	key, err = secretbox.Decrypt(LabelJev, r.sealed)
	if err != nil {
		return "", "", apperr.Wrap(err, "evidence.errors.jev_read")
	}
	baseURL = r.baseURL
	if baseURL == "" {
		baseURL = JevDefaultBaseURL
	}
	return key, baseURL, nil
}

func (s *Store) TakeJevCall(ctx context.Context, ws string) error {
	set, err := s.GetJevSettings(ctx, ws)
	if err != nil {
		return err
	}
	day := time.Now().UTC().Format(time.DateOnly)
	var calls int
	err = s.db.QueryRowContext(ctx, s.rb(`INSERT INTO jev_usage (workspace_id, day, calls) VALUES (?, ?, 1)
		ON CONFLICT (workspace_id, day) DO UPDATE SET calls = jev_usage.calls + 1
		WHERE jev_usage.calls < ?
		RETURNING calls`), ws, day, set.DailyLimit).Scan(&calls)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.RateLimited("evidence.errors.jev_limit_reached", "limit", set.DailyLimit)
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.jev_save")
	}
	return nil
}

func (s *Store) jevUsedToday(ctx context.Context, ws string) (int, error) {
	var calls int
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT calls FROM jev_usage WHERE workspace_id = ? AND day = ?`),
		ws, time.Now().UTC().Format(time.DateOnly)).Scan(&calls)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, apperr.Wrap(err, "evidence.errors.jev_read")
	}
	return calls, nil
}

package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

//i18n:ignore SQL migration
const migration17 = `
	CREATE TABLE IF NOT EXISTS evidence_screens (
		id           TEXT PRIMARY KEY,
		workspace_id TEXT NOT NULL,
		project_id   TEXT NOT NULL,
		path         TEXT NOT NULL,
		fingerprint  TEXT NOT NULL,
		title        TEXT NOT NULL DEFAULT '',
		first_seen   TIMESTAMPTZ NOT NULL,
		last_seen    TIMESTAMPTZ NOT NULL,
		UNIQUE (workspace_id, project_id, path, fingerprint)
	);
	CREATE TABLE IF NOT EXISTS evidence_screen_moves (
		from_screen TEXT NOT NULL REFERENCES evidence_screens(id) ON DELETE CASCADE,
		to_screen   TEXT NOT NULL REFERENCES evidence_screens(id) ON DELETE CASCADE,
		action      TEXT NOT NULL,
		times       INTEGER NOT NULL DEFAULT 1,
		last_seen   TIMESTAMPTZ NOT NULL,
		PRIMARY KEY (from_screen, to_screen, action)
	);
	CREATE TABLE IF NOT EXISTS evidence_screen_sightings (
		screen_id      TEXT NOT NULL REFERENCES evidence_screens(id) ON DELETE CASCADE,
		environment_id TEXT NOT NULL,
		account        TEXT NOT NULL DEFAULT '',
		case_id        TEXT NOT NULL,
		version        TEXT NOT NULL DEFAULT '',
		run_id         TEXT NOT NULL,
		seen_at        TIMESTAMPTZ NOT NULL,
		PRIMARY KEY (screen_id, environment_id, account, case_id)
	);
	CREATE INDEX IF NOT EXISTS evidence_screens_project ON evidence_screens (workspace_id, project_id, path);`

const (
	maxPagesPerRun = 200
	maxTitleLen    = 160
	maxActionLen   = 300
)

type PageVisit struct {
	Step        int    `json:"step"`
	URL         string `json:"url"`
	Title       string `json:"title"`
	Fingerprint string `json:"fingerprint"`
	Via         struct {
		Kind   string `json:"kind"`
		Target string `json:"target,omitempty"`
		Key    string `json:"key,omitempty"`
	} `json:"via"`
}

func (p *PageVisit) action() string {
	what := p.Via.Target
	if what == "" {
		what = p.Via.Key
	}
	return cut(strings.TrimSpace(p.Via.Kind+" "+what), maxActionLen)
}

type runPlace struct {
	projectID, caseID, envID, account, version string
	at                                         time.Time
}

func (s *Store) RecordScreens(ctx context.Context, ws, runID string, pages []PageVisit) error {
	if len(pages) == 0 {
		return nil
	}
	if len(pages) > maxPagesPerRun {
		pages = pages[:maxPagesPerRun]
	}
	place, err := s.placeOfRun(ctx, ws, runID)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.record_map")
	}
	defer func() { _ = tx.Rollback() }()
	prev := ""
	for i := range pages {
		id, serr := s.recordVisit(ctx, tx, ws, runID, place, prev, &pages[i])
		if serr != nil {
			return serr
		}
		prev = id
	}
	if err = tx.Commit(); err != nil {
		return apperr.Wrap(err, "evidence.errors.record_map")
	}
	return nil
}

func (s *Store) placeOfRun(ctx context.Context, ws, runID string) (runPlace, error) {
	var p runPlace
	var take sql.NullString
	var commit, branch string
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT c.project_id, r.case_id, r.environment_id, r.take::text,
			b.source_commit, b.source_branch, COALESCE(r.finished_at, NOW())
		FROM evidence_runs r JOIN evidence_cases c ON c.id = r.case_id JOIN evidence_batches b ON b.id = r.batch_id
		WHERE r.workspace_id = ? AND r.id = ?`), ws, runID).Scan(&p.projectID, &p.caseID, &p.envID, &take,
		&commit, &branch, &p.at)
	if err != nil {
		return p, notFound(err, "evidence.errors.run_not_found", "id", runID)
	}
	p.at = p.at.UTC()
	p.version = versionOf(commit, branch)
	p.account, err = s.runAccount(ctx, ws, p, json.RawMessage(take.String))
	return p, err
}

func versionOf(commit, branch string) string {
	if len(commit) > 12 {
		commit = commit[:12]
	}
	switch {
	case commit != "" && branch != "":
		return branch + "@" + commit
	case commit != "":
		return commit
	}
	return branch
}

func (s *Store) runAccount(ctx context.Context, ws string, p runPlace, take json.RawMessage) (string, error) {
	flows, err := s.ActiveFlows(ctx, ws, p.projectID)
	if err != nil {
		return "", err
	}
	secrets := takeSecrets(take, flows)
	if len(secrets) == 0 {
		return "", nil
	}
	owners, err := linkedNames(ctx, s.db, s.rb, p.envID, "")
	if err != nil {
		return "", err
	}
	names := map[string]bool{}
	for _, sec := range secrets {
		if owner := owners[sec]; owner != "" {
			names[owner] = true
		}
	}
	out := make([]string, 0, len(names))
	for n := range names {
		out = append(out, n)
	}
	sort.Strings(out)
	return strings.Join(out, ", "), nil
}

func takeSecrets(take json.RawMessage, flows []Flow) []string {
	byName := make(map[string]json.RawMessage, len(flows))
	for i := range flows {
		byName[flows[i].Name] = flows[i].Steps
	}
	seen := map[string]bool{}
	out := secretsUsed(take)
	var follow func(steps []rawStep)
	follow = func(steps []rawStep) {
		for i := range steps {
			if steps[i].Kind != "use" || seen[steps[i].Flow] {
				continue
			}
			seen[steps[i].Flow] = true
			var inner []rawStep
			if json.Unmarshal(byName[steps[i].Flow], &inner) != nil {
				continue
			}
			for j := range inner {
				if sec := inner[j].Secret; sec != "" && !containsStr(out, sec) {
					out = append(out, sec)
				}
			}
			follow(inner)
		}
	}
	follow(parseRawSteps(take))
	sort.Strings(out)
	return out
}

func (s *Store) recordVisit(ctx context.Context, tx *sql.Tx, ws, runID string, place runPlace, prev string, p *PageVisit) (string, error) {
	id, err := s.upsertScreen(ctx, tx, ws, place, p)
	if err != nil {
		return "", err
	}
	if err := s.upsertSighting(ctx, tx, id, runID, place); err != nil {
		return "", err
	}
	if prev != "" && prev != id {
		if err := s.upsertMove(ctx, tx, prev, id, p.action(), place.at); err != nil {
			return "", err
		}
	}
	return id, nil
}

func (s *Store) upsertScreen(ctx context.Context, tx *sql.Tx, ws string, p runPlace, v *PageVisit) (string, error) {
	var id string
	err := tx.QueryRowContext(ctx, s.rb(`INSERT INTO evidence_screens (id, workspace_id, project_id, path, fingerprint,
			title, first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?)
		ON CONFLICT (workspace_id, project_id, path, fingerprint)
		DO UPDATE SET title = EXCLUDED.title, last_seen = GREATEST(evidence_screens.last_seen, EXCLUDED.last_seen)
		RETURNING id`), newID(), ws, p.projectID, PathTemplate(gotoPath(v.URL)), cut(v.Fingerprint, 64),
		cut(v.Title, maxTitleLen), p.at, p.at).Scan(&id)
	if err != nil {
		return "", apperr.Wrap(err, "evidence.errors.record_map")
	}
	return id, nil
}

func (s *Store) upsertSighting(ctx context.Context, tx *sql.Tx, screenID, runID string, p runPlace) error {
	_, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_screen_sightings (screen_id, environment_id, account,
			case_id, version, run_id, seen_at) VALUES (?,?,?,?,?,?,?)
		ON CONFLICT (screen_id, environment_id, account, case_id)
		DO UPDATE SET version = EXCLUDED.version, run_id = EXCLUDED.run_id, seen_at = EXCLUDED.seen_at
		WHERE EXCLUDED.seen_at >= evidence_screen_sightings.seen_at`),
		screenID, p.envID, p.account, p.caseID, p.version, runID, p.at)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.record_map")
	}
	return nil
}

func (s *Store) upsertMove(ctx context.Context, tx *sql.Tx, from, to, action string, at time.Time) error {
	_, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_screen_moves (from_screen, to_screen, action, times, last_seen)
		VALUES (?,?,?,1,?) ON CONFLICT (from_screen, to_screen, action)
		DO UPDATE SET times = evidence_screen_moves.times + 1,
			last_seen = GREATEST(evidence_screen_moves.last_seen, EXCLUDED.last_seen)`), from, to, action, at)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.record_map")
	}
	return nil
}

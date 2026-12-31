package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"sort"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	librarySearchLimit    = 10
	librarySearchMax      = 50
	similarTextThreshold  = 0.5
	similarCasesLimit     = 3
	libraryHitStepsLength = 400
)

type LibraryQuery struct {
	Text    string
	Feature string
	URL     string
	Limit   int
}

type LibraryHit struct {
	ID        string   `json:"id"`
	Key       string   `json:"key"`
	Title     string   `json:"title"`
	ProjectID string   `json:"project_id"`
	FeatureID string   `json:"feature_id,omitempty"`
	Feature   string   `json:"feature,omitempty"`
	Status    string   `json:"status"`
	Steps     string   `json:"steps,omitempty"`
	Expected  string   `json:"expected,omitempty"`
	HasTake   bool     `json:"has_take"`
	Paths     []string `json:"paths,omitempty"`
	Score     float64  `json:"score"`
}

type libraryEntry struct {
	c       Case
	take    json.RawMessage
	feature string
	title   map[string]bool
	body    map[string]bool
	paths   []string
}

func (s *Store) libraryEntries(ctx context.Context, ws string, projectIDs []string, withTakeOnly bool, exclude string) ([]libraryEntry, error) {
	var out []libraryEntry
	for _, projectID := range projectIDs {
		names, err := s.featureNames(ctx, ws, projectID)
		if err != nil {
			return nil, err
		}
		where := `c.workspace_id = ? AND c.project_id = ? AND c.state = 'library' AND c.id <> ?`
		if withTakeOnly {
			where += ` AND c.take IS NOT NULL`
		}
		entries, err := s.scanLibrary(ctx, where, ws, projectID, exclude)
		if err != nil {
			return nil, err
		}
		for i := range entries {
			entries[i].feature = names[entries[i].c.FeatureID]
		}
		out = append(out, entries...)
	}
	return out, nil
}

func (s *Store) scanLibrary(ctx context.Context, where string, args ...any) ([]libraryEntry, error) {
	//i18n:ignore SQL fragment
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+caseCols+`, c.take::text FROM evidence_cases c WHERE `+where+caseOrderByKey), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_cases")
	}
	defer rows.Close()
	var out []libraryEntry
	for rows.Next() {
		var take sql.NullString
		c, scanErr := scanCase(rows, &take)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_cases")
		}
		e := libraryEntry{c: c, title: titleWords(c.Key + " " + c.Title),
			body: titleWords(strings.Join([]string{c.Description, c.Steps, c.Expected}, " "))}
		if take.Valid {
			e.take = json.RawMessage(take.String)
			e.paths = takePaths(e.take)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) featureNames(ctx context.Context, ws, projectID string) (map[string]string, error) {
	feats, err := s.ListFeatures(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(feats))
	for i := range feats {
		names[feats[i].ID] = feats[i].Name
	}
	return names, nil
}

func takePaths(take json.RawMessage) []string {
	var out []string
	steps := parseRawSteps(take)
	for i := range steps {
		if steps[i].Kind != "goto" {
			continue
		}
		if p := gotoPath(steps[i].URL); !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	return out
}

func (s *Store) SearchLibrary(ctx context.Context, ws string, projectIDs []string, q LibraryQuery) ([]LibraryHit, error) {
	entries, err := s.libraryEntries(ctx, ws, projectIDs, false, "")
	if err != nil {
		return nil, err
	}
	return rankSearch(entries, q), nil
}

func rankSearch(entries []libraryEntry, q LibraryQuery) []LibraryHit {
	words := titleWords(q.Text)
	var hits []LibraryHit
	for i := range entries {
		e := &entries[i]
		if !e.matchesFeature(q.Feature) || !e.visits(q.URL) {
			continue
		}
		score := 1.0
		if len(words) > 0 {
			if score = searchScore(e, words); score == 0 {
				continue
			}
		}
		hits = append(hits, e.hit(score))
	}
	return topHits(hits, searchLimit(q.Limit))
}

func searchScore(e *libraryEntry, words map[string]bool) float64 {
	n := 0
	for w := range words {
		switch {
		case e.title[w]:
			n += 2
		case e.body[w]:
			n++
		}
	}
	return float64(n) / float64(2*len(words))
}

func (s *Store) SimilarCases(ctx context.Context, ws string, projectIDs []string, text string) ([]LibraryHit, error) {
	words := titleWords(text)
	if len(words) == 0 {
		return []LibraryHit{}, nil
	}
	entries, err := s.libraryEntries(ctx, ws, projectIDs, false, "")
	if err != nil {
		return nil, err
	}
	var hits []LibraryHit
	for i := range entries {
		if score := dice(words, entries[i].words()); score >= similarTextThreshold {
			hits = append(hits, entries[i].hit(score))
		}
	}
	return topHits(hits, similarCasesLimit), nil
}

func (e *libraryEntry) words() map[string]bool {
	out := make(map[string]bool, len(e.title)+len(e.body))
	for w := range e.title {
		out[w] = true
	}
	for w := range e.body {
		out[w] = true
	}
	return out
}

func dice(a, b map[string]bool) float64 {
	if len(a)+len(b) == 0 {
		return 0
	}
	n := 0
	for w := range a {
		if b[w] {
			n++
		}
	}
	return 2 * float64(n) / float64(len(a)+len(b))
}

func (e *libraryEntry) matchesFeature(feature string) bool {
	feature = collapse(feature)
	return feature == "" || feature == e.c.FeatureID || feature == collapse(e.feature)
}

func (e *libraryEntry) visits(rawURL string) bool {
	if strings.TrimSpace(rawURL) == "" {
		return true
	}
	want := gotoPath(rawURL)
	for _, p := range e.paths {
		if p == want || (want != "/" && strings.HasPrefix(p, strings.TrimSuffix(want, "/")+"/")) {
			return true
		}
	}
	return false
}

func (e *libraryEntry) hit(score float64) LibraryHit {
	return LibraryHit{ID: e.c.ID, Key: e.c.Key, Title: e.c.Title, ProjectID: e.c.ProjectID, FeatureID: e.c.FeatureID,
		Feature: e.feature, Status: e.c.Status, Steps: cut(strings.TrimSpace(e.c.Steps), libraryHitStepsLength),
		Expected: cut(strings.TrimSpace(e.c.Expected), libraryHitStepsLength), HasTake: e.c.HasTake, Paths: e.paths, Score: round2(score)}
}

func topHits(hits []LibraryHit, limit int) []LibraryHit {
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].Score > hits[j].Score })
	if len(hits) > limit {
		hits = hits[:limit]
	}
	if hits == nil {
		return []LibraryHit{}
	}
	return hits
}

func searchLimit(n int) int {
	switch {
	case n <= 0:
		return librarySearchLimit
	case n > librarySearchMax:
		return librarySearchMax
	}
	return n
}

func CaseTake(take json.RawMessage, caseKey string) json.RawMessage {
	key := collapse(caseKey)
	if len(take) == 0 || key == "" {
		return take
	}
	fields, steps, err := decodeTake(take)
	if err != nil {
		return take
	}
	cases := checkedCases(steps)
	if !cases[key] || len(cases) < 2 {
		return take
	}
	end := endOfCase(steps, key)
	kept := make([]json.RawMessage, 0, end)
	for _, raw := range steps[:end] {
		if st := parseStep(raw); st.Kind == "verify" && st.Case != "" && collapse(st.Case) != key {
			continue
		}
		kept = append(kept, raw)
	}
	out, err := encodeTake(fields, kept)
	if err != nil {
		return take
	}
	return out
}

func endOfCase(steps []json.RawMessage, key string) int {
	last := 0
	for i, raw := range steps {
		if st := parseStep(raw); st.Kind == "verify" && collapse(st.Case) == key {
			last = i
		}
	}
	end := last + 1
	for end < len(steps) {
		st := parseStep(steps[end])
		if st.Kind == "verify" || !foldedKinds[st.Kind] {
			break
		}
		end++
	}
	return end
}

func encodeTake(fields map[string]json.RawMessage, steps []json.RawMessage) (json.RawMessage, error) {
	raw, err := json.Marshal(steps)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.take_not_json")
	}
	fields["steps"] = raw
	out, err := json.Marshal(fields)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.take_not_json")
	}
	return out, nil
}

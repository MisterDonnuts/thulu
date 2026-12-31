package evidence

import (
	"context"
	"sort"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type MapContext struct {
	EnvironmentID string
	Account       string
}

const (
	HereVerified    = "verified"
	HereNotVerified = "not_verified"

	staleAfter = 30 * 24 * time.Hour
)

type Sighting struct {
	ScreenID      string    `json:"-"`
	EnvironmentID string    `json:"environment_id"`
	Environment   string    `json:"environment"`
	Account       string    `json:"account"`
	Version       string    `json:"version"`
	CaseID        string    `json:"case_id"`
	CaseKey       string    `json:"case_key"`
	SeenAt        time.Time `json:"seen_at"`
}

type ScreenVariant struct {
	ID          string    `json:"id"`
	Fingerprint string    `json:"fingerprint"`
	Title       string    `json:"title"`
	FirstSeen   time.Time `json:"first_seen"`
	LastSeen    time.Time `json:"last_seen"`
	Here        string    `json:"here,omitempty"`
}

type ScreenSummary struct {
	Path         string    `json:"path"`
	Title        string    `json:"title"`
	Variants     int       `json:"variants"`
	Cases        int       `json:"cases"`
	Environments []string  `json:"environments"`
	LastSeen     time.Time `json:"last_seen"`
	Here         string    `json:"here,omitempty"`
}

type MapPlace struct {
	EnvironmentID string   `json:"environment_id"`
	Environment   string   `json:"environment"`
	Accounts      []string `json:"accounts"`
}

type MapOverview struct {
	Screens []ScreenSummary `json:"screens"`
	Places  []MapPlace      `json:"places"`
}

type MapMove struct {
	Action   string    `json:"action"`
	Path     string    `json:"path"`
	Times    int       `json:"times"`
	LastSeen time.Time `json:"last_seen"`
}

type ScreenDetail struct {
	Path      string          `json:"path"`
	Title     string          `json:"title"`
	Here      string          `json:"here,omitempty"`
	Variants  []ScreenVariant `json:"variants"`
	Sightings []Sighting      `json:"sightings"`
	Out       []MapMove       `json:"out"`
	In        []MapMove       `json:"in"`
	Cases     []KeyRef        `json:"cases"`
	Flows     []Flow          `json:"flows"`
}

type RouteStep struct {
	From   string `json:"from"`
	Action string `json:"action"`
	To     string `json:"to"`
}

type MapCoverage struct {
	Screens         int      `json:"screens"`
	NotVerifiedHere []string `json:"not_verified_here"`
	Stale           []string `json:"stale"`
	OneCase         []string `json:"one_case"`
}

type screenRow struct {
	ScreenVariant
	path string
}

type moveRow struct {
	from, to, action string
	times            int
	last             time.Time
}

type projectMap struct {
	screens   []screenRow
	sightings []Sighting
	moves     []moveRow
	now       time.Time
}

func (s *Store) loadMap(ctx context.Context, ws, projectID string) (*projectMap, error) {
	m := &projectMap{now: time.Now().UTC()}
	if err := s.loadScreens(ctx, ws, projectID, m); err != nil {
		return nil, err
	}
	if err := s.loadSightings(ctx, ws, projectID, m); err != nil {
		return nil, err
	}
	return m, s.loadMoves(ctx, ws, projectID, m)
}

func (s *Store) loadScreens(ctx context.Context, ws, projectID string, m *projectMap) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT id, path, fingerprint, title, first_seen, last_seen
		FROM evidence_screens WHERE workspace_id = ? AND project_id = ? ORDER BY path, first_seen`), ws, projectID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.read_map")
	}
	defer rows.Close()
	for rows.Next() {
		var r screenRow
		if err = rows.Scan(&r.ID, &r.path, &r.Fingerprint, &r.Title, &r.FirstSeen, &r.LastSeen); err != nil {
			return apperr.Wrap(err, "evidence.errors.read_map")
		}
		r.FirstSeen, r.LastSeen = r.FirstSeen.UTC(), r.LastSeen.UTC()
		m.screens = append(m.screens, r)
	}
	return rows.Err()
}

func (s *Store) loadSightings(ctx context.Context, ws, projectID string, m *projectMap) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT g.screen_id, g.environment_id,
			COALESCE(NULLIF(pe.display_name, ''), pe.name, e.name, ''), g.account, g.version, g.case_id,
			COALESCE(c.key, ''), g.seen_at
		FROM evidence_screen_sightings g JOIN evidence_screens sc ON sc.id = g.screen_id
		LEFT JOIN evidence_environments e ON e.id = g.environment_id
		LEFT JOIN project_environments pe ON e.kind = 'project' AND pe.id = e.project_environment_id
		LEFT JOIN evidence_cases c ON c.id = g.case_id
		WHERE sc.workspace_id = ? AND sc.project_id = ? ORDER BY g.seen_at DESC`), ws, projectID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.read_map")
	}
	defer rows.Close()
	for rows.Next() {
		var g Sighting
		if err = rows.Scan(&g.ScreenID, &g.EnvironmentID, &g.Environment, &g.Account, &g.Version, &g.CaseID, &g.CaseKey,
			&g.SeenAt); err != nil {
			return apperr.Wrap(err, "evidence.errors.read_map")
		}
		g.SeenAt = g.SeenAt.UTC()
		m.sightings = append(m.sightings, g)
	}
	return rows.Err()
}

func (s *Store) loadMoves(ctx context.Context, ws, projectID string, m *projectMap) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT mv.from_screen, mv.to_screen, mv.action, mv.times, mv.last_seen
		FROM evidence_screen_moves mv JOIN evidence_screens sc ON sc.id = mv.from_screen
		WHERE sc.workspace_id = ? AND sc.project_id = ? ORDER BY mv.times DESC, mv.action`), ws, projectID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.read_map")
	}
	defer rows.Close()
	for rows.Next() {
		var r moveRow
		if err = rows.Scan(&r.from, &r.to, &r.action, &r.times, &r.last); err != nil {
			return apperr.Wrap(err, "evidence.errors.read_map")
		}
		r.last = r.last.UTC()
		m.moves = append(m.moves, r)
	}
	return rows.Err()
}

func (m *projectMap) pathOf(screenID string) string {
	for i := range m.screens {
		if m.screens[i].ID == screenID {
			return m.screens[i].path
		}
	}
	return ""
}

func (m *projectMap) sightingsOf(ids map[string]bool) []Sighting {
	var out []Sighting
	for i := range m.sightings {
		if ids[m.sightings[i].ScreenID] {
			out = append(out, m.sightings[i])
		}
	}
	return out
}

func here(sightings []Sighting, c MapContext) string {
	if c.EnvironmentID == "" {
		return ""
	}
	for i := range sightings {
		g := &sightings[i]
		if g.EnvironmentID == c.EnvironmentID && (c.Account == "" || g.Account == c.Account) {
			return HereVerified
		}
	}
	return HereNotVerified
}

func (m *projectMap) byPath() ([]string, map[string][]screenRow) {
	groups := map[string][]screenRow{}
	var paths []string
	for i := range m.screens {
		r := &m.screens[i]
		if _, ok := groups[r.path]; !ok {
			paths = append(paths, r.path)
		}
		groups[r.path] = append(groups[r.path], *r)
	}
	return paths, groups
}

func idsOf(rows []screenRow) map[string]bool {
	out := make(map[string]bool, len(rows))
	for i := range rows {
		out[rows[i].ID] = true
	}
	return out
}

func latest(rows []screenRow) screenRow {
	best := 0
	for i := range rows {
		if rows[i].LastSeen.After(rows[best].LastSeen) {
			best = i
		}
	}
	return rows[best]
}

func (m *projectMap) overview(c MapContext) MapOverview {
	paths, groups := m.byPath()
	out := MapOverview{Screens: []ScreenSummary{}, Places: m.places()}
	for _, p := range paths {
		rows := groups[p]
		seen := m.sightingsOf(idsOf(rows))
		top := latest(rows)
		out.Screens = append(out.Screens, ScreenSummary{Path: p, Title: top.Title, Variants: len(rows),
			Cases:        len(distinct(seen, func(g Sighting) string { return g.CaseID })),
			Environments: distinct(seen, func(g Sighting) string { return g.Environment }), LastSeen: top.LastSeen,
			Here: here(seen, c)})
	}
	return out
}

func distinct(seen []Sighting, key func(Sighting) string) []string {
	set := map[string]bool{}
	out := []string{}
	for i := range seen {
		if k := key(seen[i]); k != "" && !set[k] {
			set[k] = true
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

func (m *projectMap) places() []MapPlace {
	byEnv := map[string]*MapPlace{}
	var order []string
	for i := range m.sightings {
		g := &m.sightings[i]
		p := byEnv[g.EnvironmentID]
		if p == nil {
			p = &MapPlace{EnvironmentID: g.EnvironmentID, Environment: g.Environment, Accounts: []string{}}
			byEnv[g.EnvironmentID] = p
			order = append(order, g.EnvironmentID)
		}
		if g.Account != "" && !containsStr(p.Accounts, g.Account) {
			p.Accounts = append(p.Accounts, g.Account)
		}
	}
	out := make([]MapPlace, 0, len(order))
	for _, id := range order {
		sort.Strings(byEnv[id].Accounts)
		out = append(out, *byEnv[id])
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Environment < out[j].Environment })
	return out
}

func (m *projectMap) screen(path string, c MapContext) *ScreenDetail {
	_, groups := m.byPath()
	rows := groups[path]
	if len(rows) == 0 {
		return nil
	}
	ids := idsOf(rows)
	seen := m.sightingsOf(ids)
	d := &ScreenDetail{Path: path, Title: latest(rows).Title, Here: here(seen, c), Variants: []ScreenVariant{},
		Sightings: nonNilSightings(seen), Out: []MapMove{}, In: []MapMove{}, Cases: []KeyRef{}, Flows: []Flow{}}
	for i := range rows {
		v := rows[i].ScreenVariant
		v.Here = here(m.sightingsOf(map[string]bool{rows[i].ID: true}), c)
		d.Variants = append(d.Variants, v)
	}
	for _, mv := range m.moves {
		switch {
		case ids[mv.from] && !ids[mv.to]:
			d.Out = append(d.Out, MapMove{Action: mv.action, Path: m.pathOf(mv.to), Times: mv.times, LastSeen: mv.last})
		case ids[mv.to] && !ids[mv.from]:
			d.In = append(d.In, MapMove{Action: mv.action, Path: m.pathOf(mv.from), Times: mv.times, LastSeen: mv.last})
		}
	}
	for _, key := range distinct(seen, func(g Sighting) string { return g.CaseKey }) {
		for i := range seen {
			if seen[i].CaseKey == key {
				d.Cases = append(d.Cases, KeyRef{ID: seen[i].CaseID, Key: key})
				break
			}
		}
	}
	return d
}

func nonNilSightings(v []Sighting) []Sighting {
	if v == nil {
		return []Sighting{}
	}
	return v
}

func (m *projectMap) route(from, to string) []RouteStep {
	if from == to {
		return []RouteStep{}
	}
	type edge struct{ action, to string }
	next := map[string][]edge{}
	for _, mv := range m.moves {
		a, b := m.pathOf(mv.from), m.pathOf(mv.to)
		if a != b {
			next[a] = append(next[a], edge{mv.action, b})
		}
	}
	came := map[string]RouteStep{from: {}}
	queue := []string{from}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, e := range next[cur] {
			if _, done := came[e.to]; done {
				continue
			}
			came[e.to] = RouteStep{From: cur, Action: e.action, To: e.to}
			if e.to == to {
				return unwind(came, from, to)
			}
			queue = append(queue, e.to)
		}
	}
	return nil
}

func unwind(came map[string]RouteStep, from, to string) []RouteStep {
	var out []RouteStep
	for at := to; at != from; at = came[at].From {
		out = append([]RouteStep{came[at]}, out...)
	}
	return out
}

func (m *projectMap) coverage(c MapContext) MapCoverage {
	paths, groups := m.byPath()
	out := MapCoverage{Screens: len(paths), NotVerifiedHere: []string{}, Stale: []string{}, OneCase: []string{}}
	for _, p := range paths {
		seen := m.sightingsOf(idsOf(groups[p]))
		if here(seen, c) == HereNotVerified {
			out.NotVerifiedHere = append(out.NotVerifiedHere, p)
		}
		if m.now.Sub(latest(groups[p]).LastSeen) > staleAfter {
			out.Stale = append(out.Stale, p)
		}
		if len(distinct(seen, func(g Sighting) string { return g.CaseID })) == 1 {
			out.OneCase = append(out.OneCase, p)
		}
	}
	return out
}

func (s *Store) MapOverview(ctx context.Context, ws, projectID string, c MapContext) (*MapOverview, error) {
	m, err := s.loadMap(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	o := m.overview(c)
	return &o, nil
}

func (s *Store) MapScreen(ctx context.Context, ws, projectID, path string, c MapContext) (*ScreenDetail, error) {
	m, err := s.loadMap(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	tmpl := PathTemplate(gotoPath(path))
	d := m.screen(tmpl, c)
	if d == nil {
		return nil, apperr.NotFound("evidence.errors.screen_not_found", "path", tmpl)
	}
	flows, err := s.ActiveFlows(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	for i := range flows {
		if flows[i].StartPath != "" && PathMatches(flows[i].StartPath, tmpl) {
			d.Flows = append(d.Flows, flows[i])
		}
	}
	return d, nil
}

func (s *Store) MapRoute(ctx context.Context, ws, projectID, from, to string) ([]RouteStep, error) {
	m, err := s.loadMap(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	return m.route(PathTemplate(gotoPath(from)), PathTemplate(gotoPath(to))), nil
}

func (s *Store) MapCoverage(ctx context.Context, ws, projectID string, c MapContext) (*MapCoverage, error) {
	m, err := s.loadMap(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	cov := m.coverage(c)
	return &cov, nil
}

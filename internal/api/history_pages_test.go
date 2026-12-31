package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/automation"
	"github.com/MisterDonnuts/thulu/internal/credentials"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/testpg"
)

type historyRow struct {
	ID string `json:"id"`
}

func walkHistory(t *testing.T, get func(query string) *httptest.ResponseRecorder, rows func([]byte) []historyRow, addOne func()) []string {
	t.Helper()
	var walked []string
	query := "limit=2"
	for range 10 {
		w := get(query)
		if w.Code != http.StatusOK {
			t.Fatalf("GET ?%s = %d: %s", query, w.Code, w.Body.String())
		}
		page := rows(w.Body.Bytes())
		if len(page) > 2 {
			t.Fatalf("page of %d rows, want at most 2", len(page))
		}
		if len(walked) == 0 {
			addOne()
		}
		for _, r := range page {
			walked = append(walked, r.ID)
		}
		next := w.Header().Get(nextCursorHeader)
		if next == "" {
			return walked
		}
		query = "limit=2&cursor=" + next
	}
	t.Fatal("the history never ended")
	return nil
}

func decodeRows(t *testing.T, field string) func([]byte) []historyRow {
	return func(raw []byte) []historyRow {
		t.Helper()
		if field != "" {
			var wrapped map[string]json.RawMessage
			if err := json.Unmarshal(raw, &wrapped); err != nil {
				t.Fatal(err)
			}
			raw = wrapped[field]
		}
		var out []historyRow
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
}

func TestAutomationRunsPages(t *testing.T) {
	t.Parallel()
	srv := automationServer(t)
	created := httptest.NewRecorder()
	srv.handleCreateAutomation(created, autoRequest("POST", "/automations", "ws-a", `{"spec":`+strconv.Quote(testSpec)+`}`))
	a := &automation.Automation{}
	if err := json.Unmarshal(created.Body.Bytes(), a); err != nil {
		t.Fatal(err)
	}
	a.WorkspaceID = "ws-a"
	var want []string
	start := func() string {
		r, err := srv.auto.store.StartRun(t.Context(), a, automation.Firing{Trigger: "manual"}, "")
		if err != nil {
			t.Fatal(err)
		}
		return r.ID
	}
	for range 5 {
		want = append([]string{start()}, want...)
	}
	get := func(ws, query string) *httptest.ResponseRecorder {
		r := autoRequest("GET", "/automations/"+a.ID+"/runs?"+query, ws, "")
		r.SetPathValue("id", a.ID)
		w := httptest.NewRecorder()
		srv.handleListAutomationRuns(w, r)
		return w
	}
	got := walkHistory(t, func(q string) *httptest.ResponseRecorder { return get("ws-a", q) },
		decodeRows(t, "runs"), func() { start() })
	if !slices.Equal(got, want) {
		t.Errorf("walked %v, want %v", got, want)
	}
	cursor := get("ws-a", "limit=2").Header().Get(nextCursorHeader)
	if w := get("ws-b", "cursor="+cursor); w.Code != http.StatusNotFound {
		t.Errorf("another workspace with a cursor = %d, want 404", w.Code)
	}
	if w := get("ws-a", "cursor=nope"); w.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d, want 400", w.Code)
	}
}

func TestIntegration_CredentialDecisionsPages(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	store := srv.credStore
	token, wsA := mintWorkspaceUser(t, srv, "decisions-a@test.com", "A")
	_, wsB := mintWorkspaceUser(t, srv, "decisions-b@test.com", "B")
	record := func(ws string, allowed bool) {
		if err := store.RecordDecision(t.Context(), credentials.DecisionRecord{
			WorkspaceID: ws, Server: "thulu-cloud", Tool: "logs_search", Allowed: allowed,
		}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 6 {
		record(wsA, i%2 == 0)
	}
	record(wsB, false)
	all, _, err := store.ListDecisions(t.Context(), credentials.DecisionQuery{WorkspaceID: wsA})
	if err != nil {
		t.Fatal(err)
	}
	var want, refused []string
	for i := range all {
		want = append(want, all[i].ID)
		if !all[i].Allowed {
			refused = append(refused, all[i].ID)
		}
	}
	get := func(query string) *httptest.ResponseRecorder {
		return getJSON(t, h, "/credentials/decisions?"+query, token)
	}
	rows := decodeRows(t, "decisions")
	if got := walkHistory(t, get, rows, func() { record(wsA, true) }); !slices.Equal(got, want) {
		t.Errorf("walked %v, want %v", got, want)
	}
	onlyRefused := func(q string) *httptest.ResponseRecorder { return get("refused=true&" + q) }
	if got := walkHistory(t, onlyRefused, rows, func() { record(wsA, true) }); !slices.Equal(got, refused) {
		t.Errorf("refusals = %v, want %v", got, refused)
	}
	if w := get("cursor=nope"); w.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d, want 400", w.Code)
	}
}

func TestIntegration_WebhookDeliveriesPages(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	token, ws := mintWorkspaceUser(t, srv, "pages-a@test.com", "A")
	other, _ := mintWorkspaceUser(t, srv, "pages-b@test.com", "B")
	ep, err := srv.webhookStore.CreateEndpoint(t.Context(), ws, "https://example.com/hook", []string{"*"})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	add := func() string {
		n++
		id := "d-" + strconv.Itoa(n)
		if _, err := srv.webhookStore.DB().ExecContext(t.Context(), `INSERT INTO webhook_deliveries
			(id, endpoint_id, event, payload, attempt, duration_ms, error, delivered, created_at)
			VALUES ($1, $2, 'task.created', '{}', 1, 12, '', 1, now() AT TIME ZONE 'utc')`, id, ep.ID); err != nil {
			t.Fatal(err)
		}
		return id
	}
	var want []string
	for range 5 {
		want = append([]string{add()}, want...)
	}
	path := "/webhooks/" + ep.ID + "/deliveries?"
	get := func(q string) *httptest.ResponseRecorder { return getJSON(t, h, path+q, token) }
	if got := walkHistory(t, get, decodeRows(t, ""), func() { add() }); !slices.Equal(got, want) {
		t.Errorf("walked %v, want %v", got, want)
	}
	cursor := get("limit=2").Header().Get(nextCursorHeader)
	if w := getJSON(t, h, path+"cursor="+cursor, other); w.Code != http.StatusNotFound {
		t.Errorf("another workspace with a cursor = %d, want 404", w.Code)
	}
	if w := get("cursor=nope"); w.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d, want 400", w.Code)
	}
}

func TestIntegration_RevisionsPage(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	token, ws := mintWorkspaceUser(t, srv, "revisions@test.com", "A")
	store, err := agentstore.New(testpg.New(t))
	if err != nil {
		t.Fatal(err)
	}
	srv.SetAgentStore(store)
	put := func(body string) {
		if _, err := store.PutFile(t.Context(), ws, agentstore.KindAgent, "developer", "prompts/main.md", []byte(body), "ana"); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 5 {
		put("v" + strconv.Itoa(i))
	}
	ids := func(raw []byte) []historyRow {
		var revs []agentstore.Revision
		if err := json.Unmarshal(raw, &revs); err != nil {
			t.Fatal(err)
		}
		out := make([]historyRow, 0, len(revs))
		for i := range revs {
			out = append(out, historyRow{ID: strconv.FormatInt(revs[i].ID, 10)})
		}
		return out
	}
	path := "/types/developer/revisions?path=prompts/main.md&"
	get := func(q string) *httptest.ResponseRecorder { return getJSON(t, h, path+q, token) }
	if got := walkHistory(t, get, ids, func() { put("newer") }); len(got) != 5 {
		t.Errorf("walked %v, want the 5 there were at the start", got)
	}
	if w := get("cursor=nope"); w.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d, want 400", w.Code)
	}
}

func TestIntegration_InitScriptRevisionsPage(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	token, _ := mintWorkspaceUser(t, srv, "init-pages@test.com", "A")
	id := createProject(t, h, token, "Init pages")
	save := func() {
		if _, err := srv.projectStore.SaveInitScript(t.Context(), id, project.InitScriptInput{Script: "true"},
			project.InitAuthor{Kind: project.InitAuthorUser, ID: "u", Label: "ana"}); err != nil {
			t.Fatal(err)
		}
	}
	for range 5 {
		save()
	}
	numbers := func(raw []byte) []historyRow {
		var revs []project.InitScriptSummary
		if err := json.Unmarshal(raw, &revs); err != nil {
			t.Fatal(err)
		}
		out := make([]historyRow, 0, len(revs))
		for i := range revs {
			out = append(out, historyRow{ID: strconv.Itoa(revs[i].Revision)})
		}
		return out
	}
	get := func(q string) *httptest.ResponseRecorder {
		return getJSON(t, h, "/projects/"+id+"/init-script/revisions?"+q, token)
	}
	if got := walkHistory(t, get, numbers, save); !slices.Equal(got, []string{"5", "4", "3", "2", "1"}) {
		t.Errorf("walked %v, want 5 to 1", got)
	}
	if w := get("cursor=nope"); w.Code != http.StatusBadRequest {
		t.Errorf("bad cursor = %d, want 400", w.Code)
	}
}

func TestLimitParamStopsAtTheCeiling(t *testing.T) {
	t.Parallel()
	for query, want := range map[string]int{"": 20, "limit=0": 20, "limit=x": 20, "limit=7": 7, "limit=100": 100, "limit=500": 100} {
		if got := limitParam(httptest.NewRequest(http.MethodGet, "/assistant/wakes?"+query, nil), 20, 100); got != want {
			t.Errorf("?%s = %d, want %d", query, got, want)
		}
	}
}

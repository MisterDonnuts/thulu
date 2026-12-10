package evidence_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/migrate"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/testpg"
)

// runCase queues one batch of the given cases on env and finishes each run with res.
func runCase(t *testing.T, s *evidence.Store, ws, envID string, caseIDs []string, res evidence.RunResult) *evidence.Batch {
	t.Helper()
	ctx := context.Background()
	b, err := s.CreateBatch(ctx, ws, "ana", evidence.BatchSpec{EnvironmentID: envID, CaseIDs: caseIDs})
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.StartBatch(ctx, b.ID, "pod"); !ok || err != nil {
		t.Fatalf("start: %v %v", ok, err)
	}
	for {
		run, err := s.ClaimNextRun(ctx, ws, b.ID)
		if err != nil {
			t.Fatal(err)
		}
		if run == nil {
			break
		}
		if _, err = s.FinishRun(ctx, ws, b.ID, run.ID, res); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.CloseBatch(ctx, b.ID, ""); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetBatch(ctx, ws, b.ID)
	return got
}

func caseRow(t *testing.T, s *evidence.Store, ws, id string) evidence.Case {
	t.Helper()
	cases, _, err := s.ListCases(context.Background(), evidence.CaseFilter{WorkspaceID: ws, IncludeUnassigned: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("case %s not listed", id)
	return evidence.Case{}
}

func breaks(t *testing.T, s *evidence.Store) int {
	t.Helper()
	var n int
	if err := s.DB().QueryRow(`SELECT COUNT(*) FROM evidence_breaks`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestResultsArePerEnvironment(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	staging := mustEnv(t, s, "ws", "Staging")
	prod, err := s.CreateEnvironment(ctx, "ws", "ana", evidence.Environment{Name: "Prod", BaseURL: "https://p.example.com", IsProduction: true})
	if err != nil {
		t.Fatal(err)
	}
	c := recorded(t, s, "ws", 1)[0]
	pass := evidence.RunResult{Status: evidence.RunPass, Checks: []evidence.Check{{Label: "ok", Pass: true, Measured: true}}}
	fail := evidence.RunResult{Status: evidence.RunFail, Checks: []evidence.Check{{Label: "ok", Pass: false, Measured: true}}}

	runCase(t, s, "ws", staging.ID, []string{c.ID}, pass)
	runCase(t, s, "ws", staging.ID, []string{c.ID}, fail)
	if n := breaks(t, s); n != 1 {
		t.Fatalf("pass to fail on staging: %d breaks", n)
	}
	first := caseRow(t, s, "ws", c.ID).Results[staging.ID]
	b := runCase(t, s, "ws", prod.ID, []string{c.ID}, pass)
	if b.Kind != "ok" || b.EnvironmentIsProduction != true {
		t.Fatalf("prod batch: kind %s production %v", b.Kind, b.EnvironmentIsProduction)
	}
	got := caseRow(t, s, "ws", c.ID)
	if got.Status != evidence.OutcomeFail || got.Results[staging.ID].Outcome != evidence.OutcomeFail ||
		got.Results[prod.ID].Outcome != evidence.OutcomePass {
		t.Fatalf("a production pass hid the staging failure: %s %+v", got.Status, got.Results)
	}
	runCase(t, s, "ws", staging.ID, []string{c.ID}, fail)
	again := caseRow(t, s, "ws", c.ID).Results[staging.ID]
	if !again.Since.Equal(first.Since) || again.LastPassRunID == "" || breaks(t, s) != 1 {
		t.Fatalf("streak: since %v -> %v, last pass %q", first.Since, again.Since, again.LastPassRunID)
	}
	// A canceled run is not_run: the band changes, the case does not.
	bc, _ := s.CreateBatch(ctx, "ws", "ana", evidence.BatchSpec{EnvironmentID: prod.ID, CaseIDs: []string{c.ID}})
	if _, err := s.CancelBatch(ctx, "ws", bc.ID); err != nil {
		t.Fatal(err)
	}
	if got = caseRow(t, s, "ws", c.ID); got.Status != evidence.OutcomeFail || got.Results[prod.ID].Outcome != evidence.OutcomePass {
		t.Fatalf("a canceled batch changed the case: %s %+v", got.Status, got.Results)
	}
}

func TestDraftAndCandidateKeys(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	draft, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Draft", State: evidence.StateDraft})
	if err != nil {
		t.Fatal(err)
	}
	cand, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Cand", State: evidence.StateCandidate})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(draft.Key, "D-") || !strings.HasPrefix(cand.Key, "C-") {
		t.Fatalf("keys: %s %s", draft.Key, cand.Key)
	}
	gone, _ := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Gone", State: evidence.StateDraft})
	if _, _, err = s.DeleteCase(ctx, "ws", gone.ID); err != nil {
		t.Fatal(err)
	}
	lib, _ := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Lib"})
	if lib.Key != "EV-1" {
		t.Fatalf("drafts took a number: %s", lib.Key)
	}
	state := evidence.StateLibrary
	saved, err := s.UpdateCase(ctx, "ws", draft.ID, "ana", evidence.CasePatch{State: &state})
	if err != nil || saved.Key != "EV-2" || saved.State != evidence.StateLibrary {
		t.Fatalf("draft to library: %+v %v", saved, err)
	}
	archived := evidence.StateArchived
	if _, err = s.UpdateCase(ctx, "ws", cand.ID, "ana", evidence.CasePatch{State: &archived}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("candidate archived by PATCH: %v", err)
	}
	if lists, _, _ := s.ListCases(ctx, evidence.CaseFilter{WorkspaceID: "ws"}); len(lists) != 2 {
		t.Fatalf("drafts and candidates are hidden: %d cases", len(lists))
	}
}

func TestBatchStatesAndRepeat(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	e := mustEnv(t, s, "ws", "Staging")
	lib := recorded(t, s, "ws", 1)[0]
	cand, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Cand", State: evidence.StateCandidate, Take: mustTake(t),
		TakeSource: evidence.SourceUpload})
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.CreateBatch(ctx, "ws", "ana", evidence.BatchSpec{EnvironmentID: e.ID})
	if err != nil || b.Total != 1 {
		t.Fatalf("a filter batch took a candidate: %+v %v", b, err)
	}
	b, err = s.CreateBatch(ctx, "ws", "ana", evidence.BatchSpec{EnvironmentID: e.ID, CaseIDs: []string{lib.ID, cand.ID}, Repeat: 2})
	if err != nil || b.Total != 4 {
		t.Fatalf("explicit ids with repeat: %+v %v", b, err)
	}
}

func TestMembershipAndUndo(t *testing.T) {
	s, ps := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	mustProject(t, s.DB(), "ws", "p2", "blog", "")
	staging := mustProjectEnv(t, s, ps, "ws", "p1", project.EnvironmentInput{Name: "staging", URL: "https://s.example.com"})
	prod := mustProjectEnv(t, s, ps, "ws", "p1", project.EnvironmentInput{Name: "production", URL: "https://p.example.com",
		IsProduction: true})
	other := mustProjectEnv(t, s, ps, "ws", "p2", project.EnvironmentInput{Name: "staging", URL: "https://b.example.com"})
	mk := func(title string, safe bool) *evidence.Case {
		c, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: title, ProjectID: "p1", Take: mustTake(t),
			TakeSource: evidence.SourceUpload, SafeForProd: safe})
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	safe, unsafe := mk("safe", true), mk("unsafe", false)
	if _, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "x", Trigger: "task"}); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("trigger task: %v", err)
	}
	if _, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "x",
		EnvironmentIDs: []string{other.ID}}); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("env of another project: %v", err)
	}
	col, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "Smoke",
		EnvironmentIDs: []string{staging.ID, prod.ID}})
	if err != nil {
		t.Fatal(err)
	}
	all, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "All", Mode: evidence.ModeAll})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.SetMembership(ctx, "ws", "ana", []string{safe.Key}, []string{all.ID}, nil); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("membership of a mode all collection: %v", err)
	}
	res, err := s.SetMembership(ctx, "ws", "ana", []string{safe.Key, unsafe.Key}, []string{col.ID}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Added[col.ID]) != 2 || len(res.ProdStagingOnly[col.ID]) != 1 || res.ProdStagingOnly[col.ID][0] != unsafe.Key ||
		len(res.Undo.Remove) != 1 || res.Collections[0].Version != col.Version+1 || res.Collections[0].SafeCount != 1 {
		t.Fatalf("membership: %+v", res)
	}
	again, err := s.SetMembership(ctx, "ws", "ana", []string{safe.Key}, []string{col.ID}, nil)
	if err != nil || len(again.Added[col.ID]) != 0 || len(again.Undo.CaseIDs) != 0 {
		t.Fatalf("adding twice: %+v %v", again, err)
	}
	if _, err = s.SetMembership(ctx, "ws", "ana", res.Undo.CaseIDs, res.Undo.Add, res.Undo.Remove); err != nil {
		t.Fatal(err)
	}
	if ids, _ := s.CollectionCaseIDs(ctx, col.ID); len(ids) != 0 {
		t.Fatalf("undo left %v", ids)
	}
	// A production env runs only the safe cases.
	if _, err = s.SetMembership(ctx, "ws", "ana", []string{safe.Key, unsafe.Key}, []string{col.ID}, nil); err != nil {
		t.Fatal(err)
	}
	col, _ = s.GetCollection(ctx, "ws", col.ID)
	svc := &evidence.Service{Store: s, IsProduction: func(_ context.Context, e *evidence.Environment) bool { return e.IsProduction }}
	bs, errs := svc.RunCollection(ctx, "ws", "ana", col, nil, evidence.TriggerManual, "", "")
	if len(errs) != 0 || len(bs) != 2 {
		t.Fatalf("run: %+v %+v", bs, errs)
	}
	for _, b := range bs {
		want := 2
		if b.EnvironmentID == prod.ID {
			want = 1
		}
		if b.Total != want {
			t.Fatalf("%s ran %d cases", b.EnvironmentLabel, b.Total)
		}
	}
}

func TestDefaultCollectionsSeedOnce(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	if err := s.EnsureDefaultCollections(ctx, "ws", "p1", "Not/AZone", "en"); err != nil {
		t.Fatal(err)
	}
	cols, _ := s.ListCollections(ctx, "ws", "p1")
	if len(cols) != 2 || cols[0].Name != "Smoke" || cols[1].ScheduleTZ != "UTC" {
		t.Fatalf("seeded: %+v", cols)
	}
	for _, c := range cols {
		if err := s.DeleteCollection(ctx, "ws", c.ID); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.EnsureDefaultCollections(ctx, "ws", "p1", "UTC", "en"); err != nil {
		t.Fatal(err)
	}
	if cols, _ = s.ListCollections(ctx, "ws", "p1"); len(cols) != 0 {
		t.Fatalf("re-seeded after deleting all: %+v", cols)
	}
}

func TestProcessClosedRunsTheHookOnce(t *testing.T) {
	s := newStore(t)
	e := mustEnv(t, s, "ws", "Staging")
	c := recorded(t, s, "ws", 1)[0]
	runCase(t, s, "ws", e.ID, []string{c.ID}, evidence.RunResult{Status: evidence.RunPass})
	seen := 0
	svc := &evidence.Service{Store: s, OnBatchHandled: func(context.Context, *evidence.Batch) { seen++ }}
	svc.ProcessClosed(context.Background())
	// A restarted daemon (a new service) does not hand it over again.
	(&evidence.Service{Store: s, OnBatchHandled: func(context.Context, *evidence.Batch) { seen++ }}).ProcessClosed(context.Background())
	if seen != 1 {
		t.Fatalf("hook ran %d times", seen)
	}
}

const loginTake = `{"version":1,"title":"Login","base_url":"https://app.example.com","steps":[{"kind":"goto","url":"/login"},
	{"kind":"fill","target":"Email","value":"a"},{"kind":"click","target":"Sign in"},{"kind":"verify","case":"welcome"}]}`

func candidateSource(t *testing.T, id, key, take string, verdict string) evidence.CandidateSource {
	t.Helper()
	src := evidence.CandidateSource{ProjectID: "p1", TestCaseID: id, TestCaseKey: key, Title: "Login " + key,
		Runs: []evidence.SourceRun{{Verdict: verdict, RanAt: time.Now(), HasTake: take != ""}}}
	if take != "" {
		tk, err := evidence.ValidateTake([]byte(take))
		if err != nil {
			t.Fatal(err)
		}
		src.Take = tk
	}
	return src
}

func TestCandidatesDecideAndUndo(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	col, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "Smoke"})
	if err != nil {
		t.Fatal(err)
	}
	srcs := []evidence.CandidateSource{
		candidateSource(t, "tc1", "TC-1", loginTake, "pass"),
		candidateSource(t, "tc2", "TC-2", "", "blocked"),
	}
	created, err := s.UpsertCandidates(ctx, "ws", "t1", srcs)
	if err != nil || len(created) != 1 {
		t.Fatalf("upsert: %+v %v", created, err)
	}
	more := append(srcs, candidateSource(t, "tc3", "TC-3", `{"version":1,"title":"Cart","base_url":"https://app.example.com","steps":[{"kind":"goto","url":"/cart"}]}`, "pass"))
	if again, err := s.UpsertCandidates(ctx, "ws", "t1", more); err != nil || len(again) != 1 {
		t.Fatalf("second upsert adds only the new test case: %+v %v", again, err)
	}
	groups, counts, err := s.ListCandidates(ctx, "ws", "p1", evidence.CandidatePending, time.Time{})
	if err != nil || len(groups) != 1 || counts["pending"] != 3 || counts["recommended"] != 2 {
		t.Fatalf("list: %+v %+v %v", groups, counts, err)
	}
	first := created[0]
	if _, err = s.DecideCandidate(ctx, "ws", groups[0].Candidates[1].ID, "ana@x", evidence.Decision{Action: evidence.ActionApprove}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("approving a blocked candidate: %v", err)
	}
	cols := []string{col.ID}
	res, err := s.DecideCandidate(ctx, "ws", first.ID, "ana@x", evidence.Decision{Action: evidence.ActionApprove, CollectionIDs: &cols})
	if err != nil || res.Case == nil || res.Case.Key != "EV-1" || res.Message.Code != "approved" {
		t.Fatalf("approve: %+v %v", res, err)
	}
	if ids, _ := s.CollectionCaseIDs(ctx, col.ID); len(ids) != 1 {
		t.Fatalf("membership not added: %v", ids)
	}
	if _, err = s.DecideCandidate(ctx, "ws", first.ID, "ana@x", evidence.Decision{Action: evidence.ActionDiscard}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("decided twice: %v", err)
	}
	if err = s.UndoCandidate(ctx, "ws", first.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	staging, err := s.GetCase(ctx, "ws", first.CaseID, false)
	if err != nil || staging.State != evidence.StateCandidate || !strings.HasPrefix(staging.Key, "C-") {
		t.Fatalf("undo: %+v %v", staging, err)
	}
	if ids, _ := s.CollectionCaseIDs(ctx, col.ID); len(ids) != 0 {
		t.Fatalf("undo left the membership: %v", ids)
	}
	// Approve again, then a run of the case makes the undo stale.
	res, err = s.DecideCandidate(ctx, "ws", first.ID, "ana@x", evidence.Decision{Action: evidence.ActionApprove})
	if err != nil {
		t.Fatal(err)
	}
	e := mustEnv(t, s, "ws", "Staging")
	runCase(t, s, "ws", e.ID, []string{res.Case.ID}, evidence.RunResult{Status: evidence.RunPass})
	if err = s.UndoCandidate(ctx, "ws", first.ID, time.Now().Add(time.Second)); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("undo after a run: %v", err)
	}
	if err = s.UndoCandidate(ctx, "ws", first.ID, time.Now().Add(25*time.Hour)); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("undo after 24 h: %v", err)
	}
	links, err := s.TaskLibraryLinks(ctx, "ws", "t1")
	if err != nil || links["tc1"].LibraryCase == nil || links["tc1"].LibraryCase.Key != "EV-1" || links["tc2"].LibraryCase != nil {
		t.Fatalf("links: %+v %v", links, err)
	}
}

// next_id is the row after the decided one in Por revisar's order (task that merged last first, then
// by position), wrapping to the first pending row at the end.
func TestDecideCandidateNextFollowsTheList(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	take := func(path string) string {
		return `{"version":1,"title":"T","base_url":"https://app.example.com","steps":[{"kind":"goto","url":"/` + path +
			`"},{"kind":"click","target":"` + path + ` go"},{"kind":"verify","case":"` + path + ` ok"}]}`
	}
	upsert := func(task string, merged time.Time, paths ...string) []string {
		t.Helper()
		var srcs []evidence.CandidateSource
		for i, p := range paths {
			src := candidateSource(t, task+p, fmt.Sprintf("TC-%d", i+1), take(p), "pass")
			src.MergedAt = &merged
			srcs = append(srcs, src)
		}
		created, err := s.UpsertCandidates(ctx, "ws", task, srcs)
		if err != nil || len(created) != len(paths) {
			t.Fatalf("upsert %s: %+v %v", task, created, err)
		}
		ids := make([]string, len(created))
		for i := range created {
			ids[i] = created[i].ID
		}
		return ids
	}
	// Created first but merged earlier: listed last.
	old := upsert("t-old", time.Now().Add(-48*time.Hour), "cart", "pay", "refund")
	recent := upsert("t-new", time.Now().Add(-time.Hour), "login", "logout")
	groups, _, err := s.ListCandidates(ctx, "ws", "p1", evidence.CandidatePending, time.Time{})
	if err != nil || len(groups) != 2 || groups[0].Candidates[0].ID != recent[0] {
		t.Fatalf("list order: %+v %v", groups, err)
	}
	next := func(id string) string {
		t.Helper()
		res, err := s.DecideCandidate(ctx, "ws", id, "ana@x", evidence.Decision{Action: evidence.ActionDiscard})
		if err != nil {
			t.Fatal(err)
		}
		if res.NextID == nil {
			return ""
		}
		return *res.NextID
	}
	if got := next(recent[0]); got != recent[1] {
		t.Fatalf("after the first row of the top group: %s, want %s", got, recent[1])
	}
	if got := next(old[1]); got != old[2] {
		t.Fatalf("after a middle row: %s, want %s", got, old[2])
	}
	if got := next(old[2]); got != recent[1] {
		t.Fatalf("after the last row it wraps to the first pending: %s, want %s", got, recent[1])
	}
	next(recent[1])
	if got := next(old[0]); got != "" {
		t.Fatalf("nothing left: %q", got)
	}
}

// A feature named in the decision ("Nueva funcionalidad…") lives and dies with it: a refused decision
// leaves none behind and undo deletes it while no case is filed under it.
func TestDecisionNewFeatureUndo(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	created, err := s.UpsertCandidates(ctx, "ws", "t1", []evidence.CandidateSource{
		candidateSource(t, "tc1", "TC-1", loginTake, "pass"), candidateSource(t, "tc2", "TC-2", "", "blocked")})
	if err != nil || len(created) != 1 {
		t.Fatalf("upsert: %+v %v", created, err)
	}
	groups, _, err := s.ListCandidates(ctx, "ws", "p1", evidence.CandidatePending, time.Time{})
	if err != nil || len(groups) != 1 || len(groups[0].Candidates) != 2 {
		t.Fatalf("list: %+v %v", groups, err)
	}
	features := func() []string {
		t.Helper()
		fs, ferr := s.ListFeatures(ctx, "ws", "p1")
		if ferr != nil {
			t.Fatal(ferr)
		}
		var names []string
		for i := range fs {
			names = append(names, fs[i].Name)
		}
		return names
	}
	blocked := groups[0].Candidates[1].ID
	if _, err = s.DecideCandidate(ctx, "ws", blocked, "ana@x", evidence.Decision{Action: evidence.ActionApprove,
		NewFeatureName: "Help", ByPerson: true}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("approving a blocked candidate: %v", err)
	}
	if got := features(); len(got) != 0 {
		t.Fatalf("a refused decision left a feature: %v", got)
	}
	res, err := s.DecideCandidate(ctx, "ws", created[0].ID, "ana@x", evidence.Decision{Action: evidence.ActionApprove,
		NewFeatureName: "Help", ByPerson: true})
	if err != nil || res.Case == nil {
		t.Fatalf("approve: %+v %v", res, err)
	}
	if got := features(); len(got) != 1 || got[0] != "Help" {
		t.Fatalf("feature not created: %v", got)
	}
	if err = s.UndoCandidate(ctx, "ws", created[0].ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := features(); len(got) != 0 {
		t.Fatalf("undo left the feature: %v", got)
	}
	// A feature that holds another case by the time of the undo stays.
	if _, err = s.DecideCandidate(ctx, "ws", created[0].ID, "ana@x", evidence.Decision{Action: evidence.ActionApprove,
		NewFeatureName: "Help", ByPerson: true}); err != nil {
		t.Fatal(err)
	}
	staging, err := s.GetCase(ctx, "ws", created[0].CaseID, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Other", ProjectID: "p1", FeatureID: staging.FeatureID,
		Take: mustTake(t), TakeSource: evidence.SourceUpload}); err != nil {
		t.Fatal(err)
	}
	if err = s.UndoCandidate(ctx, "ws", created[0].ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := features(); len(got) != 1 {
		t.Fatalf("undo deleted a feature in use: %v", got)
	}
}

func TestCandidateMergeIntoLibraryCase(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	lib, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Login", ProjectID: "p1",
		Take: json.RawMessage(loginTake), TakeSource: evidence.SourceUpload, SafeForProd: true})
	if err != nil {
		t.Fatal(err)
	}
	created, err := s.UpsertCandidates(ctx, "ws", "t1", []evidence.CandidateSource{candidateSource(t, "tc1", "TC-1", loginTake, "pass")})
	if err != nil || len(created) != 1 || created[0].Suggestion != evidence.SuggestMerge || created[0].MergeIntoCaseID != lib.ID {
		t.Fatalf("duplicate not found: %+v %v", created, err)
	}
	// "Si lo fusionás" names where the case runs: a whole-library collection runs it without a
	// member row, an empty pick collection does not.
	mustProject(t, s.DB(), "ws", "p2", "blog", "")
	for _, in := range []struct{ project, name, mode string }{
		{"p1", "Nightly", evidence.ModeAll}, {"p1", "Smoke", ""}, {"p2", "Other", evidence.ModeAll},
	} {
		if _, err = s.CreateCollection(ctx, "ws", "ana", in.project, evidence.CollectionInput{Name: in.name, Mode: in.mode}); err != nil {
			t.Fatal(err)
		}
	}
	groups, _, err := s.ListCandidates(ctx, "ws", "p1", evidence.CandidatePending, time.Time{})
	if err != nil || len(groups) != 1 || groups[0].Candidates[0].MergeInto == nil {
		t.Fatalf("list: %+v %v", groups, err)
	}
	if cols := groups[0].Candidates[0].MergeInto.Collections; len(cols) != 1 || cols[0].Name != "Nightly" {
		t.Fatalf("merge target's collections: %+v", cols)
	}
	res, err := s.DecideCandidate(ctx, "ws", created[0].ID, "ana@x", evidence.Decision{Action: evidence.ActionMerge})
	if err != nil || res.Case.ID != lib.ID {
		t.Fatalf("merge: %+v %v", res, err)
	}
	merged, _ := s.GetCase(ctx, "ws", lib.ID, false)
	if merged.SafeForProd || merged.TakeSource != evidence.SourceTask {
		t.Fatalf("merge kept the safe flag of the old take: %+v", merged)
	}
	if err = s.UndoCandidate(ctx, "ws", created[0].ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	restored, _ := s.GetCase(ctx, "ws", lib.ID, false)
	if !restored.SafeForProd || restored.TakeSource != evidence.SourceUpload {
		t.Fatalf("undo merge: %+v", restored)
	}
}

func TestBulkActionMapping(t *testing.T) {
	for _, tc := range []struct{ action, suggestion, want string }{
		{evidence.ActionApprove, evidence.SuggestAdd, evidence.ActionApprove},
		{evidence.ActionApprove, evidence.SuggestMerge, evidence.ActionMerge},
		{evidence.ActionApprove, evidence.SuggestAddMerged, evidence.ActionApproveMerged},
		{evidence.ActionApprove, evidence.SuggestDiscard, evidence.ActionApprove},
		{evidence.ActionApprove, evidence.SuggestBlocked, ""},
		{evidence.ActionDiscard, evidence.SuggestBlocked, evidence.ActionDiscard},
	} {
		if got, _ := evidence.BulkAction(tc.action, tc.suggestion); got != tc.want {
			t.Errorf("%s on %s: %q, want %q", tc.action, tc.suggestion, got, tc.want)
		}
	}
}

func TestExpireCandidatesDeletesStagingCases(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	created, err := s.UpsertCandidates(ctx, "ws", "t1", []evidence.CandidateSource{candidateSource(t, "tc1", "TC-1", loginTake, "pass")})
	if err != nil || len(created) != 1 {
		t.Fatalf("upsert: %v", err)
	}
	if _, err = s.ExpireCandidates(ctx, time.Now().Add(31*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.GetCase(ctx, "ws", created[0].CaseID, false); apperr.KindOf(err) != apperr.KindNotFound {
		t.Fatalf("staging case kept: %v", err)
	}
	c, err := s.GetCandidateRow(ctx, "ws", created[0].ID)
	if err != nil || c.State != evidence.CandidateExpired {
		t.Fatalf("candidate row: %+v %v", c, err)
	}
}

func TestMigration7MovesSchedulesIntoCollections(t *testing.T) {
	db := testpg.New(t)
	ctx := context.Background()
	if _, err := project.NewStore(db, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	all, err := evidence.Migrations(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = migrate.Run(ctx, db, evidence.MigrationComponent, all[:5]); err != nil {
		t.Fatal(err)
	}
	mustProject(t, db, "ws", "p1", "shop", "")
	for _, q := range []string{
		`INSERT INTO evidence_environments (id, workspace_id, kind, name, base_url, schedule, schedule_tz, schedule_tag,
			schedule_project_id, created_at, updated_at)
			VALUES ('tagged', 'ws', 'standalone', 'Tagged', 'https://a.example.com', '0 3 * * *', 'UTC', 'checkout', 'p1', NOW(), NOW()),
			       ('whole', 'ws', 'standalone', 'Whole', 'https://b.example.com', '0 4 * * *', 'UTC', '', '', NOW(), NOW())`,
		`INSERT INTO evidence_environments (id, workspace_id, kind, name, base_url, project_id, project_environment_id, on_deploy, created_at, updated_at)
			VALUES ('dep1', 'ws', 'project', 'staging', 'https://s.example.com', 'p1', 'pe1', TRUE, NOW(), NOW()),
			       ('dep2', 'ws', 'project', 'production', 'https://p.example.com', 'p1', 'pe2', TRUE, NOW(), NOW())`,
		`INSERT INTO evidence_cases (id, workspace_id, key, title, take, status, tags, project_id, created_at, updated_at)
			VALUES ('c1', 'ws', 'EV-1', 'Pay', '{"version":1}', 'fail', '["checkout"]', 'p1', NOW(), NOW()),
			       ('c2', 'ws', 'EV-2', 'Home', '{"version":1}', 'pass', '[]', 'p1', NOW(), NOW())`,
		`INSERT INTO evidence_batches (id, workspace_id, environment_id, trigger, status, total, created_at)
			VALUES ('b1', 'ws', 'whole', 'manual', 'done', 1, NOW() - INTERVAL '2 hours'),
			       ('b2', 'ws', 'whole', 'manual', 'done', 1, NOW() - INTERVAL '1 hour')`,
		`INSERT INTO evidence_runs (id, workspace_id, batch_id, case_id, environment_id, status, created_at, finished_at)
			VALUES ('r1', 'ws', 'b1', 'c1', 'whole', 'pass', NOW(), NOW() - INTERVAL '2 hours'),
			       ('r2', 'ws', 'b2', 'c1', 'whole', 'fail', NOW(), NOW() - INTERVAL '1 hour')`,
	} {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	s, err := evidence.NewStore(db)
	if err != nil {
		t.Fatal(err)
	}
	cols, err := s.ListCollections(ctx, "ws", "p1")
	if err != nil {
		t.Fatal(err)
	}
	var tagged, deploy *evidence.Collection
	for i := range cols {
		switch cols[i].Trigger {
		case evidence.CollectionOnSchedule:
			tagged = &cols[i]
		case evidence.CollectionOnDeploy:
			deploy = &cols[i]
		}
	}
	if tagged == nil || tagged.Mode != evidence.ModePick || len(tagged.CaseIDs) != 1 || tagged.CaseIDs[0] != "c1" {
		t.Fatalf("tagged schedule: %+v", tagged)
	}
	if deploy == nil || deploy.Mode != evidence.ModeAll || len(deploy.EnvironmentIDs) != 2 || len(cols) != 2 {
		t.Fatalf("deploy collection: %+v (%d collections)", deploy, len(cols))
	}
	loose, _ := s.ListCollections(ctx, "ws", evidence.ProjectNone)
	if len(loose) != 1 || loose[0].Mode != evidence.ModeAll || loose[0].Schedule != "0 4 * * *" {
		t.Fatalf("whole-site schedule: %+v", loose)
	}
	c := caseRow(t, s, "ws", "c1")
	if r := c.Results["whole"]; r.RunID != "r2" || r.Outcome != evidence.OutcomeFail || r.LastPassRunID != "r1" {
		t.Fatalf("backfilled result: %+v", c.Results)
	}
	var status string
	if err = db.QueryRow(`SELECT status || outcome FROM evidence_runs WHERE id = 'r2'`).Scan(&status); err != nil || status != "fail" {
		t.Fatalf("an old run was rewritten: %q %v", status, err)
	}
	// Seeding is done for a project that already has migrated collections.
	if err = s.EnsureDefaultCollections(ctx, "ws", "p1", "UTC", "en"); err != nil {
		t.Fatal(err)
	}
	if again, _ := s.ListCollections(ctx, "ws", "p1"); len(again) != 2 {
		t.Fatalf("seeded over migrated collections: %d", len(again))
	}
}

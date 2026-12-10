package project

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// snapshotRepo: a branch with a modified, an added, a deleted, a binary and a generated file.
func snapshotRepo(t *testing.T) *diffRepoT {
	t.Helper()
	r := newDiffRepo(t)
	r.write(r.repo, "src/keep.ts", "one\ntwo\nthree\n")
	r.write(r.repo, "src/gone.ts", "a\nb\n")
	r.write(r.repo, "logo.png", "\x89PNG\x00\x01\x02")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "src/keep.ts", "one\nTWO\nthree\n")
	r.write(r.wt, "src/new.ts", "fresh\n")
	r.write(r.wt, "logo.png", "\x89PNG\x00\x01\x02\x03")
	r.write(r.wt, "package-lock.json", lines("lock", 30))
	gitRunT(t, r.wt, "rm", "-q", "src/gone.ts")
	r.commit(r.wt, "task")
	return r
}

// The runner reads with the daemon's own code: same files, flags, blobs, patches and totals as the
// daemon's read of the same clone.
func TestReadDiffSnapshotMatchesTheDaemonsRead(t *testing.T) {
	r := snapshotRepo(t)
	daemon := r.diff(TaskDiffOpts{Mode: DiffFull, Budget: NewDiffBudget()})
	snap, err := ReadDiffSnapshot(t.Context(), r.repo, "task-r", "main", "")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snap.Files, daemon.Files) {
		t.Errorf("files differ:\nsnapshot %+v\ndaemon   %+v", snap.Files, daemon.Files)
	}
	if snap.HeadSHA != daemon.HeadSHA || snap.BaseSHA != daemon.BaseSHA || snap.Commits != daemon.Commits ||
		snap.Added != daemon.Added || snap.Deleted != daemon.Deleted || !snap.HeadAt.Equal(daemon.HeadAt) {
		t.Errorf("snapshot %+v, daemon %+v", snap, daemon)
	}
	served := snap.TaskDiff(TaskDiffOpts{Mode: DiffFull})
	if !reflect.DeepEqual(served.Files, daemon.Files) {
		t.Errorf("served files differ from the daemon's read: %+v", served.Files)
	}
	// Full mode folds the lockfile and the deletion; path mode would show them, so they travel along.
	if snap.Extra["package-lock.json"].Patch == "" || !strings.Contains(snap.Extra["src/gone.ts"].Patch, "-a\n") {
		t.Errorf("extras = %+v", snap.Extra)
	}
	if _, ok := snap.Extra["logo.png"]; ok {
		t.Error("a binary got an extra patch")
	}
}

// The shape a runner reads from: a --no-checkout clone of the folder, the task branch in a worktree of
// it and the default branch only as origin/main.
func TestReadDiffSnapshotFromARunnerMirror(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "a.txt", "a\n")
	r.commit(r.repo, "base")
	mirror := filepath.Join(t.TempDir(), "mirror")
	gitRunT(t, "", "clone", "-q", "--no-checkout", r.repo, mirror)
	wt := filepath.Join(t.TempDir(), "wt")
	gitRunT(t, mirror, "worktree", "add", "-q", "-b", "task-abc", wt, "origin/main")
	r.write(wt, "b.txt", "b\n")
	r.commit(wt, "agent")
	approved := r.head(wt)
	r.write(wt, "c.txt", "c\n")
	r.commit(wt, "after the approval")

	snap, err := ReadDiffSnapshot(t.Context(), mirror, "task-abc", "main", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Files) != 2 || snap.Commits != 2 || snap.HeadSHA != r.head(wt) || snap.DefaultSHA != r.head(r.repo) {
		t.Errorf("snapshot = %+v", snap)
	}
	since, err := ReadDiffSnapshot(t.Context(), mirror, "task-abc", "main", approved)
	if err != nil {
		t.Fatal(err)
	}
	if since.From != approved || len(since.Files) != 1 || since.Files[0].Path != "c.txt" || since.FromRebased {
		t.Errorf("since the approval = %+v", since)
	}
	_, err = ReadDiffSnapshot(t.Context(), mirror, "task-abc", "main", strings.Repeat("e", 40))
	if apperr.Code(err) != "project.errors.snapshot_from_missing" {
		t.Errorf("a commit the mirror lacks = %v", err)
	}
	if _, err := ReadDiffSnapshot(t.Context(), mirror, "task-nope", "main", ""); apperr.Code(err) != "project.errors.branch_not_found" {
		t.Errorf("a missing branch = %v", err)
	}
}

func TestSnapshotServesStatLocksBudgetAndPaths(t *testing.T) {
	big := lines("x", diffHugeFileLines+1)
	snap := DiffSnapshot{
		HeadSHA: strings.Repeat("a", 40), BaseSHA: strings.Repeat("b", 40),
		Files: []TaskDiffFile{
			{Path: "a.ts", Status: "M", Added: 1, Blob: "b1", Patch: "diff --git a/a.ts b/a.ts\n+one\n", ShownLines: 1},
			{Path: "b.ts", Status: "M", Added: 1, Blob: "b2", Patch: "diff --git a/b.ts b/b.ts\n+two\n", ShownLines: 1},
			{Path: "cut.ts", Status: "M", Added: 3000, Blob: "b3", Patch: "diff --git a/cut.ts b/cut.ts\n+x\n", ShownLines: 1, Truncated: true},
			{Path: "huge.ts", Status: "A", Added: len(big), Blob: "b4", Truncated: true, Omitted: OmittedTooLarge},
			{Path: "yarn.lock", Status: "M", Added: 5, Generated: true, Omitted: OmittedGenerated},
			{Path: "img.png", Status: "M", Binary: true, Omitted: OmittedBinary},
		},
		Extra: map[string]SnapshotPatch{"yarn.lock": {Patch: "diff --git a/yarn.lock b/yarn.lock\n+l\n", ShownLines: 1}},
	}

	stat := snap.TaskDiff(TaskDiffOpts{Mode: DiffStat, Locked: map[string]LockedPath{
		"a.ts": {Stage: "tests", BlobSHA: "b1"}, "b.ts": {Stage: "tests", BlobSHA: "old"}}})
	for _, f := range stat.Files {
		if f.Patch != "" || f.Omitted != "" {
			t.Errorf("stat kept a patch: %+v", f)
		}
	}
	if a := stat.Files[0]; !a.Locked || a.LockedChanged || a.LockedStage != "tests" {
		t.Errorf("a lock = %+v", a)
	}
	if b := stat.Files[1]; !b.Locked || !b.LockedChanged {
		t.Errorf("b lock = %+v", b)
	}
	if snap.Files[0].Locked {
		t.Error("serving wrote the lock into the stored snapshot")
	}

	// One budget across two projects: what the first leaves is all the second gets.
	budget := &DiffBudget{Bytes: len(snap.Files[0].Patch), Files: 10}
	full := snap.TaskDiff(TaskDiffOpts{Mode: DiffFull, Budget: budget})
	if full.Files[0].Patch == "" || full.Files[1].Patch != "" || full.Files[1].Omitted != OmittedBudget || !full.Truncated {
		t.Errorf("budget = %+v", full.Files[:2])
	}

	for path, want := range map[string]struct {
		patch   bool
		omitted string
	}{
		"a.ts":      {true, ""},
		"yarn.lock": {true, ""},
		"cut.ts":    {false, OmittedOnMachine},
		"huge.ts":   {false, OmittedOnMachine},
		"img.png":   {false, OmittedBinary},
	} {
		d := snap.TaskDiff(TaskDiffOpts{Mode: DiffPath, Path: path})
		if len(d.Files) != 1 {
			t.Fatalf("%s: files = %+v", path, d.Files)
		}
		if f := d.Files[0]; (f.Patch != "") != want.patch || f.Omitted != want.omitted {
			t.Errorf("%s = %+v, want patch %v omitted %q", path, f, want.patch, want.omitted)
		}
	}
	if d := snap.TaskDiff(TaskDiffOpts{Mode: DiffPath, Path: "nope.ts"}); len(d.Files) != 0 {
		t.Errorf("a path outside the snapshot = %+v", d.Files)
	}
}

func TestFitDiffSnapshotDropsExtrasThenPatches(t *testing.T) {
	snap := DiffSnapshot{
		Files: []TaskDiffFile{
			{Path: "small", Patch: strings.Repeat("s", 100)},
			{Path: "large", Patch: strings.Repeat("l", 4000)},
		},
		Extra: map[string]SnapshotPatch{"g": {Patch: strings.Repeat("g", 4000)}},
	}
	b, ok := FitDiffSnapshot(&snap, 5000)
	if !ok || len(b) > 5000 || len(snap.Extra) != 0 || snap.Files[1].Patch == "" {
		t.Errorf("first cut: ok %v len %d extras %d", ok, len(b), len(snap.Extra))
	}
	b, ok = FitDiffSnapshot(&snap, 1000)
	if !ok || len(b) > 1000 || snap.Files[1].Omitted != OmittedBudget || snap.Files[0].Patch == "" || !snap.Truncated {
		t.Errorf("second cut: ok %v files %+v", ok, snap.Files)
	}
	if _, ok := FitDiffSnapshot(&snap, 10); ok {
		t.Error("a list over the limit fit")
	}
}

func TestDecodeDiffSnapshot(t *testing.T) {
	gz := func(b []byte) *bytes.Buffer {
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		_, _ = zw.Write(b)
		_ = zw.Close()
		return &buf
	}
	raw, _ := json.Marshal(DiffSnapshot{ProjectID: "p1", Branch: " task-r ", HeadSHA: "abc1234"})
	snap, err := DecodeDiffSnapshot(gz(raw))
	if err != nil || snap.ProjectID != "p1" || snap.Branch != "task-r" {
		t.Errorf("decode = %+v, %v", snap, err)
	}
	if _, err := DecodeDiffSnapshot(bytes.NewReader(raw)); apperr.Code(err) != "project.errors.snapshot_bad_upload" {
		t.Errorf("plain JSON = %v", err)
	}
	huge := append([]byte(`{"project_id":"`), bytes.Repeat([]byte("x"), MaxDiffSnapshotBytes)...)
	if _, err := DecodeDiffSnapshot(gz(append(huge, `"}`...))); apperr.Code(err) != "project.errors.snapshot_bad_upload" {
		t.Errorf("an inflated body over the cap = %v", err)
	}
}

func TestShowChangesDefaultsBySaaSModeAndOffDeletesSnapshots(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	t.Setenv(envSaaSMode, "")
	proj, err := store.CreateOnRunner(ctx, "mac-app", "", "rn1", CreateOpts{WorkspaceID: "ws"})
	if err != nil {
		t.Fatal(err)
	}
	if !proj.ShowChanges || !proj.SnapshotsChanges() {
		t.Errorf("self-hosted default = %v", proj.ShowChanges)
	}
	t.Setenv(envSaaSMode, "1")
	if got, _ := store.Get(ctx, proj.ID); got.ShowChanges {
		t.Error("SaaS mode shows a project's changes nobody chose to show")
	}
	on := true
	if got, err := store.Update(ctx, proj.ID, Patch{ShowChanges: &on}); err != nil || !got.ShowChanges {
		t.Fatalf("turn on = %+v, %v", got, err)
	}
	if got, _ := store.Get(ctx, proj.ID); !got.ShowChanges {
		t.Error("a stored choice lost to the SaaS default")
	}

	if _, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1"}, testSnapshot(proj.ID, "")); err != nil {
		t.Fatal(err)
	}
	off := false
	if _, err := store.Update(ctx, proj.ID, Patch{ShowChanges: &off}); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := store.LatestDiffSnapshot(ctx, "t1", proj.ID, ""); ok {
		t.Error("turning it off kept the saved changes")
	}
	if got, _ := store.Get(ctx, proj.ID); got.ShowChanges || got.SnapshotsChanges() {
		t.Error("off did not stick")
	}
}

func testSnapshot(projectID, from string) DiffSnapshot {
	return DiffSnapshot{ProjectID: projectID, Branch: "task-t1", From: from, HeadSHA: strings.Repeat("a", 40),
		BaseSHA: strings.Repeat("b", 40), Files: []TaskDiffFile{{Path: "a.txt", Status: "A", Added: 1, Patch: "+a\n"}}}
}

func TestDiffSnapshotHistoryKeepsEachRangesLatest(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	from := strings.Repeat("c", 40)
	if _, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", CreatedAt: at}, testSnapshot("p1", from)); err != nil {
		t.Fatal(err)
	}
	var last DiffSnapshotMeta
	for i := 1; i <= diffSnapshotHistory+5; i++ {
		snap := testSnapshot("p1", "")
		snap.HeadSHA = fmt.Sprintf("%040x", i)
		m, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", JobID: "j", CreatedAt: at.Add(time.Duration(i) * time.Minute)},
			snap)
		if err != nil {
			t.Fatal(err)
		}
		last = m
	}
	hist, err := store.DiffSnapshotHistory(ctx, "t1", "p1")
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != diffSnapshotHistory+1 {
		t.Errorf("history = %d rows, want %d plus the range's latest", len(hist), diffSnapshotHistory)
	}
	if got, ok, _ := store.LatestDiffSnapshot(ctx, "t1", "p1", ""); !ok || got.ID != last.ID {
		t.Errorf("latest = %+v, want %s", got, last.ID)
	}
	if got, ok, _ := store.LatestDiffSnapshot(ctx, "t1", "p1", from); !ok || got.From != from {
		t.Errorf("the range's only snapshot fell out of the history: %+v %v", got, ok)
	}
	snap, err := store.DiffSnapshotPayload(ctx, last.ID)
	if err != nil || len(snap.Files) != 1 || snap.Files[0].Patch != "+a\n" {
		t.Errorf("payload = %+v, %v", snap, err)
	}

	if _, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t2", CreatedAt: at}, testSnapshot("p1", "")); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteTaskDiffSnapshots(ctx, "t1"); err != nil {
		t.Fatal(err)
	}
	if hist, _ := store.DiffSnapshotHistory(ctx, "t1", "p1"); len(hist) != 0 {
		t.Errorf("the task's teardown left %d", len(hist))
	}
	// t2's project row does not exist, so the prune drops it whatever its age.
	if n, err := store.PruneDiffSnapshots(ctx, at.Add(-time.Hour)); err != nil || n != 1 {
		t.Errorf("prune = %d, %v", n, err)
	}
	if _, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "../x"}, testSnapshot("p1", "")); err == nil {
		t.Error("a bad task id was stored")
	}
	bad := testSnapshot("p1", "")
	bad.HeadSHA = "HEAD"
	if _, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t3"}, bad); err == nil {
		t.Error("a head that is no commit was stored")
	}
}

// Runs that commit nothing send the same commits again: the latest row takes the run's time, job
// and instance instead of piling up copies that would push real history out.
func TestSaveDiffSnapshotSameCommitsTouchesTheLatest(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	from := strings.Repeat("c", 40)

	first, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", JobID: "j1", InstanceID: "i1", CreatedAt: at},
		testSnapshot("p1", ""))
	if err != nil {
		t.Fatal(err)
	}
	ranged, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", JobID: "j1", CreatedAt: at},
		testSnapshot("p1", from))
	if err != nil {
		t.Fatal(err)
	}

	later := at.Add(40 * time.Minute)
	again, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", JobID: "j2", InstanceID: "i2", CreatedAt: later},
		testSnapshot("p1", ""))
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != first.ID || !again.CreatedAt.Equal(later) || again.JobID != "j2" || again.InstanceID != "i2" {
		t.Errorf("same commits = %+v, want row %s moved to j2/i2 at %s", again, first.ID, later)
	}
	got, ok, err := store.LatestDiffSnapshot(ctx, "t1", "p1", "")
	if err != nil || !ok || got.ID != first.ID || !got.CreatedAt.Equal(later) || got.JobID != "j2" || got.InstanceID != "i2" {
		t.Errorf("latest = %+v, %v, %v; want the touched row", got, ok, err)
	}
	if r, _, _ := store.LatestDiffSnapshot(ctx, "t1", "p1", from); r.ID != ranged.ID || !r.CreatedAt.Equal(at) {
		t.Errorf("the range's snapshot = %+v, want it untouched by a whole-branch upload", r)
	}
	if snap, err := store.DiffSnapshotPayload(ctx, first.ID); err != nil || len(snap.Files) != 1 {
		t.Errorf("payload after touch = %+v, %v", snap, err)
	}

	// A new head is a new row; so is a moved base.
	moved := testSnapshot("p1", "")
	moved.HeadSHA = strings.Repeat("d", 40)
	if m, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", CreatedAt: later.Add(time.Minute)}, moved); err != nil || m.ID == first.ID {
		t.Errorf("new head = %+v, %v; want a new row", m, err)
	}
	rebased := moved
	rebased.BaseSHA = strings.Repeat("e", 40)
	if m, err := store.SaveDiffSnapshot(ctx, DiffSnapshotMeta{TaskID: "t1", CreatedAt: later.Add(2 * time.Minute)}, rebased); err != nil || m.ID == first.ID {
		t.Errorf("new base = %+v, %v; want a new row", m, err)
	}
	if hist, _ := store.DiffSnapshotHistory(ctx, "t1", "p1"); len(hist) != 4 {
		t.Errorf("history = %d rows, want 4 (branch x3, range x1)", len(hist))
	}
}

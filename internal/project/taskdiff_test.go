package project

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// diffRepo is a clone with main and a task branch "task-r" checked out in a worktree, the shape the
// daemon's clone has.
type diffRepoT struct {
	t    *testing.T
	repo string
	wt   string
}

func newDiffRepo(t *testing.T) *diffRepoT {
	t.Helper()
	repo := t.TempDir()
	gitRunT(t, repo, "init", "-b", "main")
	return &diffRepoT{t: t, repo: repo}
}

func (r *diffRepoT) write(dir, name, content string) {
	r.t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	writeF(r.t, p, content)
}

func (r *diffRepoT) commit(dir, msg string) {
	r.t.Helper()
	gitRunT(r.t, dir, "add", "-A")
	gitRunT(r.t, dir, "commit", "-q", "-m", msg)
}

func (r *diffRepoT) branch() {
	r.t.Helper()
	r.wt = filepath.Join(r.t.TempDir(), "wt")
	gitRunT(r.t, r.repo, "worktree", "add", "-q", "-b", "task-r", r.wt)
}

func (r *diffRepoT) head(dir string) string {
	return strings.TrimSpace(gitOutT(r.t, dir, "rev-parse", "HEAD"))
}

func (r *diffRepoT) refs() DiffRefs {
	r.t.Helper()
	refs, err := resolveDiffRefs(r.t.Context(), repoGit(r.repo), r.repo, "r", "main")
	if err != nil {
		r.t.Fatalf("refs: %v", err)
	}
	return refs
}

func (r *diffRepoT) diff(opts TaskDiffOpts) TaskDiff {
	r.t.Helper()
	d, err := readTaskDiff(r.t.Context(), repoGit(r.repo), r.repo, r.refs(), opts)
	if err != nil {
		r.t.Fatalf("diff: %v", err)
	}
	return d
}

func fileByPath(t *testing.T, d TaskDiff, p string) TaskDiffFile {
	t.Helper()
	for _, f := range d.Files {
		if f.Path == p {
			return f
		}
	}
	t.Fatalf("no %s in %+v", p, d.Files)
	return TaskDiffFile{}
}

func lines(prefix string, n int) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		fmt.Fprintf(&b, "%s %d\n", prefix, i)
	}
	return b.String()
}

func TestTaskDiffStatusesBlobsAndBinary(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "src/keep.ts", "one\ntwo\nthree\n")
	r.write(r.repo, "src/gone.ts", "a\nb\n")
	r.write(r.repo, "logo.png", "\x89PNG\x00\x01\x02")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "src/keep.ts", "one\nTWO\nthree\n")
	r.write(r.wt, "src/new.ts", "fresh\n")
	r.write(r.wt, "logo.png", "\x89PNG\x00\x01\x02\x03\x04")
	if err := os.Remove(filepath.Join(r.wt, "src/gone.ts")); err != nil {
		t.Fatal(err)
	}
	r.commit(r.wt, "task")

	d := r.diff(TaskDiffOpts{Mode: DiffFull})
	if d.Commits != 1 || d.HeadSHA != r.head(r.wt) || d.HeadAt.IsZero() {
		t.Errorf("commits %d head %s at %v", d.Commits, d.HeadSHA, d.HeadAt)
	}
	if len(d.Files) != 4 {
		t.Fatalf("files = %+v", d.Files)
	}
	keep := fileByPath(t, d, "src/keep.ts")
	if keep.Status != "M" || keep.Added != 1 || keep.Deleted != 1 || keep.Blob == "" || keep.Patch == "" || keep.ShownLines != 2 {
		t.Errorf("keep = %+v", keep)
	}
	if !strings.HasPrefix(keep.Patch, "diff --git a/src/keep.ts b/src/keep.ts\n") || !strings.Contains(keep.Patch, "+TWO\n") {
		t.Errorf("keep patch = %q", keep.Patch)
	}
	if n := fileByPath(t, d, "src/new.ts"); n.Status != "A" || n.Added != 1 || n.Patch == "" {
		t.Errorf("new = %+v", n)
	}
	gone := fileByPath(t, d, "src/gone.ts")
	if gone.Status != "D" || gone.Deleted != 2 || gone.Blob != "" || gone.Patch != "" || gone.Omitted != OmittedDeleted {
		t.Errorf("gone = %+v", gone)
	}
	bin := fileByPath(t, d, "logo.png")
	if !bin.Binary || bin.OldSize != 7 || bin.NewSize != 9 || bin.Patch != "" || bin.Omitted != OmittedBinary {
		t.Errorf("binary = %+v", bin)
	}
	if d.Added != 2 || d.Deleted != 3 {
		t.Errorf("totals +%d -%d", d.Added, d.Deleted)
	}

	stat := r.diff(TaskDiffOpts{Mode: DiffStat})
	for _, f := range stat.Files {
		if f.Patch != "" || f.Omitted != "" {
			t.Errorf("stat mode gave a patch: %+v", f)
		}
	}
}

func TestTaskDiffGeneratedReadsAttributesFromBase(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, ".gitattributes", "gen/** linguist-generated\n")
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "gen/api.ts", "generated\n")
	r.write(r.wt, "web/package-lock.json", "{}\n")
	r.write(r.wt, "dist/app.min.js", "x\n")
	r.write(r.wt, "src/own.ts", "mine\n")
	// The agent marks its own file generated on the task branch: ignored.
	r.write(r.wt, ".gitattributes", "gen/** linguist-generated\nsrc/** linguist-generated=true\n")
	r.commit(r.wt, "task")

	d := r.diff(TaskDiffOpts{Mode: DiffFull})
	for p, want := range map[string]bool{
		"gen/api.ts": true, "web/package-lock.json": true, "dist/app.min.js": true, "src/own.ts": false,
	} {
		f := fileByPath(t, d, p)
		if f.Generated != want {
			t.Errorf("%s generated = %v, want %v", p, f.Generated, want)
		}
		if want && (f.Patch != "" || f.Omitted != OmittedGenerated) {
			t.Errorf("%s: a generated file got a patch in full mode: %+v", p, f)
		}
	}
	// Path mode still returns the generated file's patch.
	one := r.diff(TaskDiffOpts{Mode: DiffPath, Path: "gen/api.ts"})
	if len(one.Files) != 1 || one.Files[0].Patch == "" {
		t.Errorf("path mode = %+v", one.Files)
	}
}

func TestTaskDiffLockedFiles(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "a.spec.ts", "same\n")
	r.write(r.wt, "b.spec.ts", "before\n")
	r.write(r.wt, "c.spec.ts", "back\n")
	r.commit(r.wt, "tests")
	blobA := strings.TrimSpace(gitOutT(t, r.wt, "rev-parse", "HEAD:a.spec.ts"))
	blobB := strings.TrimSpace(gitOutT(t, r.wt, "rev-parse", "HEAD:b.spec.ts"))
	r.write(r.wt, "b.spec.ts", "after\n")
	r.commit(r.wt, "change b")

	d := r.diff(TaskDiffOpts{Mode: DiffStat, Locked: map[string]LockedPath{
		"a.spec.ts": {Stage: "tests", BlobSHA: blobA},
		"b.spec.ts": {Stage: "tests", BlobSHA: blobB},
		"c.spec.ts": {Stage: "tests", BlobSHA: ""},
	}})
	a, b, c := fileByPath(t, d, "a.spec.ts"), fileByPath(t, d, "b.spec.ts"), fileByPath(t, d, "c.spec.ts")
	if !a.Locked || a.LockedStage != "tests" || a.LockedChanged {
		t.Errorf("a = %+v", a)
	}
	if !b.Locked || !b.LockedChanged {
		t.Errorf("b = %+v", b)
	}
	if !c.Locked || !c.LockedChanged {
		t.Errorf("c (deleted by the stage, back again) = %+v", c)
	}
	if f := fileByPath(t, d, "a.spec.ts"); f.Blob != blobA {
		t.Errorf("blob %s, want %s", f.Blob, blobA)
	}
}

func TestCapPatchKeepsWholeHunksAndRecountsTheCutOne(t *testing.T) {
	r := newDiffRepo(t)
	var base strings.Builder
	for i := 1; i <= 200; i++ {
		fmt.Fprintf(&base, "line %d\n", i)
	}
	r.write(r.repo, "f.txt", base.String())
	r.commit(r.repo, "base")
	r.branch()
	// Hunk 1: lines 10-12 changed (6 changed lines). Hunk 2: lines 100-120, every other line changed
	// (so context sits between changes).
	var head strings.Builder
	for i := 1; i <= 200; i++ {
		switch {
		case i >= 10 && i <= 12:
			fmt.Fprintf(&head, "LINE %d\n", i)
		case i >= 100 && i <= 120 && i%2 == 0:
			fmt.Fprintf(&head, "CHANGED %d\n", i)
		default:
			fmt.Fprintf(&head, "line %d\n", i)
		}
	}
	r.write(r.wt, "f.txt", head.String())
	r.commit(r.wt, "task")
	patch := gitOutT(t, r.repo, "diff", "-U3", "--no-color", "main", "task-r", "--", "f.txt")

	out, shown, truncated := capPatch(patch, 6, 1<<20)
	if out == "" || shown != 6 || !truncated || strings.Count(out, "\n@@ ") != 1 {
		t.Fatalf("cap at the first hunk: shown %d truncated %v\n%s", shown, truncated, out)
	}

	out, shown, truncated = capPatch(patch, 12, 1<<20)
	if !truncated || shown == 0 || shown > 12 || strings.Count(out, "\n@@ ") != 2 {
		t.Fatalf("cut second hunk: shown %d truncated %v\n%s", shown, truncated, out)
	}
	applyCheck(t, r.repo, out)

	whole, shownAll, truncAll := capPatch(patch, 1500, 1<<20)
	if truncAll || whole != patch || shownAll != 6+22 {
		t.Errorf("uncapped: truncated %v shown %d", truncAll, shownAll)
	}

	// Byte cap: only the header and the first hunk fit.
	idx := strings.LastIndex(patch, "\n@@ ")
	out, _, truncated = capPatch(patch, 1500, idx+1)
	if !truncated || strings.Count(out, "\n@@ ") != 1 {
		t.Errorf("byte cap kept %d hunks", strings.Count(out, "\n@@ "))
	}
	applyCheck(t, r.repo, out)
}

func TestCapPatchNoNewlineAndCountlessHeaders(t *testing.T) {
	patch := "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3 +3 @@ ctx\n-old\n+new\n\\ No newline at end of file\n"
	out, shown, truncated := capPatch(patch, 10, 1<<20)
	if out != patch || shown != 2 || truncated {
		t.Errorf("countless header: shown %d truncated %v\n%q", shown, truncated, out)
	}

	// A new file cut in the middle: the "\ No newline" line counts toward neither side.
	added := "diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,4 @@\n+a\n+b\n+c\n+d\n\\ No newline at end of file\n"
	out, shown, truncated = capPatch(added, 2, 1<<20)
	if !truncated || shown != 2 || !strings.Contains(out, "@@ -0,0 +1,2 @@\n+a\n+b\n") {
		t.Errorf("cut new file: shown %d\n%s", shown, out)
	}
	if _, oldS, newS, ok := hunkCounts(out); !ok || oldS != 0 || newS != 2 {
		t.Errorf("recount old %d new %d", oldS, newS)
	}
}

// hunkCounts reads the counts of the last @@ header.
func hunkCounts(patch string) (string, int, int, bool) {
	i := strings.LastIndex(patch, "@@ -")
	if i < 0 {
		return "", 0, 0, false
	}
	var a, o, b, n int
	if _, err := fmt.Sscanf(patch[i:], "@@ -%d,%d +%d,%d @@", &a, &o, &b, &n); err != nil {
		return "", 0, 0, false
	}
	return patch[i:], o, n, true
}

func applyCheck(t *testing.T, repo, patch string) {
	t.Helper()
	dir := t.TempDir()
	gitRunT(t, "", "clone", "-q", repo, dir)
	p := filepath.Join(t.TempDir(), "p.diff")
	writeF(t, p, patch)
	cmd := exec.Command("git", "apply", "--check", p)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("git apply --check: %v\n%s\n%s", err, out, patch)
	}
}

func TestTaskDiffBudgetAcrossProjectsAndFileCount(t *testing.T) {
	big := newDiffRepo(t)
	big.write(big.repo, "README", "x\n")
	big.commit(big.repo, "base")
	big.branch()
	for i := 0; i < diffTotalMaxFiles+1; i++ {
		big.write(big.wt, fmt.Sprintf("f/%03d.txt", i), "x\n")
	}
	big.commit(big.wt, "many")

	budget := NewDiffBudget()
	d := big.diff(TaskDiffOpts{Mode: DiffFull, Budget: budget})
	last := d.Files[len(d.Files)-1]
	if !d.Truncated || last.Omitted != OmittedBudget || !last.Truncated || last.Patch != "" {
		t.Errorf("301st file = %+v (project truncated %v)", last, d.Truncated)
	}
	if d.Files[0].Patch == "" || len(d.Files) != diffTotalMaxFiles+1 {
		t.Errorf("first file has no patch or files dropped: %d", len(d.Files))
	}

	// The second project of the response starts with nothing left.
	other := newDiffRepo(t)
	other.write(other.repo, "README", "x\n")
	other.commit(other.repo, "base")
	other.branch()
	other.write(other.wt, "a.txt", "a\n")
	other.commit(other.wt, "a")
	d2 := other.diff(TaskDiffOpts{Mode: DiffFull, Budget: budget})
	if !d2.Truncated || d2.Files[0].Omitted != OmittedBudget {
		t.Errorf("second project = %+v", d2.Files)
	}

	// Bytes: a budget smaller than the patch drops it, a later small file still fits.
	tiny := &DiffBudget{Bytes: 200, Files: 10}
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "a-big.txt", lines("big", 50))
	r.write(r.wt, "b-small.txt", "s\n")
	r.commit(r.wt, "files")
	d3 := r.diff(TaskDiffOpts{Mode: DiffFull, Budget: tiny})
	if f := fileByPath(t, d3, "a-big.txt"); f.Omitted != OmittedBudget {
		t.Errorf("big = %+v", f)
	}
	if f := fileByPath(t, d3, "b-small.txt"); f.Patch == "" {
		t.Errorf("small = %+v", f)
	}
}

func TestTaskDiffPerFileCapAndHugeFile(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "long.txt", lines("l", diffFileMaxLines+10))
	r.write(r.wt, "huge.txt", lines("h", diffHugeFileLines+1))
	r.commit(r.wt, "files")
	d := r.diff(TaskDiffOpts{Mode: DiffFull})
	long := fileByPath(t, d, "long.txt")
	if !long.Truncated || long.ShownLines != diffFileMaxLines || long.Patch == "" || long.Omitted != "" {
		t.Errorf("long = shown %d truncated %v omitted %q", long.ShownLines, long.Truncated, long.Omitted)
	}
	huge := fileByPath(t, d, "huge.txt")
	if huge.Omitted != OmittedTooLarge || huge.Patch != "" {
		t.Errorf("huge = omitted %q", huge.Omitted)
	}
	if d.Truncated {
		t.Error("per-file caps marked the project as over the total budget")
	}
	whole := r.diff(TaskDiffOpts{Mode: DiffPath, Path: "long.txt"})
	if len(whole.Files) != 1 || whole.Files[0].ShownLines != diffFileMaxLines+10 || whole.Files[0].Truncated {
		t.Errorf("path mode = %+v", whole.Files)
	}
	if miss := r.diff(TaskDiffOpts{Mode: DiffPath, Path: "README"}); len(miss.Files) != 0 {
		t.Errorf("a path outside the range = %+v", miss.Files)
	}
}

func TestSplitPatchAndFallback(t *testing.T) {
	raw := "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+diff --git a/b b/b\n" +
		"diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-y\n+z\n"
	chunks := splitPatch(raw)
	if len(chunks) != 2 || !strings.HasSuffix(chunks[0], "+diff --git a/b b/b\n") || !strings.HasPrefix(chunks[1], "diff --git a/b b/b\n") {
		t.Fatalf("chunks = %q", chunks)
	}
	if !pairs(chunks, []string{"a", "b"}) {
		t.Error("in-order chunks did not pair")
	}
	if pairs(chunks, []string{"b", "a"}) || pairs(chunks, []string{"a"}) {
		t.Error("mismatched chunks paired")
	}

	// diffPatches falls back to one diff per path when the split does not pair (here: a path given
	// twice, which git answers once).
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "a.txt", "a\n")
	r.write(r.wt, "b.txt", "b\n")
	r.commit(r.wt, "two")
	refs := r.refs()
	g := ctxGit{ctx: t.Context(), g: repoGit(r.repo)}
	got, err := diffPatches(g, r.repo, refs.Base, refs.Head, []string{"a.txt", "a.txt", "b.txt"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got["a.txt"], "+a\n") || !strings.Contains(got["b.txt"], "+b\n") {
		t.Errorf("fallback = %q", got)
	}
}

func TestTaskDiffRefsErrors(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	_, err := resolveDiffRefs(t.Context(), repoGit(r.repo), r.repo, "r", "main")
	if apperr.Code(err) != "project.errors.branch_not_found" {
		t.Errorf("missing branch: %v", err)
	}
	r.branch()
	_, err = resolveDiffRefs(t.Context(), repoGit(r.repo), r.repo, "r", "develop")
	if apperr.Code(err) != "project.errors.no_default_commit" {
		t.Errorf("no default branch: %v", err)
	}

	store := newTestStore(t)
	onRunner, err := store.CreateOnRunner(t.Context(), "remote-only", "", "r1", CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.TaskDiffRefs(t.Context(), onRunner.ID, "r"); !errors.Is(err, ErrCodeOnRunner) {
		t.Errorf("code on runner: %v", err)
	}
	if _, err := store.TaskDiff(t.Context(), onRunner.ID, "r", DiffRefs{}, TaskDiffOpts{}); !errors.Is(err, ErrCodeOnRunner) {
		t.Errorf("code on runner (diff): %v", err)
	}
}

func TestTaskDiffFrom(t *testing.T) {
	r := newDiffRepo(t)
	r.write(r.repo, "README", "x\n")
	r.commit(r.repo, "base")
	r.branch()
	r.write(r.wt, "a.txt", "a\n")
	r.commit(r.wt, "a")
	approved := r.head(r.wt)
	r.write(r.wt, "b.txt", "b\n")
	r.commit(r.wt, "b")

	d := r.diff(TaskDiffOpts{Mode: DiffFull, From: approved})
	if len(d.Files) != 1 || d.Files[0].Path != "b.txt" || d.FromSHA != approved || d.FromRebased || d.Commits != 2 {
		t.Errorf("from = %+v rebased %v commits %d", d.Files, d.FromRebased, d.Commits)
	}
	if same := r.diff(TaskDiffOpts{Mode: DiffFull, From: r.head(r.wt)}); len(same.Files) != 0 {
		t.Errorf("from == head = %+v", same.Files)
	}

	// main moves and the task branch is rebased onto it: the approved commit's merge base differs.
	r.write(r.repo, "main.txt", "upstream\n")
	r.commit(r.repo, "upstream")
	gitRunT(t, r.wt, "rebase", "-q", "main")
	rebased := r.diff(TaskDiffOpts{Mode: DiffFull, From: approved})
	if !rebased.FromRebased {
		t.Error("a rebased branch was not reported")
	}
}

func TestParseNumstatRawKeepsBinary(t *testing.T) {
	recs := parseNumstatRaw("1\t2\ta.ts\x00-\t-\tlogo.png\x00")
	if len(recs) != 2 || recs[0].Binary || !recs[1].Binary || recs[1].Added != 0 {
		t.Errorf("recs = %+v", recs)
	}
}

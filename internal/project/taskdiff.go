package project

import (
	"context"
	"math"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// What the Cambios tab of a task reads: the task branch against its merge base with the default
// branch, from the project's clone in the daemon (never from a worktree's agent-writable .git).

type TaskDiffMode int

const (
	DiffStat TaskDiffMode = iota // counters, flags and blobs; no patches
	DiffFull                     // patches within the caps
	DiffPath                     // one file, only the total cap
)

const (
	diffFileMaxLines  = 1500
	diffFileMaxBytes  = 256 << 10
	diffTotalMaxBytes = 1 << 20
	diffTotalMaxFiles = 300
	diffHugeFileLines = 20000
	// Paths per git call, so a branch that touches thousands of files stays under ARG_MAX.
	diffPathsPerCall = 200
)

// Why a file has no patch in a full response.
const (
	OmittedBinary    = "binary"
	OmittedGenerated = "generated"
	OmittedDeleted   = "deleted"
	OmittedTooLarge  = "too_large"
	OmittedBudget    = "budget"
)

// ErrCodeOnRunner: the project's code lives only on a runner's machine, so the daemon has no clone
// to read a diff from. Returned with the project's name; match it with errors.Is.
var ErrCodeOnRunner = apperr.Precondition("project.errors.runner_code_on_runner", "name", "")

type TaskDiffOpts struct {
	Mode TaskDiffMode
	// Optional commit (full or abbreviated SHA) to diff from instead of the merge base. The caller
	// checks it exists (CommitExists).
	From string
	Path string // DiffPath only
	// path -> lock, from task_locked_files (the API fills it).
	Locked map[string]LockedPath
	// Shared patch budget across the projects of one response (bytes / files left). Nil gets a
	// fresh one.
	Budget *DiffBudget
}

type LockedPath struct{ Stage, BlobSHA string }

type DiffBudget struct{ Bytes, Files int }

// NewDiffBudget is the total budget of one full response.
func NewDiffBudget() *DiffBudget {
	return &DiffBudget{Bytes: diffTotalMaxBytes, Files: diffTotalMaxFiles}
}

type TaskDiffFile struct {
	Path          string `json:"path"`
	Status        string `json:"status"` // "A" | "M" | "D" | "T" (type change)
	Added         int    `json:"added"`
	Deleted       int    `json:"deleted"`
	Blob          string `json:"blob"` // blob at head, "" when deleted; the client's "Visto" key
	Binary        bool   `json:"binary"`
	OldSize       int64  `json:"old_size"`
	NewSize       int64  `json:"new_size"`
	Generated     bool   `json:"generated"`
	Locked        bool   `json:"locked"`
	LockedStage   string `json:"locked_stage,omitempty"`
	LockedChanged bool   `json:"locked_changed"`
	Truncated     bool   `json:"truncated"`
	// Why there is no patch: "" (there is one, or stat mode), "binary", "generated", "deleted",
	// "too_large", "budget".
	Omitted    string `json:"omitted,omitempty"`
	ShownLines int    `json:"shown_lines"`
	Patch      string `json:"patch,omitempty"`
}

type TaskDiff struct {
	BaseBranch     string
	BaseSHA        string
	HeadSHA        string
	HeadAt         time.Time
	FromSHA        string
	FromRebased    bool
	Commits        int
	Added, Deleted int
	// Some file lost its patch to the total budget.
	Truncated bool
	Files     []TaskDiffFile
}

// DiffRefs is what the ETag and the cache key need: the task branch's head, the default branch's
// commit and their merge base, all full SHAs.
type DiffRefs struct{ Head, Default, Base string }

// TaskDiffRefs resolves head, default commit and merge base only (three cheap git calls).
func (s *Store) TaskDiffRefs(ctx context.Context, projectID, rootTaskID string) (DiffRefs, error) {
	proj, g, err := s.diffRepo(ctx, projectID, rootTaskID)
	if err != nil {
		return DiffRefs{}, err
	}
	return resolveDiffRefs(ctx, g.g, proj.Path, rootTaskID, proj.DefaultBranch)
}

// TaskDiff reads the range refs names; refs come from TaskDiffRefs so the content matches the
// ETag the caller computed.
func (s *Store) TaskDiff(ctx context.Context, projectID, rootTaskID string, refs DiffRefs, opts TaskDiffOpts) (TaskDiff, error) {
	proj, g, err := s.diffRepo(ctx, projectID, rootTaskID)
	if err != nil {
		return TaskDiff{}, err
	}
	d, err := readTaskDiff(ctx, g.g, proj.Path, refs, opts)
	if err != nil {
		return TaskDiff{}, err
	}
	d.BaseBranch = proj.DefaultBranch
	return d, nil
}

// CommitExists reports whether commit names a commit in the project's clone.
func (s *Store) CommitExists(ctx context.Context, projectID, commit string) bool {
	if !commitish(commit) {
		return false
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil || proj.checkout() != nil {
		return false
	}
	g := ctxGit{ctx: ctx, g: repoGit(proj.Path)}
	_, err = g.Output(proj.Path, "cat-file", "-e", commit+"^{commit}")
	return err == nil
}

// RepoMergeBase is the merge base of a and b in the project's clone; "" on error.
func (s *Store) RepoMergeBase(ctx context.Context, projectID, a, b string) string {
	if !commitish(a) || !commitish(b) {
		return ""
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil || proj.checkout() != nil {
		return ""
	}
	g := ctxGit{ctx: ctx, g: repoGit(proj.Path)}
	out, err := g.Output(proj.Path, "merge-base", a, b)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func (s *Store) diffRepo(ctx context.Context, projectID, rootTaskID string) (*Project, ctxGit, error) {
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return nil, ctxGit{}, err
	}
	if proj.CodeOnRunner() {
		return nil, ctxGit{}, apperr.Precondition("project.errors.runner_code_on_runner", "name", proj.Name)
	}
	if err := validateTaskID(rootTaskID); err != nil {
		return nil, ctxGit{}, err
	}
	if err := proj.checkout(); err != nil {
		return nil, ctxGit{}, err
	}
	return proj, ctxGit{ctx: ctx, g: repoGit(proj.Path)}, nil
}

// diffExec runs one git command and returns its raw output. The daemon's clone and a runner's
// mirror both read diffs through localGitExec (repoGit), so the hardened config and the output
// format are the same on both sides.
type diffExec interface {
	OutputContext(ctx context.Context, dir string, args ...string) (string, error)
}

// ctxGit binds an executor to a deadline: every git call of the diff endpoint is bounded.
type ctxGit struct {
	ctx context.Context
	g   diffExec
}

func (c ctxGit) Output(dir string, args ...string) (string, error) {
	return c.g.OutputContext(c.ctx, dir, args...)
}

func resolveDiffRefs(ctx context.Context, exec diffExec, dir, rootTaskID, defaultBranch string) (DiffRefs, error) {
	return resolveBranchRefs(ctx, exec, dir, taskBranchName(rootTaskID), defaultBranch)
}

// resolveBranchRefs is resolveDiffRefs for a branch named by the caller: a runner reads the branch
// its job names.
func resolveBranchRefs(ctx context.Context, exec diffExec, dir, branch, defaultBranch string) (DiffRefs, error) {
	g := ctxGit{ctx: ctx, g: exec}
	out, err := g.Output(dir, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
	head := strings.TrimSpace(out)
	if err != nil || head == "" {
		return DiffRefs{}, apperr.NotFound("project.errors.branch_not_found", "branch", branch)
	}
	def := defaultCommit(g, dir, defaultBranch)
	if def == "" {
		return DiffRefs{}, apperr.Precondition("project.errors.no_default_commit", "project", defaultBranch)
	}
	mb, err := g.Output(dir, "merge-base", def, head)
	if err != nil {
		return DiffRefs{}, err
	}
	return DiffRefs{Head: head, Default: def, Base: strings.TrimSpace(mb)}, nil
}

func readTaskDiff(ctx context.Context, exec diffExec, dir string, refs DiffRefs, opts TaskDiffOpts) (TaskDiff, error) {
	g := ctxGit{ctx: ctx, g: exec}
	if !commitish(refs.Head) || !commitish(refs.Base) || refs.Default != "" && !commitish(refs.Default) ||
		opts.From != "" && !commitish(opts.From) {
		return TaskDiff{}, apperr.Invalid("project.errors.bad_commit")
	}
	d := TaskDiff{BaseSHA: refs.Base, HeadSHA: refs.Head, Files: []TaskDiffFile{}}
	left := refs.Base
	if opts.From != "" {
		left = opts.From
		d.FromSHA = opts.From
		d.FromRebased = fromRebased(g, dir, opts.From, refs)
	}
	if opts.Mode == DiffPath {
		return readOnePath(g, dir, left, refs.Head, opts, d)
	}
	if err := readHeadFacts(g, dir, refs, &d); err != nil {
		return TaskDiff{}, err
	}
	if strings.HasPrefix(refs.Head, left) || strings.HasPrefix(left, refs.Head) {
		return d, nil
	}
	files, err := readFileStats(g, dir, left, refs, opts.Locked)
	if err != nil {
		return TaskDiff{}, err
	}
	for i := range files {
		d.Added += files[i].Added
		d.Deleted += files[i].Deleted
	}
	d.Files = files
	if opts.Mode == DiffFull {
		if err := fillPatches(g, dir, left, refs.Head, &d, opts.Budget); err != nil {
			return TaskDiff{}, err
		}
	}
	return d, nil
}

// fromRebased tells whether the branch moved onto a new base since the approval at from: their
// merge bases with the default branch differ.
func fromRebased(g ctxGit, dir, from string, refs DiffRefs) bool {
	if refs.Default == "" {
		return false
	}
	fromBase, err := g.Output(dir, "merge-base", from, refs.Default)
	return err != nil || strings.TrimSpace(fromBase) != refs.Base
}

// readHeadFacts fills the commit count of the branch and the time of its head commit.
func readHeadFacts(g ctxGit, dir string, refs DiffRefs, d *TaskDiff) error {
	out, err := g.Output(dir, "rev-list", "--count", refs.Base+".."+refs.Head)
	if err != nil {
		return err
	}
	if n, err := strconv.Atoi(strings.TrimSpace(out)); err == nil {
		d.Commits = n
	}
	// The time is decoration: a failure leaves it zero and the tab prints no date.
	if out, err := g.Output(dir, "show", "-s", "--format=%cI", refs.Head); err == nil {
		if at, err := time.Parse(time.RFC3339, strings.TrimSpace(out)); err == nil {
			d.HeadAt = at.UTC()
		}
	}
	return nil
}

// readFileStats lists the files changed from left to head with their counts, status, blob,
// binary sizes, generated mark and lock.
func readFileStats(g ctxGit, dir, left string, refs DiffRefs, locked map[string]LockedPath) ([]TaskDiffFile, error) {
	raw, err := g.Output(dir, "diff", "--numstat", "-z", "--no-renames", left, refs.Head, "--")
	if err != nil {
		return nil, err
	}
	recs := parseNumstatRaw(raw)
	if len(recs) == 0 {
		return []TaskDiffFile{}, nil
	}
	ns, err := g.Output(dir, "diff", "--name-status", "-z", "--no-renames", left, refs.Head, "--")
	if err != nil {
		return nil, err
	}
	status := parseNameStatus(ns)
	paths := make([]string, 0, len(recs))
	var binPaths []string
	for _, r := range recs {
		paths = append(paths, r.Path)
		if r.Binary {
			binPaths = append(binPaths, r.Path)
		}
	}
	headTree, err := lsTreeSizes(g, dir, refs.Head, paths)
	if err != nil {
		return nil, err
	}
	leftTree := map[string]treeEntry{}
	if len(binPaths) > 0 {
		if leftTree, err = lsTreeSizes(g, dir, left, binPaths); err != nil {
			return nil, err
		}
	}
	generated := generatedPaths(g, dir, refs.Base, paths)
	files := make([]TaskDiffFile, 0, len(recs))
	for _, r := range recs {
		f := TaskDiffFile{Path: r.Path, Added: r.Added, Deleted: r.Deleted, Binary: r.Binary, Status: status[r.Path]}
		if f.Status == "" {
			f.Status = "M"
		}
		head := headTree[r.Path]
		f.Blob = head.blob
		if r.Binary {
			f.NewSize, f.OldSize = head.size, leftTree[r.Path].size
		}
		f.Generated = generated[r.Path]
		if lock, ok := locked[r.Path]; ok {
			f.Locked, f.LockedStage, f.LockedChanged = true, lock.Stage, f.Blob != lock.BlobSHA
		}
		files = append(files, f)
	}
	return files, nil
}

// readOnePath answers "Cargar este archivo": the file's whole patch, with the total cap only. A
// path outside the range comes back with no files, which the API turns into a 404.
func readOnePath(g ctxGit, dir, left, head string, opts TaskDiffOpts, d TaskDiff) (TaskDiff, error) {
	if opts.Path == "" {
		return d, nil
	}
	raw, err := g.Output(dir, "--literal-pathspecs", "diff", "--numstat", "-z", "--no-renames", left, head, "--", opts.Path)
	if err != nil {
		return TaskDiff{}, err
	}
	var rec *numstatRec
	for _, r := range parseNumstatRaw(raw) {
		if r.Path == opts.Path {
			rec = &r
			break
		}
	}
	if rec == nil {
		return d, nil
	}
	ns, err := g.Output(dir, "--literal-pathspecs", "diff", "--name-status", "-z", "--no-renames", left, head, "--", opts.Path)
	if err != nil {
		return TaskDiff{}, err
	}
	f := TaskDiffFile{Path: rec.Path, Added: rec.Added, Deleted: rec.Deleted, Binary: rec.Binary, Status: parseNameStatus(ns)[rec.Path]}
	if f.Status == "" {
		f.Status = "M"
	}
	d.Added, d.Deleted = f.Added, f.Deleted
	if f.Binary {
		f.Omitted = OmittedBinary
		d.Files = []TaskDiffFile{f}
		return d, nil
	}
	patches, err := diffPatches(g, dir, left, head, []string{f.Path})
	if err != nil {
		return TaskDiff{}, err
	}
	out, shown, truncated := capPatch(patches[f.Path], math.MaxInt, diffTotalMaxBytes)
	f.Patch, f.ShownLines, f.Truncated = out, shown, truncated
	if truncated {
		d.Truncated = true
	}
	d.Files = []TaskDiffFile{f}
	return d, nil
}

// fillPatches gives each file its capped patch, walking files in numstat order against the
// response's shared budget. Files are always listed; only patches are dropped.
func fillPatches(g ctxGit, dir, left, head string, d *TaskDiff, budget *DiffBudget) error {
	if budget == nil {
		budget = NewDiffBudget()
	}
	var want []int
	for i := range d.Files {
		if markOmitted(&d.Files[i]) {
			continue
		}
		want = append(want, i)
	}
	for start := 0; start < len(want); start += diffPathsPerCall {
		chunk := want[start:min(start+diffPathsPerCall, len(want))]
		if err := fillChunk(g, dir, left, head, d, chunk, budget); err != nil {
			return err
		}
	}
	return nil
}

// markOmitted sets why a file gets no patch in full mode and reports whether it got a reason.
func markOmitted(f *TaskDiffFile) bool {
	switch {
	case f.Binary:
		f.Omitted = OmittedBinary
	case f.Generated:
		f.Omitted = OmittedGenerated
	case f.Status == "D" && f.Added == 0:
		f.Omitted = OmittedDeleted
	case f.Added+f.Deleted > diffHugeFileLines:
		f.Omitted = OmittedTooLarge
		f.Truncated = true
	default:
		return false
	}
	return true
}

// fillChunk reads the patches of the files at the indexes in chunk with one git diff and keeps
// each while the budget lasts.
func fillChunk(g ctxGit, dir, left, head string, d *TaskDiff, chunk []int, budget *DiffBudget) error {
	if budget.Bytes <= 0 || budget.Files <= 0 {
		for _, i := range chunk {
			dropToBudget(d, i)
		}
		return nil
	}
	paths := make([]string, 0, len(chunk))
	for _, i := range chunk {
		paths = append(paths, d.Files[i].Path)
	}
	patches, err := diffPatches(g, dir, left, head, paths)
	if err != nil {
		return err
	}
	for _, i := range chunk {
		f := &d.Files[i]
		out, shown, truncated := capPatch(patches[f.Path], diffFileMaxLines, diffFileMaxBytes)
		if budget.Files <= 0 || len(out) > budget.Bytes {
			dropToBudget(d, i)
			continue
		}
		budget.Files--
		budget.Bytes -= len(out)
		f.Patch, f.ShownLines, f.Truncated = out, shown, truncated
	}
	return nil
}

func dropToBudget(d *TaskDiff, i int) {
	f := &d.Files[i]
	f.Patch, f.ShownLines = "", 0
	f.Truncated = true
	f.Omitted = OmittedBudget
	d.Truncated = true
}

// diffPatches runs one diff for paths and splits it per file. A file's chunk starts at a line
// beginning "diff --git "; content lines always start with ' ', '+', '-' or '\', so the split is
// exact. When the chunks do not pair with the paths in order, it falls back to one diff per path.
func diffPatches(g ctxGit, dir, left, head string, paths []string) (map[string]string, error) {
	out := make(map[string]string, len(paths))
	if len(paths) == 0 {
		return out, nil
	}
	raw, err := g.Output(dir, diffArgs(left, head, paths)...)
	if err != nil {
		return nil, err
	}
	chunks := splitPatch(raw)
	if pairs(chunks, paths) {
		for i, p := range paths {
			out[p] = chunks[i]
		}
		return out, nil
	}
	for _, p := range paths {
		one, err := g.Output(dir, diffArgs(left, head, []string{p})...)
		if err != nil {
			return nil, err
		}
		out[p] = one
	}
	return out, nil
}

func diffArgs(left, head string, paths []string) []string {
	args := make([]string, 0, 14+len(paths))
	args = append(args, "--literal-pathspecs", "diff", "-U3", "--no-renames", "--no-color", "--no-ext-diff",
		"--no-textconv", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", "--diff-algorithm=myers",
		left, head, "--")
	return append(args, paths...)
}

func splitPatch(raw string) []string {
	if raw == "" {
		return nil
	}
	var chunks []string
	start := -1
	for i := 0; i < len(raw); {
		end := strings.IndexByte(raw[i:], '\n')
		next := len(raw)
		if end >= 0 {
			next = i + end + 1
		}
		if strings.HasPrefix(raw[i:], "diff --git ") {
			if start >= 0 {
				chunks = append(chunks, raw[start:i])
			}
			start = i
		}
		i = next
	}
	if start >= 0 {
		chunks = append(chunks, raw[start:])
	}
	return chunks
}

// Each chunk must name its path in the header. A quoted header (a path with special characters)
// is accepted on order alone.
func pairs(chunks, paths []string) bool {
	if len(chunks) != len(paths) {
		return false
	}
	for i, p := range paths {
		c := chunks[i]
		if strings.HasPrefix(c, `diff --git "`) {
			continue
		}
		if !strings.HasPrefix(c, "diff --git a/"+p+" b/"+p+"\n") {
			return false
		}
	}
	return true
}

// capPatch keeps a file patch within maxLines changed lines and maxBytes: the header lines stay,
// whole hunks stay while they fit, and the hunk that crosses a cap is cut with its @@ header
// rewritten to the counts of the lines kept. "\ No newline at end of file" counts toward neither
// side. shown is the number of changed lines kept.
func capPatch(patch string, maxLines, maxBytes int) (out string, shown int, truncated bool) {
	if patch == "" {
		return "", 0, false
	}
	lines := strings.Split(strings.TrimSuffix(patch, "\n"), "\n")
	headN := slices.IndexFunc(lines, isHunkHeader)
	if headN < 0 {
		headN = len(lines)
	}
	head := lines[:headN]
	total := countChanges(lines[headN:])
	size := linesBytes(head)
	if size > maxBytes {
		return "", 0, total > 0
	}
	var b strings.Builder
	writeLines(&b, head)
	for _, h := range splitHunks(lines[headN:]) {
		if shown+h.changes <= maxLines && size+h.bytes <= maxBytes {
			writeLines(&b, []string{h.header})
			writeLines(&b, h.body)
			size += h.bytes
			shown += h.changes
			continue
		}
		// This hunk crosses a cap: keep its lines while they fit, then stop.
		header, kept := cutHunk(h, maxLines-shown, maxBytes-size)
		if len(kept) > 0 {
			writeLines(&b, []string{header})
			writeLines(&b, kept)
			shown += countChanges(kept)
		}
		return b.String(), shown, true
	}
	return b.String(), shown, shown < total
}

type patchHunk struct {
	header  string
	body    []string
	bytes   int // header and body, newlines included
	changes int
}

func isHunkHeader(l string) bool { return strings.HasPrefix(l, "@@") }

func splitHunks(lines []string) []patchHunk {
	var out []patchHunk
	for i := 0; i < len(lines); {
		h := patchHunk{header: lines[i]}
		i++
		start := i
		for i < len(lines) && !isHunkHeader(lines[i]) {
			i++
		}
		h.body = lines[start:i]
		h.bytes = len(h.header) + 1 + linesBytes(h.body)
		h.changes = countChanges(h.body)
		out = append(out, h)
	}
	return out
}

// cutHunk keeps the head of a hunk within lineRoom changed lines and byteRoom bytes, header
// included, and rewrites the header to the counts kept. No kept change means nothing to keep.
func cutHunk(h patchHunk, lineRoom, byteRoom int) (header string, kept []string) {
	oldStart, newStart, ctx, ok := parseHunkHeader(h.header)
	if !ok {
		return "", nil
	}
	// The rewritten header is at most as long as the original plus a few digits.
	kept = keepWithin(h.body, lineRoom, byteRoom-len(h.header)-16)
	if len(kept) < len(h.body) {
		kept = endOnContext(kept)
	}
	if countChanges(kept) == 0 {
		return "", nil
	}
	o, n := hunkSides(kept)
	header = "@@ -" + strconv.Itoa(oldStart) + "," + strconv.Itoa(o) +
		" +" + strconv.Itoa(newStart) + "," + strconv.Itoa(n) + " @@" + ctx
	return header, kept
}

func keepWithin(body []string, lineRoom, byteRoom int) []string {
	used, changes := 0, 0
	for i, l := range body {
		ch := isChange(l)
		if ch && changes >= lineRoom || used+len(l) >= byteRoom {
			return body[:i]
		}
		used += len(l) + 1
		if ch {
			changes++
		}
	}
	return body
}

// git apply reads a hunk with no trailing context as one that ends the file, so when a cut falls
// right after a change, the hunk ends at the last context line that follows a change.
func endOnContext(kept []string) []string {
	if len(kept) == 0 || !isChange(kept[len(kept)-1]) {
		return kept
	}
	for j := len(kept) - 2; j > 0; j-- {
		if strings.HasPrefix(kept[j], " ") && slices.ContainsFunc(kept[:j], isChange) {
			return kept[:j+1]
		}
	}
	return kept
}

// hunkSides counts the old and new lines of a hunk body; "\ No newline" counts toward neither.
func hunkSides(body []string) (o, n int) {
	for _, l := range body {
		if l == "" || l[0] != '+' && l[0] != '\\' {
			o++
		}
		if l == "" || l[0] != '-' && l[0] != '\\' {
			n++
		}
	}
	return o, n
}

func countChanges(lines []string) int {
	n := 0
	for _, l := range lines {
		if isChange(l) {
			n++
		}
	}
	return n
}

func linesBytes(lines []string) int {
	n := 0
	for _, l := range lines {
		n += len(l) + 1
	}
	return n
}

func writeLines(b *strings.Builder, lines []string) {
	for _, l := range lines {
		b.WriteString(l)
		b.WriteByte('\n')
	}
}

func isChange(l string) bool { return l != "" && (l[0] == '+' || l[0] == '-') }

// "@@ -a[,o] +b[,n] @@ ctx": the starts and the trailing context text.
func parseHunkHeader(h string) (oldStart, newStart int, ctx string, ok bool) {
	rest, found := strings.CutPrefix(h, "@@ -")
	if !found {
		return 0, 0, "", false
	}
	oldPart, rest, found := strings.Cut(rest, " +")
	if !found {
		return 0, 0, "", false
	}
	newPart, ctx, found := strings.Cut(rest, " @@")
	if !found {
		return 0, 0, "", false
	}
	a, _, _ := strings.Cut(oldPart, ",")
	c, _, _ := strings.Cut(newPart, ",")
	var err error
	if oldStart, err = strconv.Atoi(a); err != nil {
		return 0, 0, "", false
	}
	if newStart, err = strconv.Atoi(c); err != nil {
		return 0, 0, "", false
	}
	return oldStart, newStart, ctx, true
}

// parseNameStatus reads `git diff --name-status -z --no-renames`: "<status>\0<path>\0" pairs.
func parseNameStatus(raw string) map[string]string {
	out := map[string]string{}
	parts := strings.Split(raw, "\x00")
	for i := 0; i+1 < len(parts); i += 2 {
		st, p := parts[i], parts[i+1]
		if st == "" || p == "" {
			continue
		}
		out[p] = st[:1]
	}
	return out
}

type treeEntry struct {
	blob string
	size int64
}

// lsTreeSizes reads blob and size of each path at commit (`ls-tree -r -l -z --full-tree`).
func lsTreeSizes(g ctxGit, dir, commit string, paths []string) (map[string]treeEntry, error) {
	out := map[string]treeEntry{}
	for start := 0; start < len(paths); start += diffPathsPerCall {
		chunk := paths[start:min(start+diffPathsPerCall, len(paths))]
		args := append([]string{"--literal-pathspecs", "ls-tree", "-r", "-l", "-z", "--full-tree", commit, "--"}, chunk...)
		raw, err := g.Output(dir, args...)
		if err != nil {
			return nil, err
		}
		for _, entry := range strings.Split(raw, "\x00") {
			// "<mode> <type> <sha> <size>\t<path>"
			meta, p, ok := strings.Cut(entry, "\t")
			if !ok {
				continue
			}
			fields := strings.Fields(meta)
			if len(fields) != 4 || fields[1] != "blob" {
				continue
			}
			e := treeEntry{blob: fields[2]}
			// A submodule entry reads "-" for its size.
			if size, err := strconv.ParseInt(fields[3], 10, 64); err == nil {
				e.size = size
			}
			out[p] = e
		}
	}
	return out, nil
}

// Lockfiles and minified bundles nobody reads in a review.
var generatedNames = map[string]bool{
	"package-lock.json": true, "npm-shrinkwrap.json": true, "yarn.lock": true, "pnpm-lock.yaml": true,
	"bun.lock": true, "go.sum": true, "Cargo.lock": true, "poetry.lock": true, "uv.lock": true,
	"Pipfile.lock": true, "Gemfile.lock": true, "composer.lock": true,
}

func generatedByName(p string) bool {
	base := path.Base(p)
	return generatedNames[base] || strings.HasSuffix(base, ".min.js") || strings.HasSuffix(base, ".min.css")
}

// generatedPaths marks a file generated by name or by linguist-generated in the .gitattributes of
// base (the default branch's side), never of head: an agent could otherwise fold its own source
// files away from the reviewer. check-attr --source needs git >= 2.40; an older git falls back to
// the names alone.
func generatedPaths(g ctxGit, dir, base string, paths []string) map[string]bool {
	out := map[string]bool{}
	for _, p := range paths {
		if generatedByName(p) {
			out[p] = true
		}
	}
	for start := 0; start < len(paths); start += diffPathsPerCall {
		chunk := paths[start:min(start+diffPathsPerCall, len(paths))]
		args := append([]string{"check-attr", "-z", "--source=" + base, "linguist-generated", "--"}, chunk...)
		raw, err := g.Output(dir, args...)
		if err != nil {
			return out
		}
		// "<path>\0<attribute>\0<info>\0" per path.
		parts := strings.Split(raw, "\x00")
		for i := 0; i+2 < len(parts); i += 3 {
			if v := parts[i+2]; v == "set" || v == "true" {
				out[parts[i]] = true
			}
		}
	}
	return out
}

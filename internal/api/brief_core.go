package api

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// The core brief, for a column with brief_view: core. The full brief carries everything the task
// has, and on one real task it reached 117 KB of investigation, old reports and every thread, read again
// on each of 102 runs. The core brief carries what the run acts on, newest facts first, and an index
// of the rest with the octopus-api tool that brings each part.

func (s *Server) briefBoard(t *task.Task) stagepkg.Registry {
	boardID := t.BoardID
	if boardID == "" {
		boardID = s.boards.DefaultBoardIDFor(t.WorkspaceID)
	}
	return s.boards.BoardFor(boardID, t.TypeID)
}

func stageBriefView(reg stagepkg.Registry, id task.Stage) string {
	info, _ := reg.Get(id)
	return info.BriefView
}

func stageLabelFunc(reg stagepkg.Registry) func(task.Stage) string {
	return func(id task.Stage) string {
		if info, ok := reg.Get(id); ok && info.Label != "" {
			return info.Label
		}
		return string(id)
	}
}

func (s *Server) writeCoreBrief(r *http.Request, b *strings.Builder, t *task.Task, reg stagepkg.Registry) {
	ctx := r.Context()
	label := stageLabelFunc(reg)
	audit := strings.TrimSpace(r.URL.Query().Get("audit"))

	b.WriteString(i18n.Text("api.tasks.prompts.brief_title", "title", t.Title))
	b.WriteString(i18n.Text("api.tasks.prompts.brief_stage", "stage", t.Stage))
	s.writeBriefBoard(b, t)
	if len(t.Tags) > 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_tags", "tags", strings.Join(t.Tags, ", ")))
	}
	s.writeBriefLane(ctx, b, t, reg, label)
	pass, ran := s.taskStore.LastStagePass(ctx, t.ID, t.Stage)
	s.writeBriefLastPass(ctx, b, t, pass, ran)

	events, err := s.taskStore.ListEvents(ctx, t.ID)
	logx.Warn(err, "api.tasks.log.brief_reports", "task", t.ID)
	since := pass.At
	if !ran {
		since = enteredStageAt(t, events)
	}
	writeBriefUpdates(b, peopleUpdates(t, events, since, label), since, ran)

	writeCoreQuestions(b, r, t)
	omitted := writeCoreDescription(b, t.Body)
	writeCoreTestCases(b, t)
	s.writeBriefHandoff(ctx, b, t, true)
	s.writeBriefSkips(ctx, b, t, audit != "")
	s.writeBriefRepos(ctx, b, t)
	s.writeBriefLockedTests(ctx, b, t)
	s.writeBriefAccessGiven(ctx, b, t)
	// A mention is called into one thread; it reads that thread whole.
	if thread := strings.TrimSpace(r.URL.Query().Get("thread")); thread != "" {
		writeBriefThread(b, t, thread)
	}
	s.writeCoreIndex(ctx, b, t, omitted, label)
	if audit != "" {
		s.writeBriefAuditedRun(ctx, b, t.ID, audit)
	}
}

// When the task last entered its column; its creation when no move put it there.
func enteredStageAt(t *task.Task, events []task.WorkflowEvent) time.Time {
	for i := len(events) - 1; i >= 0; i-- {
		e := &events[i]
		if e.Kind == task.EventStageEntered && task.Stage(payloadString(e.Payload, "to")) == t.Stage {
			return e.CreatedAt
		}
	}
	return t.CreatedAt
}

// Dispatcher.ReturnLaneFor's rule, read from the store: the brief needs no dispatcher.
func (s *Server) writeBriefLane(ctx context.Context, b *strings.Builder, t *task.Task, reg stagepkg.Registry,
	label func(task.Stage) string,
) {
	lane := s.taskStore.GetReturnLane(ctx, t.ID)
	if lane == nil || lane.SentTo != t.Stage {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_lane_heading"))
	if lane.Recheck {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_lane_recheck",
			"column", label(t.Stage), "back", label(lane.ReturnTo)))
		return
	}
	passing := ""
	if between := columnsBetween(reg, lane.SentTo, lane.ReturnTo, label); len(between) > 0 {
		passing = i18n.Text("api.tasks.prompts.brief_lane_passing", "columns", strings.Join(between, ", "))
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_lane_note", "back", label(lane.ReturnTo), "passing", passing))
}

func columnsBetween(reg stagepkg.Registry, a, b task.Stage, label func(task.Stage) string) []string {
	from, okA := reg.Get(a)
	to, okB := reg.Get(b)
	if !okA || !okB {
		return nil
	}
	var out []string
	list := reg.List()
	for i := range list {
		if st := &list[i]; !st.Virtual && st.Position > from.Position && st.Position < to.Position {
			out = append(out, label(st.ID))
		}
	}
	return out
}

func (s *Server) writeBriefLastPass(ctx context.Context, b *strings.Builder, t *task.Task, pass task.StagePass, ran bool) {
	b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_heading"))
	if !ran {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_first"))
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_when", "when", briefWhen(pass.At), "agent", pass.Agent))
	switch {
	case pass.Verdict != "":
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_verdict", "verdict", pass.Verdict))
	case pass.Exit != 0:
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_exit", "exit", pass.Exit))
	}
	if pass.Headline != "" {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_headline", "headline", pass.Headline))
	}
	if pass.Next != "" {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_next", "next", briefLine(pass.Next)))
	}
	if len(pass.Heads) == 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_no_heads"))
		return
	}
	cur := s.taskStore.LatestHeads(ctx, t.ID)
	b.WriteString(i18n.Text("api.tasks.prompts.brief_pass_code_heading"))
	for _, pid := range passProjects(t, pass) {
		h := pass.Heads[pid]
		name, mount := pid, pid
		if proj, err := s.projectStore.Get(ctx, pid); err == nil {
			name, mount = proj.Name, filepath.Base(proj.Path)
		}
		key := "api.tasks.prompts.brief_pass_repo"
		if now, ok := cur[pid]; ok {
			if same, known := task.SameCode(map[string]task.RepoHead{pid: h}, map[string]task.RepoHead{pid: now}); known && same {
				key = "api.tasks.prompts.brief_pass_repo_same"
			}
		}
		b.WriteString(i18n.Text(key, "project", name, "short", shortSHA(h.Commit), "sha", h.Commit, "mount", mount))
	}
	b.WriteString("\n")
}

// The task's projects first, in its order, then any other the pass saw.
func passProjects(t *task.Task, pass task.StagePass) []string {
	out := make([]string, 0, len(pass.Heads))
	seen := map[string]bool{}
	for _, pid := range t.ProjectIDs {
		if _, ok := pass.Heads[pid]; ok && !seen[pid] {
			out, seen[pid] = append(out, pid), true
		}
	}
	rest := make([]string, 0)
	for pid := range pass.Heads {
		if !seen[pid] {
			rest = append(rest, pid)
		}
	}
	sort.Strings(rest)
	return append(out, rest...)
}

func writeBriefUpdates(b *strings.Builder, items []taskUpdate, since time.Time, afterPass bool) {
	if afterPass {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_updates_heading_pass", "since", briefWhen(since)))
	} else {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_updates_heading_entered", "since", briefWhen(since)))
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_updates_intro"))
	if len(items) == 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_updates_none"))
		return
	}
	for i := range items {
		u := &items[i]
		thread := ""
		if u.ThreadID != "" {
			thread = i18n.Text("api.tasks.prompts.brief_update_thread", "thread", u.ThreadID)
		}
		b.WriteString(i18n.Text("api.tasks.prompts.brief_update_item",
			"when", briefWhen(u.At), "author", u.Author, "kind", updateKindLabel(u.Kind), "thread", thread))
		b.WriteString(quoteLines(u.Text))
		b.WriteString("\n\n")
	}
}

func updateKindLabel(kind string) string {
	switch kind {
	case updateReply:
		return i18n.Text("api.tasks.prompts.update_kind_reply")
	case updateAnswer:
		return i18n.Text("api.tasks.prompts.update_kind_answer")
	case updateDefault:
		return i18n.Text("api.tasks.prompts.update_kind_default")
	case updateDecision:
		return i18n.Text("api.tasks.prompts.update_kind_decision")
	case updateMove:
		return i18n.Text("api.tasks.prompts.update_kind_move")
	case updateSkipAdded:
		return i18n.Text("api.tasks.prompts.update_kind_skip_added")
	case updateSkipRemoved:
		return i18n.Text("api.tasks.prompts.update_kind_skip_removed")
	}
	return i18n.Text("api.tasks.prompts.update_kind_comment")
}

func quoteLines(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRight("> "+l, " ")
	}
	return strings.Join(lines, "\n")
}

// Open questions, each with whether it holds its run and the default that stands until someone
// answers.
func writeCoreQuestions(b *strings.Builder, r *http.Request, t *task.Task) {
	wrote := false
	for i := range t.Questions {
		q := &t.Questions[i]
		if q.Status != task.QuestionOpen {
			continue
		}
		if !wrote {
			b.WriteString(i18n.Text("api.questions.prompts.brief_open_heading"))
			wrote = true
		}
		key := "api.questions.prompts.brief_open_line"
		if q.Blocking {
			key = "api.questions.prompts.brief_open_line_blocking"
		}
		for _, item := range q.Payload.Questions {
			b.WriteString(i18n.Text(key, "agent", q.Agent, "question", briefLine(item.Question)))
		}
		if !q.Blocking && strings.TrimSpace(q.Payload.Default) != "" {
			b.WriteString(i18n.Text("api.questions.prompts.brief_open_default", "default", briefLine(q.Payload.Default)))
		}
	}
	if wrote {
		b.WriteString("\n")
	}
	writeBriefHowToAsk(b, r, t)
}

// Sections a refiner writes for reference, not as the contract: the core brief leaves them out and
// lists them in its index.
var referenceSectionPrefixes = []string{
	//i18n:ignore section titles the body is matched against, never shown
	"investigation", "investigación", "context", "contexto", "test plan", "plan de pruebas", "notes", "notas",
}

func referenceSection(title string) bool {
	t := strings.ToLower(strings.TrimSpace(title))
	for _, p := range referenceSectionPrefixes {
		if strings.HasPrefix(t, p) {
			return true
		}
	}
	return false
}

type omittedSection struct {
	Title string
	Slug  string
	Bytes int
}

func writeCoreDescription(b *strings.Builder, body string) []omittedSection {
	if strings.TrimSpace(body) == "" {
		return nil
	}
	preamble, sections := task.ParseSections(body)
	var kept strings.Builder
	if p := strings.Trim(preamble, "\n"); strings.TrimSpace(p) != "" {
		kept.WriteString(p)
		kept.WriteString("\n\n")
	}
	var omitted []omittedSection
	for _, sec := range sections {
		if referenceSection(sec.Title) {
			omitted = append(omitted, omittedSection{Title: sec.Title, Slug: sec.Slug, Bytes: len(sec.Content)})
			continue
		}
		fmt.Fprintf(&kept, "## %s\n\n", sec.Title)
		if c := strings.Trim(sec.Content, "\n"); strings.TrimSpace(c) != "" {
			kept.WriteString(c)
			kept.WriteString("\n\n")
		}
	}
	if kept.Len() > 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_description_heading"))
		b.WriteString(kept.String())
	}
	return omitted
}

// One line per case: what it is, where it stands, and the last run with the commit it ran on.
func writeCoreTestCases(b *strings.Builder, t *task.Task) {
	if len(t.TestCases) == 0 {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_test_cases_heading"))
	b.WriteString(i18n.Text("api.tasks.prompts.brief_test_cases_intro"))
	for i := range t.TestCases {
		c := &t.TestCases[i]
		fmt.Fprintf(b, "- **%s** %s · %s", c.Key, briefLine(c.Title), c.Status)
		run := latestCaseRun(c.Runs)
		switch {
		case run == nil:
			b.WriteString(i18n.Text("api.tasks.prompts.brief_case_never_ran"))
		case run.HeadRef != "":
			b.WriteString(i18n.Text("api.tasks.prompts.brief_case_last_run_at", "verdict", run.Verdict, "head", shortHeadRef(run.HeadRef)))
		default:
			b.WriteString(i18n.Text("api.tasks.prompts.brief_case_last_run", "verdict", run.Verdict))
		}
		b.WriteString("\n")
	}
	b.WriteString("\n")
}

func latestCaseRun(runs []task.TestCaseRun) *task.TestCaseRun {
	var out *task.TestCaseRun
	for i := range runs {
		if out == nil || runs[i].RanAt.After(out.RanAt) {
			out = &runs[i]
		}
	}
	return out
}

// "project@sha,..." with each sha cut short.
func shortHeadRef(ref string) string {
	parts := strings.Split(ref, ",")
	for i, p := range parts {
		p = strings.TrimSpace(p)
		if at := strings.LastIndex(p, "@"); at >= 0 {
			p = p[:at+1] + shortSHA(p[at+1:])
		} else {
			p = shortSHA(p)
		}
		parts[i] = p
	}
	return strings.Join(parts, ", ")
}

func writeBriefThread(b *strings.Builder, t *task.Task, id string) {
	th, ok := task.FindThread(briefThreads(t.Comments), id)
	if !ok {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_thread_heading", "thread", id))
	writeBriefComment(b, "###", &th.Root)
	for j := range th.Replies {
		writeBriefComment(b, "#### ↳", &th.Replies[j])
	}
}

// What the core brief left out, how big it is, and the tool that brings it.
func (s *Server) writeCoreIndex(ctx context.Context, b *strings.Builder, t *task.Task, omitted []omittedSection,
	label func(task.Stage) string,
) {
	b.WriteString(i18n.Text("api.tasks.prompts.brief_index_heading"))
	if len(omitted) > 0 {
		parts := make([]string, len(omitted))
		for i, o := range omitted {
			parts[i] = i18n.Text("api.tasks.prompts.brief_index_section", "title", o.Title, "kb", kb(o.Bytes))
		}
		b.WriteString(i18n.Text("api.tasks.prompts.brief_index_sections", "sections", strings.Join(parts, ", ")))
	}
	if n := len(briefThreads(t.Comments)); n > 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_index_threads", "count", n))
	}
	if reports, err := s.taskStore.ListReports(ctx, t.ID); err != nil {
		logx.Warn(err, "api.tasks.log.brief_reports", "task", t.ID)
	} else if counts := reportCounts(reports, label); counts != "" {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_index_reports", "stages", counts))
	}
	if n := len(t.Approvals); n > 0 {
		pending := 0
		for i := range t.Approvals {
			if t.Approvals[i].Status == task.ApprovalPending {
				pending++
			}
		}
		b.WriteString(i18n.Text("api.tasks.prompts.brief_index_approvals", "count", n, "pending", pending))
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_index_updates"))
	b.WriteString("\n")
}

// Never 0.0: a section that is there weighs something.
func kb(n int) string { return fmt.Sprintf("%.1f", max(float64(n)/1024, 0.1)) }

// "Spec 2, Development 3": the reports of each stage, in the order the stages first reported.
func reportCounts(reports []task.Report, label func(task.Stage) string) string {
	counts := map[task.Stage]int{}
	var order []task.Stage
	for i := range reports {
		st := reports[i].Stage
		if st == "" {
			continue
		}
		if counts[st] == 0 {
			order = append(order, st)
		}
		counts[st]++
	}
	parts := make([]string, len(order))
	for i, st := range order {
		parts[i] = fmt.Sprintf("%s %d", label(st), counts[st])
	}
	return strings.Join(parts, ", ")
}

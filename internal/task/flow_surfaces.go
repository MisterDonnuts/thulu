package task

import (
	"context"
	"log"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

const SurfaceUI = "ui"

const surfaceExamples = 5

var uiExtensions = map[string]bool{
	".tsx": true, ".jsx": true, ".vue": true, ".svelte": true, ".astro": true,
	".html": true, ".htm": true, ".css": true, ".scss": true, ".sass": true, ".less": true, ".styl": true,
	".erb": true, ".haml": true, ".slim": true, ".hbs": true, ".handlebars": true, ".mustache": true,
	".ejs": true, ".pug": true, ".twig": true, ".njk": true, ".liquid": true, ".jinja": true, ".j2": true,
	".cshtml": true, ".razor": true, ".xib": true, ".storyboard": true, ".svg": true,
}

var uiDirs = map[string]bool{
	"components": true, "pages": true, "views": true, "screens": true, "templates": true,
	"layouts": true, "styles": true, "public": true, "static": true, "assets": true, "widgets": true,
	"locales": true, "i18n": true, "translations": true,
}

var androidUIResources = []string{"layout", "drawable", "values", "mipmap", "menu", "navigation"}

func isUIPath(p string) bool {
	p = strings.TrimPrefix(path.Clean(strings.ReplaceAll(p, `\`, "/")), "/")
	if IsTestPath(p) {
		return false
	}
	if uiExtensions[strings.ToLower(path.Ext(p))] {
		return true
	}
	dirs := strings.Split(path.Dir(p), "/")
	for i, d := range dirs {
		d = strings.ToLower(d)
		if uiDirs[d] {
			return true
		}
		if i > 0 && strings.EqualFold(dirs[i-1], "res") && slices.ContainsFunc(androidUIResources, func(r string) bool {
			return d == r || strings.HasPrefix(d, r+"-")
		}) {
			return true
		}
	}
	return false
}

func UIPaths(paths []string) []string {
	var out []string
	for _, p := range paths {
		if isUIPath(p) {
			out = append(out, p)
		}
	}
	return out
}

func (d *Dispatcher) advanceTarget(ctx context.Context, t *Task, from Stage) (Stage, []Stage) {
	next, skipped := d.nextStageFor(t, from)
	waiting := d.uiStagesIn(t, skipped)
	if len(waiting) == 0 {
		return next, skipped
	}
	hits, unreadable := d.uiChanges(ctx, t)
	switch {
	case len(hits) > 0:
		d.addUIFlagFromDiff(ctx, t, hits, waiting)
		d.unskipForUI(ctx, t, waiting, SkipCauseUIDiff, i18n.Text("task.skips.reasons.ui_diff", "files", uiFilesText(hits)))
	case unreadable != "":
		d.systemComment(ctx, t.ID, NoteOf("task.comments.flow_flags_diff_unreadable",
			"stage", d.stageNote(t, waiting[0]), "err", unreadable))
		if t.FlowFlags != nil && !slices.Contains(t.FlowFlags, SurfaceUI) {
			t.FlowFlags = append(slices.Clone(t.FlowFlags), SurfaceUI)
		}
		d.unskipForUI(ctx, t, waiting, SkipCauseDiffUnreadable, i18n.Text("task.skips.reasons.diff_unreadable", "err", unreadable))
	default:
		return next, skipped
	}
	return d.nextStageFor(t, from)
}

func (d *Dispatcher) unskipForUI(ctx context.Context, t *Task, waiting []Stage, cause, reason string) {
	reason = clipReason(reason)
	for _, id := range waiting {
		if _, ok := t.StageSkip(id); !ok {
			continue
		}
		_, _, after, err := d.store.RemoveStageSkip(ctx, t.ID, id, "octopus", reason, cause, false)
		if err != nil {
			logx.Warn(err, "task.log.remove_stage_skip", "task", t.ID, "stage", id)
			continue
		}
		t.StageSkips = after.StageSkips
		d.systemComment(ctx, t.ID, NoteOf("task.comments.skip_removed_system",
			"stage", d.stageNote(t, id), "reason", quoteNote(reason)))
	}
}

func (d *Dispatcher) uiStagesIn(t *Task, skipped []Stage) []Stage {
	if t == nil || len(skipped) == 0 {
		return nil
	}
	stages := d.stagesFor(t)
	var out []Stage
	for _, id := range skipped {
		if info, _ := stages.Get(id); slices.Contains(info.SkipUnless, SurfaceUI) {
			out = append(out, id)
		}
	}
	return out
}

func (d *Dispatcher) uiChanges(ctx context.Context, t *Task) (hits []string, unreadable string) {
	if d.projects == nil || len(t.ProjectIDs) == 0 {
		return nil, ""
	}
	owner := t.SandboxRootID()
	fail := func(pid string, err error) {
		log.Printf("[task] %s", i18n.Log("task.log.flow_flags_diff_failed", "task", t.ID, "project", pid, "err", err))
		if unreadable == "" {
			unreadable = err.Error()
		}
	}
	for _, pid := range t.ProjectIDs {
		wg, err := d.projects.HostWorktreeGit(ctx, pid, owner)
		if err != nil {
			fail(pid, err)
			continue
		}
		head, err := wg.Exec.Output(wg.Dir, "rev-parse", "HEAD")
		if err != nil {
			fail(pid, err)
			continue
		}
		changed, err := d.projects.WorktreeChangedFiles(ctx, pid, owner, "", strings.TrimSpace(head))
		if err != nil {
			fail(pid, err)
			continue
		}
		hits = append(hits, UIPaths(changed)...)
	}
	return hits, unreadable
}

func (d *Dispatcher) addUIFlagFromDiff(ctx context.Context, t *Task, hits []string, waiting []Stage) {
	if t.FlowFlags == nil || slices.Contains(t.FlowFlags, SurfaceUI) {
		return
	}
	flags := append(slices.Clone(t.FlowFlags), SurfaceUI)
	t.FlowFlags = flags
	if _, err := d.store.Update(ctx, t.ID, Patch{FlowFlags: &flags}); err != nil {
		logx.Warn(err, "task.log.set_flow_flags", "task", t.ID)
	}
	examples := hits[:min(len(hits), surfaceExamples)]
	files := uiFilesText(hits)
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventFlowFlagsSet, "", "octopus",
		i18n.Text("task.labels.flow_flags_from_diff", "flags", flowFlagsText(flags)),
		map[string]any{"flow_flags": flags, "from_diff": examples}), "task.log.set_flow_flags", "task", t.ID)
	d.systemComment(ctx, t.ID, NoteOf("task.comments.flow_flags_from_diff",
		"files", files, "stage", d.stageNote(t, waiting[0])))
}

func uiFilesText(hits []string) string {
	examples := hits[:min(len(hits), surfaceExamples)]
	files := "`" + strings.Join(examples, "`, `") + "`"
	if rest := len(hits) - len(examples); rest > 0 {
		files += " (+" + strconv.Itoa(rest) + ")"
	}
	return files
}

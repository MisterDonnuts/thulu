package stage

import "github.com/MisterDonnuts/thulu/internal/types"

// web/src/lib/stage-skips.ts mirrors this table so the drawer locks the same columns the daemon
// refuses.
const (
	SkipWhyInitial     = "initial"
	SkipWhyTerminal    = "terminal"
	SkipWhyVirtual     = "virtual"
	SkipWhyNoSkip      = "no_skip"
	SkipWhyRefinement  = "refinement"
	SkipWhyApprovals   = "approvals"
	SkipWhyPullRequest = "pull_request"
)

func SkippableReason(info types.StageInfo) string {
	switch {
	case info.Initial:
		return SkipWhyInitial
	case info.Terminal:
		return SkipWhyTerminal
	case info.Virtual:
		return SkipWhyVirtual
	case info.NoSkip:
		return SkipWhyNoSkip
	case info.IngestFlags:
		return SkipWhyRefinement
	case len(info.RequiredApprovals) > 0:
		return SkipWhyApprovals
	case info.OpenPR, info.PRDraft, info.PRReady, info.MergeTarget, info.ReleaseResources:
		return SkipWhyPullRequest
	}
	return ""
}

package task

import (
	"github.com/MisterDonnuts/thulu/internal/engine"
)

const sessionLogTail int64 = 256 * 1024

func runHitMaxTurns(outputDir string) bool {
	buf := readSessionLogTail(outputDir)
	if buf == nil {
		return false
	}
	return engine.ResultOutcome(buf, "") == engine.OutcomeMaxTurns
}

func runOutcome(outputDir string) (string, int) {
	buf := readSessionLogTail(outputDir)
	if buf == nil {
		return "", 0
	}
	ev, ok := engine.LastResult(buf, "")
	if !ok {
		return "", 0
	}
	return ev.Outcome, ev.NumTurns
}

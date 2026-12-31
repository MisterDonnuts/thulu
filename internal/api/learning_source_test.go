package api

import (
	"slices"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/task"
)

func TestOnlyDecisionsThatAskForMoreAreCorrections(t *testing.T) {
	since := time.Now().Add(-time.Hour)
	at := time.Now()
	decision := func(action string) task.Comment {
		return task.Comment{ID: action, Source: task.SourceUser, Body: "a reason", CreatedAt: at,
			Kind: task.CommentDecision, Meta: &task.CommentMeta{Action: action}}
	}
	comments := []task.Comment{
		{ID: "plain", Source: task.SourceUser, Body: "use the date picker", CreatedAt: at, Kind: task.CommentPlain},
		decision(task.DecisionApprove),
		decision(task.DecisionMove),
		decision(task.DecisionWaive),
		decision(task.DecisionWaiveApproval),
		decision(task.DecisionAccess),
		decision(task.DecisionRequestChanges),
		decision(task.DecisionSendBack),
		decision(task.DecisionRelaunch),
	}
	comments[6].Meta.ApprovalID = "ap1"
	approvals := []task.Approval{
		{ID: "ap1", Status: task.ApprovalChangesRequested, DecidedNote: "a reason", DecidedAt: &at},
		{ID: "ap2", Status: task.ApprovalChangesRequested, DecidedNote: "no comment left", DecidedAt: &at},
	}
	var got []string
	for _, c := range corrections(comments, approvals, since) {
		got = append(got, c.Ref)
	}
	want := []string{"plain", task.DecisionRequestChanges, task.DecisionSendBack, task.DecisionRelaunch, "ap2"}
	if !slices.Equal(got, want) {
		t.Errorf("corrections = %v, want %v", got, want)
	}
}

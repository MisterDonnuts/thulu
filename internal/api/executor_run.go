package api

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/tester"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type executorRun struct {
	ws       string
	scope    auth.RunScope
	executor types.Executor
	rec      *evidence.Recording
	envIDs   []string
}

func (r *executorRun) lane() string { return executorLane(r.scope) }

func executorLane(scope auth.RunScope) string {
	if scope.ChatID != "" {
		return scope.ChatID
	}
	return "task:" + scope.TaskID + ":" + scope.Stage + ":" + scope.Agent + ":" + scope.Instance //i18n:ignore queue key
}

func (r *executorRun) ref() string {
	if r.rec != nil {
		return "rec " + r.rec.ID //i18n:ignore memo key
	}
	return "run " + r.lane() //i18n:ignore memo key
}

func (r *executorRun) decisionRef() evidence.DecisionRef {
	if r.rec != nil {
		return evidence.DecisionRef{RecordingID: r.rec.ID}
	}
	return evidence.DecisionRef{TaskID: r.scope.TaskID}
}

func (s *Server) callerExecutorRun(w http.ResponseWriter, r *http.Request) (*executorRun, bool) {
	if s.evidenceStore == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.evidence.errors.unavailable")
		return nil, false
	}
	run, err := s.executorRunFor(r.Context(), r)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return nil, false
	}
	return run, true
}

func (s *Server) executorRunFor(ctx context.Context, r *http.Request) (*executorRun, error) {
	scope := auth.APIKeyRunScope(ctx)
	ws, _ := s.callerWorkspace(r)
	run := &executorRun{ws: ws, scope: scope}
	if scope.ChatID == "" && scope.TaskID == "" {
		return nil, apperr.Forbidden("executor.errors.run_only")
	}
	if scope.ChatID != "" {
		rec, err := s.evidenceStore.OpenRecordingForChat(ctx, ws, scope.ChatID)
		switch {
		case err == nil:
			meta, merr := s.evidenceStore.RecordingMetaFor(ctx, rec.ID)
			if merr != nil {
				return nil, merr
			}
			run.rec, run.executor = rec, meta.Executor
			if rec.EnvironmentID != "" {
				run.envIDs = []string{rec.EnvironmentID}
			}
			return run, nil
		case apperr.KindOf(err) != apperr.KindNotFound:
			return nil, err
		}
	}
	at, found := s.agentTypeByName(ws, scope.Agent)
	if !found || !at.IsTester() {
		return nil, apperr.Forbidden("executor.errors.not_tester")
	}
	run.executor = tester.Executor(&at, tester.Run{})
	if scope.ChatID == "" {
		t, err := s.taskStore.Get(ctx, scope.TaskID)
		if err != nil || t.WorkspaceID != ws {
			return nil, apperr.Forbidden("executor.errors.not_tester")
		}
		run.envIDs = s.givenEnvironments(ctx, t)
	}
	return run, nil
}

func (s *Server) secretValues(ctx context.Context, run *executorRun) (map[string]string, error) {
	out := map[string]string{}
	for _, id := range run.envIDs {
		got, err := s.evidenceStore.Secrets(ctx, run.ws, id)
		if err != nil {
			return nil, err
		}
		for k, v := range got {
			out[k+"@"+id] = v
		}
	}
	return out, nil
}

func (s *Server) givenEnvironments(ctx context.Context, t *task.Task) []string {
	events, err := s.taskStore.ListEvents(ctx, t.ID)
	if err != nil {
		logx.Warn(err, "api.tasks.log.brief_access", "task", t.ID)
		return nil
	}
	var out []string
	for i := range events {
		if events[i].Kind != task.EventTestCasesAccessGiven {
			continue
		}
		var p accessPayload
		if json.Unmarshal(events[i].Payload, &p) != nil || p.EnvironmentID == "" ||
			(p.Stage != "" && p.Stage != string(t.Stage)) || slices.Contains(out, p.EnvironmentID) {
			continue
		}
		out = append(out, p.EnvironmentID)
	}
	return out
}

func (s *Server) writeBriefTesting(r *http.Request, b *strings.Builder, t *task.Task) {
	s.writeBriefLibraryReplay(r, b, t)
	s.writeBriefSandboxAccounts(r, b, t)
	s.writeBriefFlows(r, b, t)
	s.writeBriefExecutor(r, b, t)
}

func (s *Server) writeBriefExecutor(r *http.Request, b *strings.Builder, t *task.Task) {
	if !agentRunOn(r, t) {
		return
	}
	scope := auth.APIKeyRunScope(r.Context())
	ws, _ := s.callerWorkspace(r)
	at, found := s.agentTypeByName(ws, scope.Agent)
	if !found || !at.IsTester() {
		return
	}
	e := tester.Executor(&at, tester.Run{Stage: scope.Stage})
	if e.Same() {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_executor", "executor", executorLabel(r.Context(), e)))
}

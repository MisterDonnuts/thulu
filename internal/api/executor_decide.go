package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/executor"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/jev"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/tokenopt"
	"github.com/MisterDonnuts/thulu/internal/types"
	"github.com/MisterDonnuts/thulu/internal/usage"
)

const (
	executorAnswerTimeout = 75 * time.Second
	executorMaxOut        = 6000
	executorPoll          = 25 * time.Second
	executorReplyMax      = 1 << 20
	delegationExecute     = "execute"
)

func (s *Server) registerExecutorPickerRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /evidence/executors", rr(auth.RoleDeveloper, s.handleExecutors))
	mux.HandleFunc("GET /evidence/executors/models", rr(auth.RoleDeveloper, s.handleExecutorModels))
}

func (s *Server) registerDecideRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("POST /executor/decide", rr(auth.RoleDeveloper, s.handleExecutorDecide))
	mux.HandleFunc("GET /executor/context", rr(auth.RoleDeveloper, s.handleExecutorContext))
	mux.HandleFunc("POST /evidence/recording/decide", rr(auth.RoleDeveloper, s.handleExecutorDecide))
	mux.HandleFunc("GET /evidence/recordings/{id}/decisions", rr(auth.RoleViewer, s.handleRecordingDecisions))
	mux.HandleFunc("GET /tasks/{id}/executor-decisions", rr(auth.RoleViewer, s.handleTaskDecisions))
	mux.HandleFunc("GET /internal/executor/next", rr(auth.RoleDeveloper, s.handleExecutorNext))
	mux.HandleFunc("POST /internal/executor/answer", rr(auth.RoleDeveloper, s.handleExecutorAnswer))
}

func (s *Server) executorQueue() *executor.Queue {
	s.execOnce.Do(func() {
		if s.execQueue == nil {
			s.execQueue = executor.NewQueue()
		}
	})
	return s.execQueue
}

type decision struct {
	body   []byte
	status int
	took   time.Duration
}

func (s *Server) handleExecutorDecide(w http.ResponseWriter, r *http.Request) {
	run, ok := s.callerExecutorRun(w, r)
	if !ok {
		return
	}
	if run.executor.Same() {
		writeErrKey(w, r, http.StatusForbidden, "executor.errors.tester_clicks")
		return
	}
	ctx := r.Context()
	if run.scope.ChatID != "" && s.chatSvc != nil && !s.chatSvc.Runtime().KeepTurnAlive(run.scope.ChatID) {
		writeErrKey(w, r, http.StatusConflict, "executor.errors.turn_ended")
		return
	}
	set, err := s.evidenceStore.GetJevSettings(ctx, run.ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	images := executorImages(run.executor, set)
	req, ok := s.readDecideRequest(w, r, run, images != evidence.JevImagesOff)
	if !ok {
		return
	}
	var d *decision
	if run.executor.Kind == types.ExecutorDecision {
		d, err = s.decideWithJev(ctx, run.ws, req)
	} else {
		d, err = s.decideWithModel(ctx, run, req)
	}
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	sent, merr := json.Marshal(req.ForLog())
	if merr != nil {
		sent = nil
	}
	ref := run.decisionRef()
	logx.Warn(s.evidenceStore.LogDecisionCall(ctx, ref, d.status, d.took,
		evidence.DecisionEntry(req.State, req.Questions, d.body), sent, d.body), "executor.log.save_failed",
		"run", ref.RecordingID+ref.TaskID)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	status := d.status
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		status = http.StatusBadGateway
	}
	w.WriteHeader(status)
	_, _ = w.Write(executor.Sign(d.body, executorLabel(ctx, run.executor), images))
}

func (s *Server) handleExecutorContext(w http.ResponseWriter, r *http.Request) {
	run, ok := s.callerExecutorRun(w, r)
	if !ok {
		return
	}
	images := evidence.JevImagesOff
	if !run.executor.Same() {
		set, err := s.evidenceStore.GetJevSettings(r.Context(), run.ws)
		if err != nil {
			writeEvidenceErr(w, r, err)
			return
		}
		images = executorImages(run.executor, set)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"run": run.ref(), "kind": run.executor.Kind, "clicks": executorLabel(r.Context(), run.executor),
		"images": images, "recording": run.rec != nil,
	})
}

func (s *Server) readDecideRequest(w http.ResponseWriter, r *http.Request, run *executorRun, pictures bool) (*jev.Request, bool) {
	ctx := r.Context()
	body, err := io.ReadAll(io.LimitReader(r.Body, jev.MaxRequest+1))
	if err != nil {
		writeErrKey(w, r, http.StatusBadRequest, "executor.errors.read_body")
		return nil, false
	}
	if len(body) > jev.MaxRequest {
		writeErrKey(w, r, http.StatusRequestEntityTooLarge, "executor.errors.too_large")
		return nil, false
	}
	req, err := jev.Decode(body, pictures)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return nil, false
	}
	secretValues, err := s.secretValues(ctx, run)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return nil, false
	}
	if _, err = jev.Scrub(req, secretValues); err != nil {
		writeErrKey(w, r, http.StatusBadRequest, "jev.errors.bad_request")
		return nil, false
	}
	return req, true
}

func (s *Server) decideWithJev(ctx context.Context, ws string, req *jev.Request) (*decision, error) {
	key, base, err := s.evidenceStore.JevKey(ctx, ws)
	if err != nil {
		return nil, err
	}
	if takeErr := s.evidenceStore.TakeJevCall(ctx, ws); takeErr != nil {
		return nil, takeErr
	}
	ans, err := s.jev().Ask(ctx, base, key, req)
	if err != nil {
		return nil, err
	}
	return &decision{body: ans.Body, status: ans.Status, took: ans.Took}, nil
}

func (s *Server) decideWithModel(ctx context.Context, run *executorRun, req *jev.Request) (*decision, error) {
	at, ok := s.agentTypeByName(run.ws, run.scope.Agent)
	if !ok {
		return nil, apperr.Precondition("executor.errors.profile_gone")
	}
	route, err := s.resolveExecutor(ctx, run.ws, &at, run.executor)
	if err != nil {
		return nil, err
	}
	message, err := executor.Message(req.State, req.Questions)
	if err != nil {
		return nil, err
	}
	started := time.Now()
	out := executor.NewDecision(route.Model)
	ask := func() (executor.Reply, error) {
		return s.askExecutorModel(ctx, run, route, message, pageImage(req))
	}
	if askErr := out.Fill(req.Questions, ask); askErr != nil {
		return nil, askErr
	}
	body, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return &decision{body: body, status: http.StatusOK, took: time.Since(started)}, nil
}

func pageImage(req *jev.Request) *executor.Image {
	for _, a := range req.Assets {
		return &executor.Image{MediaType: map[string]string{"jpg": "image/jpeg", "png": "image/png"}[a.Format], Data: a.Data}
	}
	return nil
}

func (s *Server) askExecutorModel(ctx context.Context, run *executorRun,
	route executorRoute, message string, image *executor.Image,
) (executor.Reply, error) {
	stage := run.scope.Stage
	if stage == "" {
		stage = string(types.StageChat)
	}
	row := usage.Delegation{ID: newDelegationID(), WorkspaceID: run.ws, TaskID: run.scope.TaskID, ChatID: run.scope.ChatID,
		Agent: run.scope.Agent, Stage: stage, Kind: delegationExecute, ProfileID: route.profileID(), Model: route.Model,
		RequestBytes: int64(len(message) + imageBytes(image)), Status: usage.DelegationOK}
	started := time.Now()
	var reply executor.Reply
	var err error
	if route.Via == executorViaAPI {
		reply, err = s.askByAPI(ctx, run.ws, route, message, image, &row)
	} else {
		reply, err = s.askByCLI(ctx, run.lane(), route, executor.Job{ID: row.ID, Engine: route.Engine, Model: route.Model, Own: route.Own,
			System: executor.System(), Message: message, Image: image})
	}
	row.DurationMs = time.Since(started).Milliseconds()
	row.InputTokens, row.OutputTokens, row.CostUSD = reply.InputTokens, reply.OutputTokens, reply.CostUSD
	row.ResponseBytes = int64(len(reply.Text))
	if err != nil {
		row.Status, row.ErrorCode = usage.DelegationFailed, apperr.Code(err)
		if apperr.KindOf(err) == apperr.KindTimeout {
			row.Status = usage.DelegationTimeout
		}
	}
	s.recordDelegation(ctx, row)
	return reply, err
}

var imageRefusal = regexp.MustCompile(`(?i)image|vision|multimodal|modalit`)

func (s *Server) askByCLI(ctx context.Context, lane string, route executorRoute, job executor.Job) (executor.Reply, error) {
	if _, refused := s.execBlind.Load(route.blindKey()); refused {
		job.Image = nil
	}
	reply, err := s.executorQueue().Ask(ctx, lane, job, executorAnswerTimeout)
	if err == nil && job.Image != nil && imageRefusal.MatchString(reply.Error) {
		job.Image = nil
		if reply, err = s.executorQueue().Ask(ctx, lane, job, executorAnswerTimeout); err == nil && reply.Error == "" {
			s.execBlind.Store(route.blindKey(), true)
		}
	}
	if err == nil && reply.Error != "" {
		err = apperr.Unavailable("executor.errors.cli_failed", "model", route.Model, "message", reply.Error)
	}
	return reply, err
}

func (s *Server) askByAPI(ctx context.Context, ws string, route executorRoute, message string,
	image *executor.Image, row *usage.Delegation,
) (executor.Reply, error) {
	target, err := s.tokenOptTarget(ctx, ws, route.Profile.ID)
	if err != nil {
		return executor.Reply{}, err
	}
	row.Provider = target.Provider
	worker := s.tokenOpt.worker
	worker.Timeout = executorAnswerTimeout
	prompt := tokenopt.Prompt{System: executor.System(), User: message, MaxOut: executorMaxOut}
	blind := route.blindKey()
	if _, refused := s.execBlind.Load(blind); image != nil && !refused {
		prompt.Image = &tokenopt.Image{MediaType: image.MediaType, Base64: image.Data}
	}
	ans, err := worker.Ask(ctx, target, route.Model, prompt)
	if prompt.Image != nil && refusesImages(err) {
		prompt.Image = nil
		if ans, err = worker.Ask(ctx, target, route.Model, prompt); err == nil {
			s.execBlind.Store(blind, true)
		}
	}
	if err != nil {
		return executor.Reply{}, executorUpstreamError(err, route.Model)
	}
	s.touchLLMProfile(ctx, ws, route.Profile.ID)
	return executor.Reply{Text: ans.Text, InputTokens: ans.InputTokens, OutputTokens: ans.OutputTokens, CostUSD: ans.CostUSD}, nil
}

func refusesImages(err error) bool {
	var up *tokenopt.UpstreamError
	if !errors.As(err, &up) {
		return false
	}
	switch up.Status {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity:
		return true
	}
	return false
}

func executorUpstreamError(err error, model string) error {
	if errors.Is(err, tokenopt.ErrTimeout) {
		return executor.ErrTimeout
	}
	var up *tokenopt.UpstreamError
	if errors.As(err, &up) {
		return apperr.Unavailable("executor.errors.model_refused", "model", model, "status", up.Status, "message", up.Message)
	}
	return apperr.WrapKind(apperr.KindUnavailable, err, "executor.errors.model_failed", "model", model)
}

func (s *Server) handleRecordingDecisions(w http.ResponseWriter, r *http.Request) {
	_, rec, _, ok := s.newCaseRecording(w, r)
	if !ok {
		return
	}
	calls, err := s.evidenceStore.DecisionLog(r.Context(), evidence.DecisionRef{RecordingID: rec.ID}, r.URL.Query().Get("full") == "1")
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"calls": calls})
}

func (s *Server) handleTaskDecisions(w http.ResponseWriter, r *http.Request) {
	if s.evidenceStore == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.evidence.errors.unavailable")
		return
	}
	t, ok := s.taskForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	calls, err := s.evidenceStore.DecisionLog(r.Context(), evidence.DecisionRef{TaskID: t.ID}, r.URL.Query().Get("full") == "1")
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"calls": calls})
}

func (s *Server) handleExecutorNext(w http.ResponseWriter, r *http.Request) {
	run, ok := s.callerExecutorRun(w, r)
	if !ok {
		return
	}
	wait := executorPoll
	if ms, err := strconv.Atoi(r.URL.Query().Get("wait_ms")); err == nil && ms >= 0 && time.Duration(ms)*time.Millisecond < wait {
		wait = time.Duration(ms) * time.Millisecond
	}
	job, ok := s.executorQueue().Next(r.Context(), run.lane(), wait)
	if !ok {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, job)
}

func (s *Server) handleExecutorAnswer(w http.ResponseWriter, r *http.Request) {
	run, ok := s.callerExecutorRun(w, r)
	if !ok {
		return
	}
	var reply executor.Reply
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, executorReplyMax)).Decode(&reply); err != nil || reply.ID == "" {
		writeErrKey(w, r, http.StatusBadRequest, "executor.errors.read_body")
		return
	}
	reply.Error = cutRunes(reply.Error, 300)
	if !s.executorQueue().Answer(run.lane(), reply) {
		writeErrKey(w, r, http.StatusGone, "executor.errors.answer_late")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func executorLabel(ctx context.Context, e types.Executor) string {
	switch e.Kind {
	case types.ExecutorModel:
		desc, _ := engineByName(ctx, e.Engine)
		return e.Model + " (" + desc.Label + ")"
	case types.ExecutorDecision:
		return "Jev" //i18n:ignore a product name
	}
	return i18n.TCtx(ctx, "executor.labels.same")
}

func imageBytes(i *executor.Image) int {
	if i == nil {
		return 0
	}
	return base64.StdEncoding.DecodedLen(len(i.Data))
}

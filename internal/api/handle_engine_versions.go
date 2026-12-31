package api

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/engineversion"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/semver"
)

type engineVersionDeps struct {
	manager *engineversion.Manager

	mu         sync.Mutex
	lastManual time.Time
}

func (s *Server) SetEngineVersions(m *engineversion.Manager) {
	s.engineVersions.manager = m
	s.taskDispatcher.WithEngineVersions(m.Env)
}

func (s *Server) EngineVersions() *engineversion.Manager { return s.engineVersions.manager }

func (s *Server) registerEngineVersionRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /engines/versions", rr(auth.RoleAdmin, s.handleEngineVersions))
	mux.HandleFunc("POST /engines/versions/check", rr(auth.RoleAdmin, s.enginesOperator(s.handleEngineVersionsCheck)))
	mux.HandleFunc("PUT /engines/{engine}/version", rr(auth.RoleAdmin, s.enginesOperator(s.handleSetEngineVersion)))
	mux.HandleFunc("DELETE /engines/{engine}/version", rr(auth.RoleAdmin, s.enginesOperator(s.handleResetEngineVersion)))
}

func (s *Server) enginesOperator(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.requireOperator(w, r, "api.engine_versions.labels.operator_subject", "api.engine_versions.labels.operator_verb") {
			return
		}
		if s.engineVersions.manager == nil {
			writeErrKey(w, r, http.StatusServiceUnavailable, "api.engine_versions.errors.unavailable")
			return
		}
		h(w, r)
	}
}

type engineVersionView struct {
	Engine          string `json:"engine"`
	Label           string `json:"label"`
	Package         string `json:"package"`
	Pinned          string `json:"pinned"`
	Chosen          string `json:"chosen,omitempty"`
	Current         string `json:"current"`
	Latest          string `json:"latest,omitempty"`
	UpdateAvailable bool   `json:"update_available"`

	Installing      string     `json:"installing,omitempty"`
	InstallingSince *time.Time `json:"installing_since,omitempty"`
	FailedVersion   string     `json:"failed_version,omitempty"`
	FailedAt        *time.Time `json:"failed_at,omitempty"`
	Error           string     `json:"error,omitempty"`

	Machines []engineMachineView `json:"machines"`
}

type engineMachineView struct {
	RunnerID        string                    `json:"runner_id"`
	Name            string                    `json:"name"`
	Online          bool                      `json:"online"`
	Version         string                    `json:"version,omitempty"`
	UpdateAvailable bool                      `json:"update_available"`
	CanUpdate       bool                      `json:"can_update"`
	Update          *runner.EngineUpdateState `json:"update,omitempty"`
}

type engineVersionsView struct {
	Engines    []engineVersionView `json:"engines"`
	CanChange  bool                `json:"can_change"`
	LookupsOff bool                `json:"lookups_off"`
	CheckedAt  *time.Time          `json:"checked_at,omitempty"`
	CheckError string              `json:"check_error,omitempty"`
}

func (s *Server) handleEngineVersions(w http.ResponseWriter, r *http.Request) {
	if s.engineVersions.manager == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.engine_versions.errors.unavailable")
		return
	}
	ws, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	s.writeEngineVersions(w, r, ws, http.StatusOK)
}

func (s *Server) writeEngineVersions(w http.ResponseWriter, r *http.Request, ws string, status int) {
	m := s.engineVersions.manager
	machines, err := s.engineMachines(r.Context(), ws)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	list, lookups := m.Status()
	out := engineVersionsView{
		Engines: make([]engineVersionView, 0, len(list)), CanChange: m.CanInstall() && s.callerIsOperator(r),
		LookupsOff: lookups.Off, CheckedAt: timeOrNil(lookups.LastCheck),
	}
	if lookups.LastError != nil {
		out.CheckError = apperr.LocalizeCtx(r.Context(), lookups.LastError)
	}
	for i := range list {
		st := &list[i]
		v := engineVersionView{
			Engine: st.Engine, Label: engine.LabelOf(st.Engine), Package: st.Package, Pinned: st.Pinned, Chosen: st.Chosen,
			Current: st.Current(), Latest: st.Latest, UpdateAvailable: st.UpdateAvailable(), Machines: []engineMachineView{},
		}
		if st.Installing != nil {
			v.Installing, v.InstallingSince = st.Installing.Version, timeOrNil(st.Installing.Since)
		}
		if st.Failure != nil {
			v.FailedVersion, v.FailedAt = st.Failure.Version, timeOrNil(st.Failure.At)
			v.Error = apperr.LocalizeCtx(r.Context(), st.Failure.Err)
		}
		for _, mc := range machines[st.Engine] {
			mc.UpdateAvailable = mc.Version != "" && st.Latest != "" && semver.Newer(st.Latest, mc.Version)
			v.Machines = append(v.Machines, mc)
		}
		out.Engines = append(out.Engines, v)
	}
	writeJSON(w, status, out)
}

var cliVersion = regexp.MustCompile(`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`)

func (s *Server) engineMachines(ctx context.Context, ws string) (map[string][]engineMachineView, error) {
	out := map[string][]engineMachineView{}
	if s.runnerStore == nil {
		return out, nil
	}
	list, err := s.runnerStore.List(ctx, ws)
	if err != nil {
		return nil, err
	}
	for i := range list {
		rn := &list[i]
		if rn.RevokedAt != nil {
			continue
		}
		inv, err := s.runnerStore.Inventory(ctx, ws, rn.ID)
		if err != nil {
			return nil, err
		}
		pending, err := s.runnerStore.EngineUpdates(ctx, rn.ID)
		if err != nil {
			return nil, err
		}
		for j := range inv.Engines {
			if st := &inv.Engines[j]; st.Installed {
				out[st.Engine] = append(out[st.Engine], engineMachine(rn, st, pending))
			}
		}
	}
	return out, nil
}

func engineMachine(rn *runner.Runner, st *runner.EngineState, pending []runner.EngineUpdate) engineMachineView {
	v := engineMachineView{
		RunnerID: rn.ID, Name: rn.Name, Online: rn.Online, Version: cliVersion.FindString(st.Version),
		CanUpdate: st.CanUpdate, Update: st.Update,
	}
	i := slices.IndexFunc(pending, func(u runner.EngineUpdate) bool { return u.Engine == st.Engine })
	if i >= 0 && (st.Update == nil || st.Update.ID != pending[i].ID) {
		v.Update = &runner.EngineUpdateState{ID: pending[i].ID, State: runner.EngineUpdateRequested, At: pending[i].RequestedAt}
	}
	return v
}

func (s *Server) handleEngineVersionsCheck(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	d := &s.engineVersions
	d.mu.Lock()
	wait := time.Until(d.lastManual.Add(updateCheckEvery))
	if wait <= 0 {
		d.lastManual = time.Now()
	}
	d.mu.Unlock()
	if wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
		writeErrKey(w, r, http.StatusTooManyRequests, "api.updates.errors.check_too_soon", "wait", wait.Round(time.Second).String())
		return
	}
	if err := d.manager.Check(context.WithoutCancel(r.Context())); apperr.KindOf(err) == apperr.KindConflict {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	s.writeEngineVersions(w, r, ws, http.StatusOK)
}

func (s *Server) handleSetEngineVersion(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Version string `json:"version"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	ws, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	name := r.PathValue("engine")
	finished := s.engineVersionAudit(r, name)
	err := s.engineVersions.manager.Update(r.Context(), name, body.Version, ws, func(err error) {
		if err != nil {
			finished("api.engine_versions.audit.failed", "failed", body.Version)
			return
		}
		finished("api.engine_versions.audit.updated", "ok", body.Version)
	})
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	s.writeEngineVersions(w, r, ws, http.StatusAccepted)
}

func (s *Server) handleResetEngineVersion(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	name := r.PathValue("engine")
	if err := s.engineVersions.manager.Reset(r.Context(), name); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	s.engineVersionAudit(r, name)("api.engine_versions.audit.reset", "reset", "")
	s.writeEngineVersions(w, r, ws, http.StatusOK)
}

func (s *Server) engineVersionAudit(r *http.Request, name string) func(key, result, version string) {
	req := r.Clone(context.WithoutCancel(r.Context()))
	return func(key, result, version string) {
		if s.auditStore == nil {
			return
		}
		s.auditStore.LogRequest(req, audit.KindEngineVersion, name, "install",
			i18n.Text(key, "engine", engine.LabelOf(name), "version", version),
			map[string]string{"engine": name, "version": version, "result": result})
	}
}

func (s *Server) handleUpdateRunnerEngine(w http.ResponseWriter, r *http.Request) {
	if !s.runnersReady(w, r) {
		return
	}
	ws, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	id, name := r.PathValue("id"), r.PathValue("engine")
	rn, err := s.runnerStore.Get(r.Context(), ws, id)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	inv, err := s.runnerStore.Inventory(r.Context(), ws, id)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	st := inv.Engine(name)
	switch {
	case rn.RevokedAt != nil:
		writeErrKey(w, r, http.StatusConflict, "api.runners.errors.runner_revoked", "runner", rn.Name)
		return
	case st == nil || !st.Installed:
		writeErrKey(w, r, http.StatusConflict, "api.engine_versions.errors.not_on_machine", "engine", name, "runner", rn.Name)
		return
	case !st.CanUpdate:
		writeErrKey(w, r, http.StatusConflict, "api.engine_versions.errors.runner_too_old", "engine", engine.LabelOf(name), "runner", rn.Name)
		return
	case !rn.Online:
		writeErrKey(w, r, http.StatusConflict, "api.engine_versions.errors.runner_offline", "runner", rn.Name)
		return
	}
	req, err := s.runnerStore.RequestEngineUpdate(r.Context(), id, name)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	if s.auditStore != nil {
		s.auditStore.LogRequestIn(r, ws, audit.KindRunnerEngineUpdate, id, "runner",
			i18n.Text("api.engine_versions.audit.machine", "engine", engine.LabelOf(name), "runner", rn.Name),
			map[string]string{"engine": name, "from": cliVersion.FindString(st.Version)})
	}
	writeJSON(w, http.StatusAccepted, engineMachine(rn, st, []runner.EngineUpdate{req}))
}

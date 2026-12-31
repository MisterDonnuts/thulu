package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type preferenceSpec struct {
	normalize func(raw []byte) (any, error)
}

var preferenceSpecs = map[string]preferenceSpec{
	"tasks.view":    {normalize: normalizeTasksView},
	"task.comments": {normalize: normalizeTaskComments},
	"task.diff":     {normalize: normalizeTaskDiff},
	"tests.crew":    {normalize: normalizeTestsCrew},
}

const maxPreferenceBody = 4 << 10

type tasksViewPref struct {
	Layout string `json:"layout"`
	Group  string `json:"group"`
	Sort   string `json:"sort"`
	Dir    string `json:"dir"`
}

var (
	tasksLayouts = []string{"board", "list"}
	tasksGroups  = []string{"none", "stage"}
	tasksSorts   = []string{"", "title", "stage", "status", "priority", "updated"}
	tasksDirs    = []string{"asc", "desc"}
)

type testsCrewPref struct {
	Recent []testsCrew `json:"recent"`
}

type testsCrew struct {
	Project  string         `json:"project"`
	Agent    string         `json:"agent"`
	Executor types.Executor `json:"executor"`
}

const maxTestsCrews = 12

func normalizeTestsCrew(raw []byte) (any, error) {
	var v testsCrewPref
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		return nil, apperr.WrapKind(apperr.KindInvalid, err, "api.server.errors.invalid_body")
	}
	out := testsCrewPref{Recent: []testsCrew{}}
	seen := map[string]bool{}
	for _, c := range v.Recent {
		if c.Project == "" || seen[c.Project] || len(out.Recent) == maxTestsCrews {
			continue
		}
		seen[c.Project] = true
		c.Executor = c.Executor.OrSame(func(string) bool { return true })
		out.Recent = append(out.Recent, c)
	}
	return out, nil
}

func normalizeTasksView(raw []byte) (any, error) {
	var v tasksViewPref
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		return nil, apperr.WrapKind(apperr.KindInvalid, err, "api.server.errors.invalid_body")
	}
	if dec.More() {
		return nil, apperr.Invalid("api.server.errors.invalid_body")
	}
	if v.Group == "" {
		v.Group = "none"
	}
	if v.Dir == "" {
		v.Dir = "asc"
	}
	for _, f := range []struct {
		name, value string
		allowed     []string
	}{
		{"layout", v.Layout, tasksLayouts},
		{"group", v.Group, tasksGroups},
		{"sort", v.Sort, tasksSorts},
		{"dir", v.Dir, tasksDirs},
	} {
		if !slices.Contains(f.allowed, f.value) {
			return nil, apperr.Invalid("api.preferences.errors.invalid_value",
				"field", f.name, "allowed", strings.Join(nonEmpty(f.allowed), ", "))
		}
	}
	return v, nil
}

type taskCommentsPref struct {
	Sort string `json:"sort"`
}

var taskCommentSorts = []string{"new", "old"}

func normalizeTaskComments(raw []byte) (any, error) {
	var v taskCommentsPref
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		return nil, apperr.WrapKind(apperr.KindInvalid, err, "api.server.errors.invalid_body")
	}
	if dec.More() {
		return nil, apperr.Invalid("api.server.errors.invalid_body")
	}
	if !slices.Contains(taskCommentSorts, v.Sort) {
		return nil, apperr.Invalid("api.preferences.errors.invalid_value",
			"field", "sort", "allowed", strings.Join(taskCommentSorts, ", "))
	}
	return v, nil
}

type taskDiffPref struct {
	Style string `json:"style"`
}

var taskDiffStyles = []string{"unified", "split"}

func normalizeTaskDiff(raw []byte) (any, error) {
	var v taskDiffPref
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		return nil, apperr.WrapKind(apperr.KindInvalid, err, "api.server.errors.invalid_body")
	}
	if dec.More() {
		return nil, apperr.Invalid("api.server.errors.invalid_body")
	}
	if !slices.Contains(taskDiffStyles, v.Style) {
		return nil, apperr.Invalid("api.preferences.errors.invalid_value",
			"field", "style", "allowed", strings.Join(taskDiffStyles, ", "))
	}
	return v, nil
}

func nonEmpty(xs []string) []string {
	out := make([]string, 0, len(xs))
	for _, x := range xs {
		if x != "" {
			out = append(out, x)
		}
	}
	return out
}

func preferenceOwner(w http.ResponseWriter, r *http.Request) (string, bool) {
	id, ok := personID(r.Context())
	if !ok {
		writeErrKey(w, r, http.StatusForbidden, "api.chats.errors.person_required",
			"what", i18n.TCtx(r.Context(), "api.preferences.labels.saving"))
		return "", false
	}
	return id, true
}

func (s *Server) handleGetPreferences(w http.ResponseWriter, r *http.Request) {
	owner, ok := preferenceOwner(w, r)
	if !ok {
		return
	}
	stored, err := s.authStore.Preferences(r.Context(), owner)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	out := map[string]any{}
	for key, raw := range stored {
		spec, known := preferenceSpecs[key]
		if !known {
			continue
		}
		if v, err := spec.normalize([]byte(raw)); err == nil {
			out[key] = v
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"preferences": out})
}

func (s *Server) handlePutPreference(w http.ResponseWriter, r *http.Request) {
	owner, ok := preferenceOwner(w, r)
	if !ok {
		return
	}
	key := r.PathValue("key")
	spec, known := preferenceSpecs[key]
	if !known {
		writeErrKey(w, r, http.StatusNotFound, "api.preferences.errors.unknown_key", "key", key)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPreferenceBody))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeErrKey(w, r, http.StatusRequestEntityTooLarge, "api.preferences.errors.too_large")
			return
		}
		writeError(w, r, http.StatusBadRequest, apperr.WrapKind(apperr.KindInvalid, err, "api.server.errors.invalid_body"))
		return
	}
	v, err := spec.normalize(raw)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	canon, err := json.Marshal(v)
	if err != nil {
		writeError(w, r, 0, err)
		return
	}
	if err := s.authStore.SetPreference(r.Context(), owner, key, string(canon)); err != nil {
		writeError(w, r, 0, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"key": key, "value": v})
}

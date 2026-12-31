package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/mcp"
	"github.com/MisterDonnuts/thulu/internal/types"
	"github.com/MisterDonnuts/thulu/internal/workshop"
)

var assistantCatalogWrites = map[string]bool{
	"POST /skills":                               true,
	"PATCH /skills/{name}":                       true,
	"DELETE /skills/{name}":                      true,
	"POST /skills/{name}/restore":                true,
	"PUT /skills/{name}/files/{path...}":         true,
	"DELETE /skills/{name}/files/{path...}":      true,
	"POST /skills/{name}/revisions/{id}/restore": true,
	"POST /workshop/plan":                        true,
	"POST /workshop/apply":                       true,
	"POST /agent-categories":                     true,
	"PATCH /agent-categories/{id}":               true,
	"DELETE /agent-categories/{id}":              true,
	"PUT /agent-categories/order":                true,
	"PUT /agent-categories/agents/{name}":        true,
	"POST /projects":                             true,
	"PATCH /projects/{id}":                       true,
	"DELETE /projects/{id}":                      true,
}

var releaseScopes = map[string]string{githubMCPServer: "deploy", octopusAPIServer: "release"}

var octopusToolScopes = mustToolScopes(octopusAPIServer)

func grantsRelease(mcpByStage map[string][]string) bool {
	for _, entries := range mcpByStage {
		for _, e := range mcp.ParseToolList(strings.Join(entries, ",")) {
			gated, watched := releaseScopes[e.Server]
			if !watched {
				continue
			}
			scopes := octopusToolScopes
			if e.Server == githubMCPServer {
				scopes = githubToolScopes
			}
			if slices.ContainsFunc(e.Tools, func(t string) bool { return t == gated || scopes[t] == gated }) {
				return true
			}
		}
	}
	return false
}

func assistantWriteRefused(r *http.Request, scope auth.RunScope) bool {
	if !scope.IsAssistant() || isReadMethod(r.Method) {
		return false
	}
	perm := auth.PermissionForRequest(r.Method, r.URL.Path)
	return (perm == auth.PermAgentsWrite || perm == auth.PermProjectsWrite) && !assistantCatalogWrites[r.Pattern]
}

func (s *Server) assistantHolds(w http.ResponseWriter, r *http.Request, route string) (held, ok bool) {
	if assistantWriteRefused(r, auth.APIKeyRunScope(r.Context())) {
		return false, true
	}
	if r.Method == http.MethodDelete {
		return true, true
	}
	name := r.PathValue("name")
	switch {
	case route == "/types", route == "/types/{name}/settings", route == "/projects", route == "/projects/{id}",
		route == "/workshop/apply", route == "/stages/{id}", route == boardTypesRoute:
		body, bodyOK := peekJSON(w, r)
		if !bodyOK {
			return false, false
		}
		return s.assistantBodyHeld(r, route, name, body), true
	case route == "/types/{name}/definition-revisions/{id}/restore":
		return true, true
	case strings.HasPrefix(route, "/types/{name}/"):
		return r.PathValue("path") == "docker-compose.yml" || s.guardedAgent(r, name), true
	case strings.HasPrefix(route, "/skills/{name}"):
		return s.guardedSkill(r, name), true
	}
	return false, true
}

func (s *Server) assistantBodyHeld(r *http.Request, route, name string, body []byte) bool {
	switch route {
	case "/types":
		var in struct {
			Kind     string `json:"kind"`
			Template string `json:"template"`
		}
		return json.Unmarshal(body, &in) == nil &&
			(types.ChatOnlyKind(strings.TrimSpace(in.Kind)) || (in.Template != "" && s.guardedAgent(r, in.Template)))
	case "/types/{name}/settings":
		var in struct {
			Kind       string              `json:"kind"`
			MCPByStage map[string][]string `json:"mcp_by_stage"`
		}
		if json.Unmarshal(body, &in) != nil {
			return s.guardedAgent(r, name)
		}
		return types.ChatOnlyKind(strings.TrimSpace(in.Kind)) || grantsRelease(in.MCPByStage) || s.guardedAgent(r, name)
	case "/projects":
		var in struct {
			CredentialID string `json:"github_credential_id"`
			Token        string `json:"github_token"`
			Installation int64  `json:"github_installation_id"`
		}
		return json.Unmarshal(body, &in) == nil && (in.CredentialID != "" || in.Token != "" || in.Installation != 0)
	case "/projects/{id}":
		return patchesProjectAccess(body)
	case "/workshop/apply":
		return s.workshopHeld(r, body)
	case "/stages/{id}":
		return s.dropsApprovals(r, body)
	case boardTypesRoute:
		return s.boardTypesMoves(r, body) > 0
	}
	return false
}

func patchesProjectAccess(body []byte) bool {
	var in map[string]json.RawMessage
	if json.Unmarshal(body, &in) != nil {
		return false
	}
	free := []string{"name", "description", "default_board_id", "stage_template"}
	for field := range in {
		if !slices.ContainsFunc(free, func(f string) bool { return strings.EqualFold(f, field) }) {
			return true
		}
	}
	return false
}

func (s *Server) guardedAgent(r *http.Request, name string) bool {
	at, found := s.agentTypeByName(auth.APIKeyWorkspace(r.Context()), name)
	return found && guardedDef(&at)
}

func guardedDef(at *types.AgentType) bool {
	return types.ChatOnlyKind(at.Kind) || grantsRelease(at.MCPByStage)
}

func (s *Server) guardedSkill(r *http.Request, name string) bool {
	src := s.agents(auth.APIKeyWorkspace(r.Context()))
	if src == nil {
		return false
	}
	all, err := src.All()
	if err != nil {
		return true
	}
	for i := range all {
		if !guardedDef(&all[i]) {
			continue
		}
		for _, skills := range all[i].SkillsByStage {
			if slices.Contains(skills, name) {
				return true
			}
		}
	}
	return false
}

func (s *Server) workshopHeld(r *http.Request, body []byte) bool {
	var in workshopRequest
	if json.Unmarshal(body, &in) != nil {
		return false
	}
	if len(in.Bundle) > 0 || in.FlowDefault {
		return true
	}
	if s.agentStore == nil {
		return false
	}
	st := workshop.StoreState{Store: s.agentStore, Tenant: auth.APIKeyWorkspace(r.Context())}
	set, plan, err := s.workshopPlan(r.Context(), st, in)
	if err != nil {
		return false
	}
	return slices.ContainsFunc(plan.Items, func(it workshop.Item) bool {
		if it.Resolution == workshop.ResolveKeep || it.Resolution == workshop.ResolveSkip {
			return false
		}
		switch it.Kind {
		case workshop.KindAgent:
			a, _ := set.Agent(it.Name)
			return guardedDef(&a.Def) || s.guardedAgent(r, it.Target)
		case workshop.KindSkill:
			return s.guardedSkill(r, it.Target)
		default:
			return it.Resolution == workshop.ResolveUpdate || it.Resolution == workshop.ResolveReplace
		}
	})
}

func (s *Server) dropsApprovals(r *http.Request, body []byte) bool {
	var p StagePatch
	if json.Unmarshal(body, &p) != nil || p.RequiredApprovals == nil || s.boards == nil {
		return false
	}
	boardID := r.URL.Query().Get("board")
	if boardID == "" {
		boardID = s.callerDefaultBoard(r)
	}
	stages := s.boards.Board(boardID).List()
	idx, found := lookupStage(stages, types.Stage(r.PathValue("id")))
	if !found {
		return false
	}
	for _, cur := range stages[idx].RequiredApprovals {
		i := slices.IndexFunc(*p.RequiredApprovals, func(a types.ApprovalRequirement) bool { return a.Key == cur.Key })
		if i < 0 {
			return true
		}
		next := (*p.RequiredApprovals)[i]
		if (cur.ResetOnChange && !next.ResetOnChange) || (cur.RequiredChecks && !next.RequiredChecks) ||
			!slices.Equal(cur.TaskTypes, next.TaskTypes) {
			return true
		}
	}
	return false
}

func peekBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHeldBody))
	if err != nil {
		writeErrKey(w, r, http.StatusRequestEntityTooLarge, "api.chats.errors.held_body_too_large")
		return nil, false
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	return body, true
}

func peekJSON(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	body, ok := peekBody(w, r)
	if ok && len(bytes.TrimSpace(body)) > 0 && !json.Valid(body) {
		writeErrKey(w, r, http.StatusBadRequest, "api.server.errors.invalid_body")
		return nil, false
	}
	return body, ok
}

func (s *Server) describeHeldCatalog(w http.ResponseWriter, r *http.Request, route string, body []byte) (string, bool) {
	name := r.PathValue("name")
	switch {
	case route == "/projects":
		var in struct {
			Name    string `json:"name"`
			RepoURL string `json:"repo_url"`
			Token   string `json:"github_token"`
		}
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		if in.Token != "" {
			writeErrKey(w, r, http.StatusBadRequest, "api.chats.errors.held_raw_token")
			return "", false
		}
		return i18n.Text("api.chats.labels.held_project_create", "project", in.Name, "repo", in.RepoURL), true
	case route == "/projects/{id}":
		p, ok := s.projectForCaller(w, r, r.PathValue("id"))
		if !ok {
			return "", false
		}
		if r.Method == http.MethodDelete {
			return i18n.Text("api.chats.labels.held_project_delete", "project", p.Name), true
		}
		var in map[string]json.RawMessage
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		fields := make([]string, 0, len(in))
		for f := range in {
			fields = append(fields, f)
		}
		slices.Sort(fields)
		return i18n.Text("api.chats.labels.held_project_update", "project", p.Name, "fields", strings.Join(fields, ", ")), true
	case route == "/workshop/apply":
		var in workshopRequest
		if err := decodeHeldBody(body, &in); err != nil {
			writeError(w, r, 0, err)
			return "", false
		}
		items := make([]string, 0, len(in.Items))
		for _, it := range in.Items {
			items = append(items, it.Name)
		}
		return i18n.Text("api.chats.labels.held_workshop", "items", strings.Join(items, ", ")), true
	case strings.HasPrefix(route, "/skills/{name}"):
		if r.Method == http.MethodDelete {
			return i18n.Text("api.chats.labels.held_skill_delete", "skill", name), true
		}
		return i18n.Text("api.chats.labels.held_skill_write", "skill", name), true
	case route == "/agent-categories/{id}":
		return i18n.Text("api.chats.labels.held_category_delete"), true
	}
	writeError(w, r, http.StatusForbidden, apperr.Forbidden("api.scope.errors.run_catalog_scope"))
	return "", false
}

package api

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/knowledge"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type knowledgeView struct {
	Rules        string          `json:"rules"`
	RulesMax     int             `json:"rules_max"`
	RulesUpdated *knowledgeStamp `json:"rules_updated,omitempty"`
	Docs         []knowledge.Doc `json:"docs"`
	Slug         string          `json:"slug"`
	Limits       knowledgeLimits `json:"limits"`
}

type knowledgeStamp struct {
	At time.Time `json:"at"`
	By string    `json:"by,omitempty"`
}

type knowledgeLimits struct {
	DocBytes    int `json:"doc_bytes"`
	Description int `json:"description"`
	Docs        int `json:"docs"`
}

func (s *Server) knowledgeProject(w http.ResponseWriter, r *http.Request) (*project.Project, *knowledge.Store, string, bool) {
	proj, ok := s.projectForCaller(w, r, r.PathValue("id"))
	if !ok {
		return nil, nil, "", false
	}
	if s.agentStore == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.knowledge.errors.no_store")
		return nil, nil, "", false
	}
	return proj, knowledge.New(s.agentStore), s.catalogTenant(r.Context(), proj.WorkspaceID), true
}

func (s *Server) handleGetProjectKnowledge(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	rules, err := store.Rules(r.Context(), tenant, proj.ID)
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	docs, err := store.Docs(r.Context(), tenant, proj.ID)
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	view := knowledgeView{
		Rules: string(rules.Body), RulesMax: knowledge.MaxRules, Docs: docs, Slug: knowledge.Slug(proj.Name),
		Limits: knowledgeLimits{DocBytes: knowledge.MaxDocBytes, Description: knowledge.MaxDescription, Docs: knowledge.MaxDocs},
	}
	if !rules.UpdatedAt.IsZero() {
		view.RulesUpdated = &knowledgeStamp{At: rules.UpdatedAt, By: rules.UpdatedBy}
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handlePutProjectRules(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	var body struct {
		Text string `json:"text"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	f, err := store.PutRules(r.Context(), tenant, proj.ID, body.Text, actorID(r))
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	s.auditContentChange(r, tenant, agentstore.KindProject, proj.ID, knowledge.RulesPath, agentstore.ActionUpdated, f.SHA)
	writeJSON(w, http.StatusOK, map[string]any{"rules": string(f.Body), "updated_at": f.UpdatedAt})
}

func (s *Server) handleGetProjectDoc(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	d, err := store.Doc(r.Context(), tenant, proj.ID, r.PathValue("name"))
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (s *Server) handlePutProjectDoc(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	var d knowledge.Doc
	if !decodeBody(w, r, &d) {
		return
	}
	d.Name = r.PathValue("name")
	saved, err := store.PutDoc(r.Context(), tenant, proj.ID, d, actorID(r))
	if err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	s.auditContentChange(r, tenant, agentstore.KindProject, proj.ID, knowledge.DocPath(saved.Name), agentstore.ActionUpdated, "")
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleDeleteProjectDoc(w http.ResponseWriter, r *http.Request) {
	proj, store, tenant, ok := s.knowledgeProject(w, r)
	if !ok {
		return
	}
	name := r.PathValue("name")
	if err := store.DeleteDoc(r.Context(), tenant, proj.ID, name, actorID(r)); err != nil {
		writeError(w, r, statusForStoreErr(err), err)
		return
	}
	s.auditContentChange(r, tenant, agentstore.KindProject, proj.ID, knowledge.DocPath(name), agentstore.ActionDeleted, "")
	writeStatus(w, "deleted")
}

func (s *Server) handleProjectKnowledgeRevisions(w http.ResponseWriter, r *http.Request) {
	if s.asKnowledgeOwner(w, r) {
		s.listRevisions(w, r, agentstore.KindProject)
	}
}

func (s *Server) handleProjectKnowledgeRevisionBody(w http.ResponseWriter, r *http.Request) {
	if s.asKnowledgeOwner(w, r) {
		s.revisionBody(w, r, agentstore.KindProject)
	}
}

func (s *Server) handleRestoreProjectKnowledgeRevision(w http.ResponseWriter, r *http.Request) {
	if s.asKnowledgeOwner(w, r) {
		s.restoreRevision(w, r, agentstore.KindProject)
	}
}

func (s *Server) asKnowledgeOwner(w http.ResponseWriter, r *http.Request) bool {
	proj, _, _, ok := s.knowledgeProject(w, r)
	if ok {
		r.SetPathValue("name", proj.ID)
		r.SetPathValue("id", r.PathValue("rid"))
	}
	return ok
}

func (s *Server) briefKnowledge(ctx context.Context, ws string, projectIDs []string) []knowledge.Project {
	if s.agentStore == nil || len(projectIDs) == 0 {
		return nil
	}
	store, tenant := knowledge.New(s.agentStore), s.catalogTenant(ctx, ws)
	out := make([]knowledge.Project, 0, len(projectIDs))
	for _, pid := range projectIDs {
		proj, err := s.projectStore.Get(ctx, pid)
		if err != nil || proj.WorkspaceID != ws {
			continue
		}
		item := knowledge.Project{Name: proj.Name, Slug: knowledge.Slug(proj.Name)}
		if rules, err := store.Rules(ctx, tenant, pid); err == nil {
			item.Rules = string(rules.Body)
		}
		if docs, err := store.Docs(ctx, tenant, pid); err == nil {
			item.Docs = docs
		}
		out = append(out, item)
	}
	return out
}

func (s *Server) writeBriefKnowledge(ctx context.Context, b *strings.Builder, t *task.Task) {
	b.WriteString(knowledge.BriefSection(s.briefKnowledge(ctx, t.WorkspaceID, t.ProjectIDs)))
}

type withProjectDocs struct {
	contentSource
	docs map[string][]contentFile
}

func (p withProjectDocs) Files(ctx context.Context, kind, owner string) ([]contentFile, error) {
	if files, ok := p.docs[owner]; ok && kind == agentstore.KindSkill {
		return files, nil
	}
	return p.contentSource.Files(ctx, kind, owner)
}

func (s *Server) bundleProjectDocs(
	ctx context.Context, ws, taskID, stage string, src contentSource, at types.AgentType,
) (contentSource, types.AgentType) {
	if taskID == "" || s.taskStore == nil {
		return src, at
	}
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil || t == nil || t.WorkspaceID != ws {
		return src, at
	}
	docs := map[string][]contentFile{}
	var names []string
	for _, p := range s.briefKnowledge(ctx, ws, t.ProjectIDs) {
		for i := range p.Docs {
			name, meta, prompt, err := knowledge.SkillFiles(p.Slug, &p.Docs[i])
			if err != nil {
				logx.Warn(err, "api.knowledge.log.doc_skill", "doc", p.Docs[i].Name)
				continue
			}
			if _, dup := docs[name]; dup || !safeComponent(name) {
				continue
			}
			docs[name] = []contentFile{{Path: "prompt.md", Body: prompt}, {Path: agentstore.SkillMetaFile, Body: meta}}
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return src, at
	}
	byStage := make(map[string][]string, len(at.SkillsByStage)+1)
	for k, v := range at.SkillsByStage {
		byStage[k] = v
	}
	byStage[stage] = append(slices.Clone(at.SkillsByStage[stage]), names...)
	at.SkillsByStage = byStage
	return withProjectDocs{contentSource: src, docs: docs}, at
}

package api

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) sandboxEnvs(ctx context.Context, ws string, projectIDs []string) []evidence.Environment {
	if s.evidenceStore == nil {
		return nil
	}
	var out []evidence.Environment
	for _, pid := range projectIDs {
		if env, err := s.evidenceStore.SandboxEnvironment(ctx, ws, pid); err == nil && len(env.Accounts) > 0 {
			out = append(out, *env)
		}
	}
	return out
}

func sandboxSecretEnv(envs []evidence.Environment, name string) string {
	for i := range envs {
		for _, a := range envs[i].Accounts {
			if slices.Contains(a.SecretNames, name) {
				return envs[i].ID
			}
		}
	}
	return ""
}

func (s *Server) writeBriefSandboxAccounts(r *http.Request, b *strings.Builder, t *task.Task) {
	if !agentRunOn(r, t) {
		return
	}
	var lines []string
	envs := s.sandboxEnvs(r.Context(), t.WorkspaceID, t.ProjectIDs)
	for i := range envs {
		for _, a := range envs[i].Accounts {
			lines = append(lines, i18n.Text("api.tasks.prompts.brief_sandbox_account_line",
				"name", a.Name, "secrets", strings.Join(a.SecretNames, ", ")))
		}
	}
	if len(lines) > 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_sandbox_accounts", "accounts", strings.Join(lines, "")))
	}
}

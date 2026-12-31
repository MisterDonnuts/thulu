package task

import (
	"testing"

	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/secrets"
)

func TestChosenEngineVersionsReachEveryContainer(t *testing.T) {
	key := engine.VersionEnv("claude-code")
	chosen := map[string]string{key: "9.9.9"}
	d := (&Dispatcher{}).WithEngineVersions(func() map[string]string { return chosen })
	d.llmResolver = resolverReturning(secrets.ResolvedLLM{
		Source: "binding", Engine: "claude-code", Credential: "sk-ant-api03-x",
	}, nil)

	env := map[string]string{"ENGINE": "claude-code"}
	if err := d.authorizeRun(t.Context(), env, taskLLMRun("ws-1", claudeAgent, "dev", &Task{WorkspaceID: "ws-1"})); err != nil {
		t.Fatal(err)
	}
	if env[key] != "9.9.9" {
		t.Errorf("a run got %s=%q, want the chosen version", key, env[key])
	}
	if got := d.LoginEgressEnv("claude-code")[key]; got != "9.9.9" {
		t.Errorf("a personal login got %s=%q, want the chosen version", key, got)
	}

	chosen = map[string]string{key: "10.0.0"}
	env = map[string]string{"ENGINE": "claude-code"}
	if err := d.authorizeRun(t.Context(), env, taskLLMRun("ws-1", claudeAgent, "dev", &Task{WorkspaceID: "ws-1"})); err != nil {
		t.Fatal(err)
	}
	if env[key] != "10.0.0" {
		t.Errorf("a run after an update got %q, want the new version without a restart", env[key])
	}
}

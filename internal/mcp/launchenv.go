package mcp

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/browserrun"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

const ForwardKeyEnv = "MCP_FORWARD_KEY"

const sandboxServer = "thulu-sandbox"

const SandboxServer = sandboxServer

func ApplyLaunchEnv(ctx context.Context, env map[string]string, f *Forwarder, browser browserrun.Config) {
	browser.PrepareAgentEnv(env)
	servers := LaunchServers(env, f)
	delete(env, ServersEnv)
	if len(servers) > 0 {
		if b, err := json.Marshal(servers); err == nil {
			env[ServersEnv] = string(b)
		}
	}
	applyLegacyEnv(env, servers)
	if f != nil {
		recordGrant(ctx, f.grantRecorder(), env)
	}
}

func PrepareMachineEnv(env map[string]string, perRunBrowser bool) (dropped bool) {
	env[runner.HostRunEnv] = "1"
	if !perRunBrowser || !browserrun.Granted(env["MCP_TOOLS"]) {
		return false
	}
	env["MCP_TOOLS"] = WithoutServer(env["MCP_TOOLS"], browserrun.ServerName)
	return true
}

func LaunchServers(env map[string]string, f *Forwarder) []ServerEntry {
	apiBase := strings.TrimSpace(env[browserrun.DaemonURLEnv])
	taskID, locale := env["TASK_ID"], env["OCTOPUS_LOCALE"]
	var out []ServerEntry
	for _, e := range ParseToolList(env["MCP_TOOLS"]) {
		switch {
		case e.Server == sandboxServer:
			if u := env[NameToEnvKey(sandboxServer)]; u != "" {
				out = append(out, ServerEntry{Name: e.Server, URL: WithQuery(u, RunQuery(taskID, locale, e)),
					Transport: TransportSSE, RunKey: true})
			}
		case e.Server == browserrun.ServerName && browserrun.Wanted(env):
			out = append(out, ServerEntry{Name: e.Server, URL: WithQuery(env[browserrun.URLEnv], RunQuery(taskID, locale, e)),
				Transport: TransportSSE, RunKey: true})
		default:
			if f == nil || apiBase == "" {
				continue
			}
			up, ok := f.Lookup(e.Server)
			if !ok {
				continue
			}
			out = append(out, ServerEntry{Name: e.Server, URL: ProxyURL(apiBase, e.Server),
				Transport: up.Transport, RunKey: true})
		}
	}
	return out
}

func applyLegacyEnv(env map[string]string, servers []ServerEntry) {
	var forward []string
	for _, s := range servers {
		if s.Transport != TransportSSE {
			continue
		}
		key := NameToEnvKey(s.Name)
		if _, ok := env[key]; !ok {
			env[key] = s.URL
		}
		if s.Name == browserrun.ServerName && browserrun.Wanted(env) {
			forward = append(forward, s.Name)
		}
	}
	if len(forward) > 0 {
		env[ForwardKeyEnv] = strings.Join(forward, ",")
	}
}

func recordGrant(ctx context.Context, r GrantRecorder, env map[string]string) {
	if r == nil {
		return
	}
	ref := env["CHAT_ID"]
	if ref == "" {
		ref = env["TASK_ID"]
	}
	agent, stage := env["AGENT_NAME"], env["STAGE"]
	if ref == "" || agent == "" || stage == "" {
		return
	}
	err := r.RecordRunGrant(ctx, ref, agent, stage, RunGrant{Tools: env["MCP_TOOLS"], Locale: env["OCTOPUS_LOCALE"],
		OnRunner: env[runner.HostRunEnv] == "1"})
	logx.Warn(err, "mcp.log.record_run_grant_failed", "run", ref)
}

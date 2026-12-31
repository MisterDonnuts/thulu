package tester

import (
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/browserrun"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type Run struct {
	Stage     string
	Recording *types.Executor
}

var recordingTools = []string{"evidence_drop_step", "evidence_get_take"}

func Executor(at *types.AgentType, run Run) types.Executor {
	if run.Recording != nil {
		return run.Recording.Normalize()
	}
	if at.IsTester() {
		return at.Tester.Executor.Normalize()
	}
	return types.Executor{}
}

func Wire(at *types.AgentType, run Run) *types.AgentType {
	if at == nil || (run.Recording == nil && !at.IsTester()) {
		return at
	}
	need := []string(nil)
	if run.Recording != nil {
		need = append(need, recordingTools...)
	}
	if !Executor(at, run).Same() {
		need = append(need, browserrun.DriveTool)
	}
	entries := at.MCPByStage[run.Stage]
	wired := types.MCPWired(entries, browserrun.ServerName)
	missing := missingTools(entries, need)
	if wired && len(missing) == 0 {
		return at
	}
	out := *at
	out.MCPByStage = make(map[string][]string, len(at.MCPByStage)+1)
	for k, v := range at.MCPByStage {
		out.MCPByStage[k] = slices.Clone(v)
	}
	if !wired {
		out.MCPByStage[run.Stage] = append(out.MCPByStage[run.Stage], browserrun.ServerName)
		return &out
	}
	for i, e := range out.MCPByStage[run.Stage] {
		if types.MCPServerName(e) == browserrun.ServerName {
			out.MCPByStage[run.Stage][i] = e + "+" + strings.Join(missing, "+")
		}
	}
	return &out
}

func missingTools(entries, need []string) []string {
	for _, e := range entries {
		if types.MCPServerName(e) != browserrun.ServerName {
			continue
		}
		tools := browserrun.GrantedTools(e)
		if tools == "" {
			return nil
		}
		granted := strings.Split(tools, ",")
		return slices.DeleteFunc(slices.Clone(need), func(tool string) bool { return slices.Contains(granted, tool) })
	}
	return nil
}

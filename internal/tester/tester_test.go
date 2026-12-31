package tester

import (
	"testing"

	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestWireGivesATesterItsBrowserInAnyStage(t *testing.T) {
	jev := types.Executor{Kind: types.ExecutorDecision, Provider: types.DecisionProviderJev}
	cases := []struct {
		name string
		at   types.AgentType
		run  Run
		want []string
	}{
		{"an agent that is no tester stays as it is", types.AgentType{MCPByStage: map[string][]string{"testing": {"octopus-api"}}},
			Run{Stage: "testing"}, []string{"octopus-api"}},
		{"a tester gets the browser", types.AgentType{Kind: types.AgentKindTester, MCPByStage: map[string][]string{"testing": {"octopus-api"}}},
			Run{Stage: "testing"}, []string{"octopus-api", "thulu-browser"}},
		{"a whole browser grant already has browser_drive", types.AgentType{Kind: types.AgentKindTester, Tester: types.Tester{Executor: jev},
			MCPByStage: map[string][]string{"testing": {"thulu-browser"}}}, Run{Stage: "testing"}, []string{"thulu-browser"}},
		{"a grant tool by tool gets browser_drive", types.AgentType{Kind: types.AgentKindTester, Tester: types.Tester{Executor: jev},
			MCPByStage: map[string][]string{"testing": {"thulu-browser@browser_click"}}}, Run{Stage: "testing"},
			[]string{"thulu-browser@browser_click+browser_drive"}},
		{"a tester that clicks itself needs no browser_drive", types.AgentType{Tester: types.Tester{On: true},
			MCPByStage: map[string][]string{"testing": {"thulu-browser@browser_click"}}}, Run{Stage: "testing"},
			[]string{"thulu-browser@browser_click"}},
		{"a recording chat gets its tools and the recording's executor", types.AgentType{
			MCPByStage: map[string][]string{"chat": {"thulu-browser@browser_click"}}}, Run{Stage: "chat", Recording: &jev},
			[]string{"thulu-browser@browser_click+evidence_drop_step+evidence_get_take+browser_drive"}},
	}
	for _, c := range cases {
		before := append([]string(nil), c.at.MCPByStage[c.run.Stage]...)
		got := Wire(&c.at, c.run).MCPByStage[c.run.Stage]
		if !equal(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
		if !equal(c.at.MCPByStage[c.run.Stage], before) {
			t.Errorf("%s: the agent passed in changed", c.name)
		}
	}
}

func TestExecutorPrefersTheRecordingsChoice(t *testing.T) {
	own := types.Executor{Kind: types.ExecutorModel, Engine: "codex", Model: "gpt-x"}
	at := &types.AgentType{Kind: types.AgentKindTester, Tester: types.Tester{Executor: own}}
	if got := Executor(at, Run{}); got != own {
		t.Errorf("own: %+v", got)
	}
	same := types.Executor{}
	if got := Executor(at, Run{Recording: &same}); !got.Same() {
		t.Errorf("the person chose the tester: %+v", got)
	}
	if got := Executor(&types.AgentType{Tester: types.Tester{Executor: own}}, Run{}); !got.Same() {
		t.Errorf("an agent that is no tester has an executor: %+v", got)
	}
}

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

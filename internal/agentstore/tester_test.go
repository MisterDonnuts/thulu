package agentstore

import (
	"testing"

	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestTesterRoundTripsAndExportsWithoutItsCredential(t *testing.T) {
	s, ctx := newStore(t)
	tester := types.Tester{On: true, Executor: types.Executor{Kind: types.ExecutorModel, Engine: "codex", Profile: "p1", Model: "gpt-5.4-mini"}}
	for name, v := range map[string]types.Tester{"qa": tester, "plain": {}} {
		if _, err := s.PutAgent(ctx, StarterTenant, Agent{AgentType: types.AgentType{Name: name, Tester: v}}, "t"); err != nil {
			t.Fatal(err)
		}
		got, err := s.GetAgent(ctx, StarterTenant, name)
		if err != nil || got.Tester != v {
			t.Fatalf("%s reads back %+v %v", name, got.Tester, err)
		}
	}
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE agents SET tester = ?::jsonb WHERE tenant_id = ? AND name = ?`),
		`{"on":true,"executor":{"kind":"swarm","engine":"new"}}`, StarterTenant, "qa"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.GetAgent(ctx, StarterTenant, "qa"); err != nil || !got.Tester.On {
		t.Fatalf("an executor of a newer version: %+v %v", got.Tester, err)
	}
}

func TestTesterMigrationMarksTheAgentsThatRecorded(t *testing.T) {
	s, ctx := newStore(t)
	chat := []types.Stage{types.StageChat}
	for name, at := range map[string]types.AgentType{
		"recorder": {ValidStages: chat, MCPByStage: map[string][]string{"chat": {"octopus-api@read", "thulu-browser@write"}}},
		"no-chat":  {ValidStages: []types.Stage{"testing"}, MCPByStage: map[string][]string{"chat": {"thulu-browser"}}},
		"no-web":   {ValidStages: chat, MCPByStage: map[string][]string{"chat": {"thulu-browser-x"}, "testing": {"thulu-browser"}}},
		"bare":     {ValidStages: chat},
	} {
		at.Name = name
		if _, err := s.PutAgent(ctx, StarterTenant, Agent{AgentType: at}, "t"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.db.ExecContext(ctx, testerMigration(0).SQL); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]bool{"recorder": true, "no-chat": false, "no-web": false, "bare": false} {
		if got, err := s.GetAgent(ctx, StarterTenant, name); err != nil || got.Tester.On != want {
			t.Errorf("%s: tester = %v %v, want %v", name, got.Tester.On, err, want)
		}
	}
}

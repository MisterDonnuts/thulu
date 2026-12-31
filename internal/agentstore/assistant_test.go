package agentstore

import (
	"errors"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestOneEnabledAssistantPerWorkspace(t *testing.T) {
	s, ctx := newStore(t)
	put := func(tenant, name string) error {
		_, err := s.PutAgent(ctx, tenant, Agent{AgentType: types.AgentType{
			Name: name, Type: name, Kind: types.AgentKindAssistant, ValidStages: []types.Stage{"chat"},
		}}, "test")
		return err
	}
	if err := put("ws-a", "helper"); err != nil {
		t.Fatal(err)
	}
	got, err := s.GetAgent(ctx, "ws-a", "helper")
	if err != nil || !got.IsAssistant() {
		t.Fatalf("stored agent = %+v, %v; want kind assistant", got.AgentType, err)
	}
	if err := put("ws-a", "helper"); err != nil {
		t.Fatalf("saving the same assistant again: %v", err)
	}
	if err := put("ws-a", "second"); !errors.Is(err, ErrAssistantExists) {
		t.Fatalf("second assistant in ws-a = %v, want ErrAssistantExists", err)
	}
	if err := put("ws-b", "second"); err != nil {
		t.Fatalf("another workspace keeps its own assistant: %v", err)
	}
	if err := s.SetDisabled(ctx, "ws-a", "helper", true); err != nil {
		t.Fatal(err)
	}
	if err := put("ws-a", "second"); err != nil {
		t.Fatalf("a disabled assistant leaves room for a new one: %v", err)
	}
}

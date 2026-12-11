package settings

import "context"

const AgentTurnsPerThreadKey = "agent_turns_per_thread"

const (
	DefaultAgentTurnsPerThread = 5
	MaxAgentTurnsPerThread     = 20
)

func ResolveAgentTurns(value *int) RunLimit {
	out := RunLimit{Default: DefaultAgentTurnsPerThread, Ceiling: MaxAgentTurnsPerThread, Effective: DefaultAgentTurnsPerThread}
	if value != nil && *value >= 1 && *value <= MaxAgentTurnsPerThread {
		v := *value
		out.Value, out.Effective = &v, v
	}
	return out
}

func (s *Store) WorkspaceAgentTurns(ctx context.Context, workspaceID string) (RunLimit, error) {
	value, err := s.workspaceInt(ctx, workspaceID, AgentTurnsPerThreadKey)
	if err != nil {
		return ResolveAgentTurns(nil), err
	}
	return ResolveAgentTurns(value), nil
}

func (s *Store) AgentTurnsPerThread(ctx context.Context, workspaceID string) int {
	limit, err := s.WorkspaceAgentTurns(ctx, workspaceID)
	if err != nil {
		return DefaultAgentTurnsPerThread
	}
	return limit.Effective
}

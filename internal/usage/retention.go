package usage

import (
	"context"
	"time"

	dbpkg "github.com/MisterDonnuts/thulu/internal/db"
)

func (s *Store) PruneSessions(ctx context.Context, cutoff time.Time) (sessions, toolEvents int64, err error) {
	day := utcMidnight(cutoff)
	toolEvents, err = dbpkg.DeleteBatched(ctx, s.db, "session_tool_events",
		`ts < ? AND NOT EXISTS (SELECT 1 FROM sessions s
			WHERE s.id = session_tool_events.session_id AND s.finished_at >= ?)`, day, day)
	if err != nil {
		return 0, toolEvents, err
	}
	for _, table := range []string{"session_calls", "session_cost_breakdown"} {
		if _, err = dbpkg.DeleteBatched(ctx, s.db, table,
			`NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = `+table+`.session_id AND s.finished_at >= ?)`, day); err != nil {
			return 0, toolEvents, err
		}
	}
	if _, err = dbpkg.DeleteBatched(ctx, s.db, "delegations", `created_at < ?`, day); err != nil {
		return 0, toolEvents, err
	}
	sessions, err = dbpkg.DeleteBatched(ctx, s.db, "sessions", `finished_at < ?`, day)
	return sessions, toolEvents, err
}

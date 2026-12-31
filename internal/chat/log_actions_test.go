package chat_test

import (
	"context"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/chat"
)

func TestMigrationMovesPendingActionsOutOfTheAssistantsLog(t *testing.T) {
	ctx := context.Background()
	db := tempDB(t)
	if _, err := chat.NewStore(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO chats (id, workspace_id, agent_type, owner, delegated_by, topic, archived_at) VALUES
		  ('log-a',   'ws-a', 'helper', 'user:1', 'ana',  'log',   NULL),
		  ('old-a',   'ws-a', 'helper', 'user:1', 'ana',  'inbox', now()),
		  ('inbox-a', 'ws-a', 'helper', 'user:1', 'ana',  'inbox', NULL),
		  ('inbox-b', 'ws-a', 'helper', 'user:2', 'beto', 'inbox', NULL),
		  ('log-c',   'ws-c', 'helper', 'user:3', 'caro', 'log',   NULL),
		  ('loose-a', 'ws-a', 'helper', 'user:1', 'ana',  '',      NULL);
		INSERT INTO chat_actions (id, chat_id, workspace_id, method, path, status, created_at) VALUES
		  ('waits',    'log-a',   'ws-a', 'DELETE', '/tasks/1', 'pending',   now()),
		  ('done',     'log-a',   'ws-a', 'DELETE', '/tasks/2', 'confirmed', now()),
		  ('no-inbox', 'log-c',   'ws-c', 'DELETE', '/tasks/3', 'pending',   now()),
		  ('loose',    'loose-a', 'ws-a', 'DELETE', '/tasks/4', 'pending',   now());
		DELETE FROM schema_migrations WHERE component = 'chats' AND id = 8;`); err != nil {
		t.Fatal(err)
	}
	if _, err := chat.NewStore(db); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"waits": "inbox-a", "done": "log-a", "no-inbox": "log-c", "loose": "loose-a"}
	for id, chatID := range want {
		var got string
		if err := db.QueryRowContext(ctx, `SELECT chat_id FROM chat_actions WHERE id = $1`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != chatID {
			t.Errorf("action %s is in %q, want %q", id, got, chatID)
		}
	}
}

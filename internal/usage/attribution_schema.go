package usage

import "github.com/MisterDonnuts/thulu/internal/migrate"

func attributionMigrations() []migrate.Migration {
	return []migrate.Migration{
		{ID: 34, SQL: `ALTER TABLE session_tool_events
			ADD COLUMN IF NOT EXISTS tool_use_id TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS parent_tool_use_id TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS mcp_server TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS result_bytes BIGINT NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS result_tokens BIGINT NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS args_tokens BIGINT NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS carried_calls INTEGER NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS weighted_tokens DOUBLE PRECISION NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS is_error BOOLEAN NOT NULL DEFAULT false,
			ADD COLUMN IF NOT EXISTS delegation_id TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS delegated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS attributed BOOLEAN NOT NULL DEFAULT false,
			ADD COLUMN IF NOT EXISTS input_summary TEXT NOT NULL DEFAULT ''`},

		{ID: 35, SQL: `ALTER TABLE sessions
			ADD COLUMN IF NOT EXISTS token_optimizer TEXT NOT NULL DEFAULT '',
			ADD COLUMN IF NOT EXISTS attribution_version INTEGER NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS api_calls INTEGER NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS base_tokens BIGINT NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS compactions INTEGER NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS unattributed_usd DOUBLE PRECISION NOT NULL DEFAULT 0`},

		{ID: 36, SQL: `CREATE TABLE IF NOT EXISTS session_calls (
			session_id         TEXT NOT NULL,
			idx                INTEGER NOT NULL,
			message_id         TEXT NOT NULL DEFAULT '',
			model              TEXT NOT NULL DEFAULT '',
			parent_tool_use_id TEXT NOT NULL DEFAULT '',
			input_tokens       BIGINT NOT NULL DEFAULT 0,
			cache_read         BIGINT NOT NULL DEFAULT 0,
			cache_creation     BIGINT NOT NULL DEFAULT 0,
			output_tokens      BIGINT NOT NULL DEFAULT 0,
			prompt_size        BIGINT NOT NULL DEFAULT 0,
			compaction         BOOLEAN NOT NULL DEFAULT false,
			ts                 TIMESTAMP,
			PRIMARY KEY (session_id, idx)
		)`},

		{ID: 37, SQL: `CREATE TABLE IF NOT EXISTS session_cost_breakdown (
			session_id      TEXT NOT NULL,
			category        TEXT NOT NULL,
			weighted_tokens DOUBLE PRECISION NOT NULL DEFAULT 0,
			cost_usd        DOUBLE PRECISION NOT NULL DEFAULT 0,
			PRIMARY KEY (session_id, category)
		)`},

		{ID: 38, SQL: `CREATE TABLE IF NOT EXISTS delegations (
			id             TEXT PRIMARY KEY,
			workspace_id   TEXT NOT NULL DEFAULT '',
			task_id        TEXT NOT NULL DEFAULT '',
			chat_id        TEXT NOT NULL DEFAULT '',
			agent          TEXT NOT NULL DEFAULT '',
			stage          TEXT NOT NULL DEFAULT '',
			kind           TEXT NOT NULL DEFAULT '',
			profile_id     TEXT NOT NULL DEFAULT '',
			provider       TEXT NOT NULL DEFAULT '',
			model          TEXT NOT NULL DEFAULT '',
			files          INTEGER NOT NULL DEFAULT 0,
			request_bytes  BIGINT NOT NULL DEFAULT 0,
			response_bytes BIGINT NOT NULL DEFAULT 0,
			input_tokens   BIGINT NOT NULL DEFAULT 0,
			output_tokens  BIGINT NOT NULL DEFAULT 0,
			cost_usd       DOUBLE PRECISION NOT NULL DEFAULT 0,
			cost_estimated BOOLEAN NOT NULL DEFAULT false,
			duration_ms    BIGINT NOT NULL DEFAULT 0,
			status         TEXT NOT NULL DEFAULT '',
			error_code     TEXT NOT NULL DEFAULT '',
			created_at     TIMESTAMP NOT NULL
		)`},
		{ID: 39, SQL: `CREATE INDEX IF NOT EXISTS delegations_workspace_created_idx ON delegations(workspace_id, created_at)`},
		{ID: 40, SQL: `CREATE INDEX IF NOT EXISTS delegations_task_idx ON delegations(task_id) WHERE task_id != ''`},
		{ID: 41, SQL: `CREATE INDEX IF NOT EXISTS tool_events_mcp_server_idx ON session_tool_events(mcp_server) WHERE mcp_server != ''`},
		{ID: 42, SQL: `UPDATE model_pricing SET in_per_mtok = n.i, out_per_mtok = n.o, cache_read_per_mtok = n.r,
				cache_creation_per_mtok = n.c, updated_at = CURRENT_TIMESTAMP
			FROM (VALUES ('opus', 15.0, 75.0, 4.0, 20.0, 0.20, 5.0),
				('claude-opus-4-7', 15.0, 75.0, 5.0, 25.0, 0.50, 6.25),
				('sonnet', 3.0, 15.0, 2.0, 10.0, 0.10, 2.50),
				('haiku', 1.0, 5.0, 0.10, 0.50, 0.01, 0.125)) AS n(model, old_i, old_o, i, o, r, c)
			WHERE model_pricing.model = n.model AND in_per_mtok = n.old_i AND out_per_mtok = n.old_o`},
		{ID: 43, SQL: `INSERT INTO model_pricing (model, in_per_mtok, out_per_mtok, cache_read_per_mtok, cache_creation_per_mtok)
			SELECT n.model, n.i, n.o, n.r, n.c FROM (VALUES ('claude-opus-5-6', 4.0, 20.0, 0.20, 5.0),
				('claude-opus-5-5', 4.0, 20.0, 0.20, 5.0),
				('claude-opus-5', 5.0, 25.0, 0.50, 6.25),
				('claude-opus-4-8', 5.0, 25.0, 0.50, 6.25),
				('claude-opus-4-6', 5.0, 25.0, 0.50, 6.25),
				('claude-sonnet-5-6', 2.0, 10.0, 0.10, 2.50),
				('claude-sonnet-5-5', 2.0, 10.0, 0.10, 2.50),
				('claude-sonnet-5', 2.0, 10.0, 0.20, 2.50),
				('claude-haiku-5-5', 0.10, 0.50, 0.01, 0.125),
				('claude-haiku-4-5', 1.0, 5.0, 0.10, 1.25)) AS n(model, i, o, r, c)
			WHERE EXISTS (SELECT 1 FROM model_pricing)
			ON CONFLICT (model) DO NOTHING`},
	}
}

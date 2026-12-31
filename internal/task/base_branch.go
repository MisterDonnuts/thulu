package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

var baseBranchesMigration = migrate.Migration{ID: 65, SQL: `ALTER TABLE tasks
			ADD COLUMN IF NOT EXISTS base_branches TEXT NOT NULL DEFAULT '{}'`}

func (s *Store) BaseBranch(ctx context.Context, projectID, taskID string) (string, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT r.base_branches FROM tasks t
		JOIN tasks r ON r.id = COALESCE(NULLIF(t.parent_id, ''), t.id) WHERE t.id = ?`), taskID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", apperr.Wrap(err, "task.errors.read_base_branch", "task", taskID)
	}
	var bases map[string]string
	if err := json.Unmarshal([]byte(raw), &bases); err != nil {
		return "", apperr.Wrap(err, "task.errors.read_base_branch", "task", taskID)
	}
	return bases[projectID], nil
}

type codeLocks struct {
	mu    sync.Mutex
	tasks map[string]*sync.Mutex
}

func (c *codeLocks) lock(taskID string) (unlock func()) {
	c.mu.Lock()
	if c.tasks == nil {
		c.tasks = map[string]*sync.Mutex{}
	}
	m, ok := c.tasks[taskID]
	if !ok {
		m = &sync.Mutex{}
		c.tasks[taskID] = m
	}
	c.mu.Unlock()
	m.Lock()
	return m.Unlock
}

func (d *Dispatcher) WithCodeLocked(taskID string, fn func() error) error {
	defer d.code.lock(taskID)()
	return fn()
}

func (d *Dispatcher) missingChosenBase(ctx context.Context, t *Task, stage Stage) error {
	if !d.needsWorktree(t, stage) {
		return nil
	}
	root := d.rootTask(ctx, t)
	for _, projectID := range t.ProjectIDs {
		if t.WorktreePaths[projectID] != "" || d.projectCodeOnRunner(ctx, projectID) {
			continue
		}
		if root.PRURLs[projectID] != "" && root.MergeSHAs[projectID] == "" {
			return apperr.Precondition("task.errors.pushed_branch_not_ready",
				"branch", root.BranchName, "project", d.projectName(ctx, projectID))
		}
		base, err := d.store.BaseBranch(ctx, projectID, t.ID)
		if err != nil {
			return err
		}
		if base != "" {
			return apperr.Precondition("task.errors.base_branch_not_ready",
				"branch", base, "project", d.projectName(ctx, projectID))
		}
	}
	return nil
}

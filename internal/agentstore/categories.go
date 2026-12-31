package agentstore

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

type Category struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Position int    `json:"position"`
}

type Categories struct {
	Categories []Category        `json:"categories"`
	Agents     map[string]string `json:"agents"`
}

const MaxCategoryName = 60

var (
	ErrCategoryName     error = apperr.Invalid("agentstore.errors.category_name")
	ErrCategoryExists   error = apperr.Conflict("agentstore.errors.category_exists")
	ErrCategoryNotFound error = apperr.NotFound("agentstore.errors.category_not_found")
	ErrCategoryOrder    error = apperr.Invalid("agentstore.errors.category_order")
)

func categoryMigration(id int) migrate.Migration {
	return migrate.Migration{ID: id, SQL: `
		CREATE TABLE IF NOT EXISTS agent_categories (
			tenant_id  TEXT NOT NULL,
			id         TEXT NOT NULL,
			name       TEXT NOT NULL,
			position   INTEGER NOT NULL DEFAULT 0,
			created_at TIMESTAMPTZ NOT NULL,
			PRIMARY KEY (tenant_id, id)
		);
		CREATE UNIQUE INDEX IF NOT EXISTS agent_categories_name ON agent_categories (tenant_id, lower(name));
		CREATE TABLE IF NOT EXISTS agent_category_members (
			tenant_id   TEXT NOT NULL,
			agent_name  TEXT NOT NULL,
			category_id TEXT NOT NULL,
			PRIMARY KEY (tenant_id, agent_name),
			FOREIGN KEY (tenant_id, category_id) REFERENCES agent_categories (tenant_id, id) ON DELETE CASCADE
		)`}
}

func categoryName(raw string) (string, error) {
	name := strings.Join(strings.Fields(raw), " ")
	if name == "" || utf8.RuneCountInString(name) > MaxCategoryName {
		return "", ErrCategoryName
	}
	return name, nil
}

func (s *Store) ListCategories(ctx context.Context, tenant string) (Categories, error) {
	out := Categories{Categories: []Category{}, Agents: map[string]string{}}
	rows, err := s.db.QueryContext(ctx, s.rb(
		`SELECT id, name, position FROM agent_categories WHERE tenant_id = ? ORDER BY position, lower(name)`), tenant)
	if err != nil {
		return out, apperr.Wrap(err, "agentstore.errors.categories")
	}
	defer rows.Close()
	for rows.Next() {
		var c Category
		if err = rows.Scan(&c.ID, &c.Name, &c.Position); err != nil {
			return out, apperr.Wrap(err, "agentstore.errors.categories")
		}
		out.Categories = append(out.Categories, c)
	}
	if err = rows.Err(); err != nil {
		return out, apperr.Wrap(err, "agentstore.errors.categories")
	}
	members, err := s.db.QueryContext(ctx, s.rb(
		`SELECT m.agent_name, m.category_id FROM agent_category_members m
		   JOIN agents a ON a.tenant_id = m.tenant_id AND a.name = m.agent_name AND a.disabled_at IS NULL
		  WHERE m.tenant_id = ?`), tenant)
	if err != nil {
		return out, apperr.Wrap(err, "agentstore.errors.categories")
	}
	defer members.Close()
	for members.Next() {
		var agent, id string
		if err = members.Scan(&agent, &id); err != nil {
			return out, apperr.Wrap(err, "agentstore.errors.categories")
		}
		out.Agents[agent] = id
	}
	return out, apperr.Wrap(members.Err(), "agentstore.errors.categories")
}

func (s *Store) CreateCategory(ctx context.Context, tenant, rawName string) (Category, error) {
	name, err := categoryName(rawName)
	if err != nil {
		return Category{}, err
	}
	c := Category{ID: newCategoryID(), Name: name}
	err = s.db.QueryRowContext(ctx, s.rb(
		`INSERT INTO agent_categories (tenant_id, id, name, position, created_at)
		 VALUES (?, ?, ?, (SELECT COALESCE(max(position), -1) + 1 FROM agent_categories WHERE tenant_id = ?), ?)
		 RETURNING position`), tenant, c.ID, name, tenant, time.Now().UTC()).Scan(&c.Position)
	if isUniqueViolation(err) {
		return Category{}, ErrCategoryExists
	}
	if err != nil {
		return Category{}, apperr.Wrap(err, "agentstore.errors.categories")
	}
	return c, nil
}

func (s *Store) RenameCategory(ctx context.Context, tenant, id, rawName string) error {
	name, err := categoryName(rawName)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, s.rb(
		`UPDATE agent_categories SET name = ? WHERE tenant_id = ? AND id = ?`), name, tenant, id)
	if isUniqueViolation(err) {
		return ErrCategoryExists
	}
	return oneRow(res, err)
}

func (s *Store) DeleteCategory(ctx context.Context, tenant, id string) error {
	res, err := s.db.ExecContext(ctx, s.rb(
		`DELETE FROM agent_categories WHERE tenant_id = ? AND id = ?`), tenant, id)
	return oneRow(res, err)
}

func (s *Store) ReorderCategories(ctx context.Context, tenant string, ids []string) error {
	cur, err := s.ListCategories(ctx, tenant)
	if err != nil {
		return err
	}
	if len(ids) != len(cur.Categories) {
		return ErrCategoryOrder
	}
	known := map[string]bool{}
	for _, c := range cur.Categories {
		known[c.ID] = true
	}
	for _, id := range ids {
		if !known[id] {
			return ErrCategoryOrder
		}
		delete(known, id)
	}
	return s.InTx(ctx, func(t *Tx) error {
		for i, id := range ids {
			if _, err := t.tx.ExecContext(ctx, s.rb(
				`UPDATE agent_categories SET position = ? WHERE tenant_id = ? AND id = ?`), i, tenant, id); err != nil {
				return apperr.Wrap(err, "agentstore.errors.categories")
			}
		}
		return nil
	})
}

func (s *Store) SetAgentCategory(ctx context.Context, tenant, agent, categoryID string) error {
	var one int
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT 1 FROM agents WHERE tenant_id = ? AND name = ? AND disabled_at IS NULL`), tenant, agent).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return apperr.Wrap(err, "agentstore.errors.categories")
	}
	if categoryID == "" {
		_, err = s.db.ExecContext(ctx, s.rb(
			`DELETE FROM agent_category_members WHERE tenant_id = ? AND agent_name = ?`), tenant, agent)
		return apperr.Wrap(err, "agentstore.errors.categories")
	}
	res, err := s.db.ExecContext(ctx, s.rb(
		`INSERT INTO agent_category_members (tenant_id, agent_name, category_id)
		 SELECT ?, ?, id FROM agent_categories WHERE tenant_id = ? AND id = ?
		 ON CONFLICT (tenant_id, agent_name) DO UPDATE SET category_id = EXCLUDED.category_id`),
		tenant, agent, tenant, categoryID)
	return oneRow(res, err)
}

func oneRow(res sql.Result, err error) error {
	if err != nil {
		return apperr.Wrap(err, "agentstore.errors.categories")
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return ErrCategoryNotFound
	}
	return nil
}

func newCategoryID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

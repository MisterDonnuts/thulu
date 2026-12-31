package chat

import (
	"context"
	"strings"
)

type Viewer struct {
	Owner     string
	Author    string
	RunChatID string
}

type Creator struct {
	Name  string
	Owner string
}

const SystemCreator = "system"

func (c *Chat) Personal() bool { return c.CreatedBy != SystemCreator }

func (c *Chat) VisibleTo(v Viewer) bool { return audienceOf(c).includes(v) }

type audience struct {
	shared    bool
	owner     string
	createdBy string
	chatID    string
}

func audienceOf(c *Chat) audience {
	if c == nil {
		return audience{}
	}
	return audience{shared: !c.Personal(), owner: c.Owner, createdBy: c.CreatedBy, chatID: c.ID}
}

func (a audience) includes(v Viewer) bool {
	switch {
	case a.shared:
		return true
	case v.RunChatID != "":
		return v.RunChatID == a.chatID
	case a.owner != "":
		return v.Owner != "" && v.Owner == a.owner
	case a.createdBy != "":
		return v.Author != "" && v.Author == a.createdBy
	default:
		return true
	}
}

func (c *Chat) Listed(v Viewer) bool { return c.Personal() && c.VisibleTo(v) }

func listedClause(v Viewer) (string, []any) {
	or := []string{`(owner = '' AND created_by = '')`}
	args := []any{SystemCreator}
	if v.Owner != "" {
		or = append(or, `owner = ?`)
		args = append(args, v.Owner)
	}
	if v.Author != "" {
		or = append(or, `(owner = '' AND created_by = ?)`)
		args = append(args, v.Author)
	}
	return "created_by <> ? AND (" + strings.Join(or, " OR ") + ")", args
}

func (s *Store) ListListed(ctx context.Context, workspaceID string, v Viewer, includeArchived bool) ([]Chat, error) {
	clause, args := listedClause(v)
	return s.listChats(ctx, workspaceID, "", "", includeArchived, clause, args...)
}

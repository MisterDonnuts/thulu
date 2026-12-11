package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

type CommentKind string

const (
	CommentPlain    CommentKind = "comment"
	CommentQuestion CommentKind = "question"
	CommentBlock    CommentKind = "block"
	CommentDecision CommentKind = "decision"
	CommentApproval CommentKind = "approval"
	CommentPause    CommentKind = "pause"
)

var commentKinds = map[CommentKind]bool{
	CommentPlain: true, CommentQuestion: true, CommentBlock: true, CommentDecision: true,
	CommentApproval: true, CommentPause: true,
}

func ValidCommentKind(k CommentKind) bool { return commentKinds[k] }

const (
	DecisionMove           = "move"
	DecisionSendBack       = "send_back"
	DecisionRelaunch       = "relaunch"
	DecisionWaive          = "waive"
	DecisionAccess         = "access"
	DecisionApprove        = "approve"
	DecisionRequestChanges = "request_changes"
	DecisionWaiveApproval  = "waive_approval"
)

type CommentMeta struct {
	Action    string   `json:"action,omitempty"`
	FromStage Stage    `json:"from_stage,omitempty"`
	ToStage   Stage    `json:"to_stage,omitempty"`
	Cases     []string `json:"cases,omitempty"`
	// decision: the names of the secrets an access grant stored, never their values.
	Secrets    []string `json:"secrets,omitempty"`
	ReportID   string   `json:"report_id,omitempty"`
	RunID      string   `json:"run_id,omitempty"`
	ApprovalID string   `json:"approval_id,omitempty"`
	Turns      int      `json:"turns,omitempty"`
}

func (m *CommentMeta) empty() bool {
	return m == nil || (m.Action == "" && m.FromStage == "" && m.ToStage == "" && len(m.Cases) == 0 &&
		len(m.Secrets) == 0 && m.ReportID == "" && m.RunID == "" && m.ApprovalID == "" && m.Turns == 0)
}

func encodeMeta(m *CommentMeta) string {
	if m.empty() {
		return ""
	}
	b, err := json.Marshal(m)
	if err != nil {
		return ""
	}
	return string(b)
}

func decodeMeta(s string) *CommentMeta {
	if s == "" {
		return nil
	}
	var m CommentMeta
	if json.Unmarshal([]byte(s), &m) != nil || m.empty() {
		return nil
	}
	return &m
}

func commentKindOr(k CommentKind) CommentKind {
	if k == "" {
		return CommentPlain
	}
	return k
}

// Shares the task store's single sequence with Migrations.
var commentKindMigration = migrate.Migration{ID: 53, SQL: `ALTER TABLE task_comments
			ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'comment',
			ADD COLUMN IF NOT EXISTS meta TEXT NOT NULL DEFAULT ''`}

type NewComment struct {
	TaskID   string
	ThreadID string
	Source   Source
	Author   string
	Body     string
	Note     *Note
	Kind     CommentKind
	Meta     *CommentMeta
}

func (s *Store) PostComment(ctx context.Context, in NewComment) (*Comment, error) {
	if !ValidCommentKind(commentKindOr(in.Kind)) {
		return nil, apperr.Invalid("task.errors.comment_kind", "kind", in.Kind)
	}
	c := &Comment{TaskID: in.TaskID, Source: in.Source, Author: in.Author, Body: in.Body,
		Kind: commentKindOr(in.Kind), Meta: in.Meta}
	if in.Note != nil {
		c.Body, c.Key, c.BodyI18n = in.Note.Text(), in.Note.Key, in.Note.Texts()
	}
	if in.ThreadID != "" {
		root, err := s.ThreadRoot(ctx, in.TaskID, in.ThreadID)
		switch {
		case err == nil:
			c.ParentID = root
		case !errors.Is(err, ErrNoSuchThread):
			return nil, err
		}
	}
	out, err := s.insertComment(ctx, c)
	if err == nil && c.ParentID != "" && in.Source == SourceUser && c.Kind != CommentDecision {
		s.reopenThread(ctx, in.TaskID, c.ParentID)
	}
	return out, err
}

func (s *Store) reopenThread(ctx context.Context, taskID, root string) {
	_, err := s.db.ExecContext(ctx, s.rb(
		`UPDATE task_comments SET resolved_at = NULL, resolved_by = '' WHERE id = ? AND resolved_at IS NOT NULL`), root)
	logx.Warn(err, "task.log.reopen_thread", "thread", root, "task", taskID)
}

func (s *Store) OpenStopThread(ctx context.Context, taskID string) (string, error) {
	var id string
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT id FROM task_comments
		  WHERE task_id = ? AND kind = ? AND parent_id = '' AND resolved_at IS NULL
		  ORDER BY created_at DESC, id DESC LIMIT 1`), taskID, string(CommentBlock)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", apperr.Wrap(err, "task.errors.open_stop_thread", "task", taskID)
	}
	return id, nil
}

func OpenStopThreadOf(comments []Comment) string {
	for i := len(comments) - 1; i >= 0; i-- {
		c := &comments[i]
		if c.Kind == CommentBlock && c.ParentID == "" && c.ResolvedAt == nil {
			return c.ID
		}
	}
	return ""
}

func ApprovalThreadOf(comments []Comment, approvalID string) string {
	for i := range comments {
		c := &comments[i]
		if c.Kind == CommentApproval && c.ParentID == "" && c.Meta != nil && c.Meta.ApprovalID == approvalID {
			return c.ID
		}
	}
	return ""
}

func (s *Store) ResolveStopThreads(ctx context.Context, taskID, by string) int {
	res, err := s.db.ExecContext(ctx, s.rb(
		`UPDATE task_comments SET resolved_at = ?, resolved_by = ?
		  WHERE task_id = ? AND kind = ? AND parent_id = '' AND resolved_at IS NULL`),
		time.Now().UTC(), by, taskID, string(CommentBlock))
	if err != nil {
		logx.Warn(err, "task.log.resolve_stop_threads", "task", taskID)
		return 0
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		s.notifyTask(ctx, taskID)
	}
	return int(n)
}

func (s *Store) resolveStopsWhenCasesClear(ctx context.Context, taskID, by string) {
	var blocked int
	if err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT count(*) FROM test_cases WHERE task_id = ? AND status = ?`), taskID, TestCaseBlocked).Scan(&blocked); err != nil {
		logx.Warn(err, "task.log.resolve_stop_threads", "task", taskID)
		return
	}
	if blocked > 0 {
		return
	}
	res, err := s.db.ExecContext(ctx, s.rb(
		`UPDATE task_comments SET resolved_at = ?, resolved_by = ?
		  WHERE task_id = ? AND kind = ? AND parent_id = '' AND resolved_at IS NULL
		    AND stage = (SELECT stage FROM tasks WHERE id = ?)`),
		time.Now().UTC(), by, taskID, string(CommentBlock), taskID)
	if err != nil {
		logx.Warn(err, "task.log.resolve_stop_threads", "task", taskID)
		return
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.notifyTask(ctx, taskID)
	}
}

const maxStopAskRunes = 400

func stopAsk(ask, body string) (text string, cut bool) {
	ask = strings.Join(strings.Fields(ask), " ")
	if ask != "" {
		if utf8.RuneCountInString(ask) <= maxStopAskRunes {
			return ask, false
		}
		return cutRunes(firstSentence(ask), maxStopAskRunes), true
	}
	return cutRunes(firstSentence(firstBodyParagraph(body)), maxStopAskRunes), false
}

func firstBodyParagraph(body string) string {
	var lines []string
	for line := range strings.SplitSeq(body, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			if len(lines) > 0 {
				break
			}
			continue
		}
		line = strings.TrimSpace(strings.TrimLeft(line, ">*- "))
		if line == "" {
			if len(lines) > 0 {
				break
			}
			continue
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, " ")
}

func firstSentence(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	for i, r := range s {
		if r != '.' && r != '!' && r != '?' {
			continue
		}
		next := i + 1
		if next >= len(s) || s[next] == ' ' {
			return s[:next]
		}
	}
	return s
}

func leftStage(raw string) bool {
	var p map[string]any
	if json.Unmarshal([]byte(raw), &p) != nil {
		return false
	}
	from, to := payloadString(p, "from"), payloadString(p, "to")
	return to != "" && from != to
}

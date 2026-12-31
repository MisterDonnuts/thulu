package chat

import (
	"time"

	"github.com/MisterDonnuts/thulu/internal/syncx"
)

type EventType string

const (
	EventChatCreated   EventType = "chat_created"
	EventChatUpdated   EventType = "chat_updated"
	EventChatDeleted   EventType = "chat_deleted"
	EventMessageAdded  EventType = "message_added"
	EventTurnStarted   EventType = "turn_started"
	EventTurnFinished  EventType = "turn_finished"
	EventTurnFailed    EventType = "turn_failed"
	EventActionPending EventType = "action_pending"
	EventActionDecided EventType = "action_decided"
	EventQueueChanged  EventType = "queue_changed"
)

type QueuedMessage struct {
	ID        string    `json:"id"`
	Author    string    `json:"author"`
	Text      string    `json:"text"`
	CreatedAt time.Time `json:"created_at"`
}

type Event struct {
	Type        EventType       `json:"type"`
	ChatID      string          `json:"chat_id"`
	WorkspaceID string          `json:"workspace_id"`
	TaskID      string          `json:"task_id,omitempty"`
	TurnID      string          `json:"turn_id,omitempty"`
	Chat        *Chat           `json:"chat,omitempty"`
	Message     *Message        `json:"message,omitempty"`
	Err         string          `json:"error,omitempty"`
	Action      *Action         `json:"action,omitempty"`
	Queue       []QueuedMessage `json:"queue,omitempty"`

	audience *audience
}

func (e Event) For(c *Chat) Event {
	e.ChatID, e.WorkspaceID, e.TaskID = c.ID, c.WorkspaceID, c.TaskID
	a := audienceOf(c)
	e.audience = &a
	return e
}

func (e Event) VisibleTo(v Viewer) bool { return e.audience != nil && e.audience.includes(v) }

func (e Event) Listed(v Viewer) bool { return e.VisibleTo(v) && !e.audience.shared }

type Bus = syncx.Bus[Event]

func NewBus() *Bus { return syncx.NewBus[Event]() }

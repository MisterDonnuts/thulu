package learning

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
)

type TargetType string

const (
	TargetProjectRule    TargetType = "project_rule"
	TargetProjectDoc     TargetType = "project_doc"
	TargetSkill          TargetType = "skill"
	TargetGatesProfile   TargetType = "gates_profile"
	TargetAgentPrompt    TargetType = "agent_prompt"
	TargetTeamConvention TargetType = "team_convention"
)

var TargetTypes = []TargetType{
	TargetProjectRule, TargetProjectDoc, TargetSkill, TargetGatesProfile, TargetAgentPrompt, TargetTeamConvention,
}

func (t TargetType) Applies() bool {
	return t == TargetProjectRule || t == TargetProjectDoc || t == TargetSkill
}

const (
	OpCreate  = "create"
	OpPatch   = "patch"
	OpDelete  = "delete"
	OpSuggest = "suggest"
)

const (
	StatusPending  = "pending"
	StatusApproved = "approved"
	StatusRejected = "rejected"
	StatusExpired  = "expired"
)

const (
	ConfidenceHigh = "high"
	ConfidenceLow  = "low"
)

const (
	WarnInjection = "injection"
	WarnExternal  = "external_origin"
	WarnHost      = "unknown_host"
)

const ProposalTTL = 30 * 24 * time.Hour

type Proposal struct {
	ID          string     `json:"id"`
	WorkspaceID string     `json:"workspace_id"`
	ReviewID    string     `json:"review_id,omitempty"`
	TaskIDs     []string   `json:"task_ids"`
	TargetType  TargetType `json:"target_type"`
	Target      string     `json:"target"`
	Name        string     `json:"name,omitempty"`
	Operation   string     `json:"operation"`
	Title       string     `json:"title"`
	Description string     `json:"description,omitempty"`
	OldText     string     `json:"old_text,omitempty"`
	NewText     string     `json:"new_text"`
	Rationale   string     `json:"rationale"`
	Signals     []Signal   `json:"signals"`
	Confidence  string     `json:"confidence"`
	Warnings    []string   `json:"warnings"`
	Status      string     `json:"status"`
	Reason      string     `json:"reason,omitempty"`
	SeenIn      int        `json:"seen_in"`
	TextHash    string     `json:"-"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	DecidedAt   *time.Time `json:"decided_at,omitempty"`
	DecidedBy   string     `json:"decided_by,omitempty"`
	Applied     int64      `json:"applied_revision,omitempty"`
	ExpiresAt   time.Time  `json:"expires_at"`
	Recurred    *int       `json:"recurred,omitempty"`
}

func HashText(t TargetType, target, name, text string) string {
	sum := sha256.Sum256([]byte(string(t) + "\x00" + target + "\x00" + name + "\x00" + normalize(text)))
	return hex.EncodeToString(sum[:])
}

func Alike(a, b string) bool {
	ta, tb := Terms(a), Terms(b)
	if len(ta) == 0 || len(tb) == 0 {
		return strings.TrimSpace(a) == strings.TrimSpace(b)
	}
	return overlap(ta, tb) >= 0.7 && overlap(tb, ta) >= 0.7
}

func (p *Proposal) FingerprintSet() []string {
	var out []string
	for i := range p.Signals {
		if fp := p.Signals[i].Fingerprint; fp != "" {
			out = append(out, fp)
		}
	}
	return out
}

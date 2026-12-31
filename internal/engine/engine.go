package engine

import (
	"context"
	"io"
	"iter"
	"os"
	"strings"
	"time"
)

func MatchKeyKind(kinds []KeyKind, key string) (KeyKind, bool) {
	for _, k := range kinds {
		if k.Prefix == "" {
			continue
		}
		if strings.HasPrefix(key, k.Prefix) {
			return k, true
		}
	}
	return KeyKind{}, false
}

func KeyKindByID(kinds []KeyKind, id string) (KeyKind, bool) {
	for _, k := range kinds {
		if k.ID == id {
			return k, true
		}
	}
	return KeyKind{}, false
}

type Engine interface {
	Name() string

	ParseStream(r io.Reader) iter.Seq[Event]

	AuthEnv(ctx context.Context) []string

	Capabilities() Capabilities
}

type localizedEngine interface {
	CapabilitiesIn(ctx context.Context) Capabilities
}

func CapabilitiesIn(ctx context.Context, e Engine) Capabilities {
	if le, ok := e.(localizedEngine); ok {
		return le.CapabilitiesIn(ctx)
	}
	return e.Capabilities()
}

type CLI struct {
	Package string
	Version string
	Binary  string
}

func VersionEnv(name string) string {
	return "OCTOPUS_ENGINE_VERSION_" + strings.ToUpper(strings.ReplaceAll(name, "-", "_"))
}

func LabelOf(name string) string {
	if eng, err := Get(name); err == nil {
		if l := eng.Capabilities().Label; l != "" {
			return l
		}
	}
	return name
}

type Capabilities struct {
	CLI CLI

	ResumableSessions bool

	StreamJSON bool

	StreamingInput bool

	EffortFlag bool

	MCP bool

	Skills bool

	Models []string

	DefaultModel string

	ExecutorModel string

	Answers bool

	TurnBudget bool

	Pricing []ModelPrice

	Label string

	Provider string

	APIProviders []string

	ProviderEnv string

	KeyKinds []KeyKind

	BaseURLEnv string

	OrgIDEnv string

	AuthorizationEnv string

	CloudProviders []string

	CloudEnv func(CloudConfig) map[string]string

	CloudGatewayEnv func(cfg CloudConfig, runToken string) map[string]string

	FederationEnv func(cfg FederationConfig, identityToken string) map[string]string

	FederationAudience string

	NonessentialTrafficEnv map[string]string

	PersonalLogin *PersonalLogin

	MachineLogin *MachineLogin
}

type ModelPrice struct {
	Model              string
	InPerMTok          float64
	OutPerMTok         float64
	CacheReadPerMTok   float64
	CacheCreatePerMTok float64

	Family bool
}

type KeyKind struct {
	ID string

	Label string

	Prefix string

	EnvVars []string

	Clears []string

	NoGateway bool

	OwnerOnly bool

	Federated bool

	KubeOptIn string
}

func (k KeyKind) Usable() bool {
	if k.KubeOptIn == "" || !strings.EqualFold(strings.TrimSpace(os.Getenv("OCTOPUS_AGENT_RUNTIME")), "kubernetes") {
		return true
	}
	switch strings.ToLower(strings.TrimSpace(os.Getenv(k.KubeOptIn))) {
	case "1", "true", "yes":
		return true
	}
	return false
}

type EventKind int

const (
	EventUnknown EventKind = iota

	EventInit

	EventAssistant

	EventRateLimit

	EventResult

	EventToolUse

	EventToolResult

	EventUserMessage
)

type Event struct {
	Kind EventKind

	Model string

	TS time.Time

	MessageID       string
	ParentToolUseID string
	OutputBytes     int

	SessionID string

	Usage *Usage

	RateLimit *RateLimit

	SessionMode string

	Result         string
	IsError        bool
	Outcome        string
	DurationMs     int64
	NumTurns       int
	CostUSD        float64
	StopReason     string
	APIError       bool
	APIErrorStatus int

	ToolName  string
	ToolInput map[string]any
	ToolUseID string

	ResultBytes int
	ResultHead  string
	ResultTail  string
	Synthetic   bool

	ModelUsage []ModelUsage
}

const ResultTailBytes = 2048

const ResultHeadBytes = 512

type ModelUsage struct {
	Model         string
	InputTokens   int
	OutputTokens  int
	CacheRead     int
	CacheCreation int
	CostUSD       float64
}

type Usage struct {
	InputTokens     int
	OutputTokens    int
	CacheRead       int
	CacheCreation   int
	CacheCreation1h int
	ServiceTier     string
}

func (u Usage) PromptSize() int {
	return u.InputTokens + u.CacheRead + u.CacheCreation
}

type RateLimit struct {
	Status        string
	ResetsAt      int64
	RateLimitType string
	Utilization   float64
	IsOverage     bool
}

func LineTimestamp(prefix string) time.Time {
	prefix = strings.TrimSpace(prefix)
	if prefix == "" {
		return time.Time{}
	}
	if i := strings.IndexByte(prefix, ' '); i >= 0 {
		prefix = prefix[:i]
	}
	ts, err := time.Parse(time.RFC3339Nano, prefix)
	if err != nil {
		return time.Time{}
	}
	return ts.UTC()
}

package runner

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/engine"
)

const (
	ProtocolFolders      = 1
	ProtocolDaemonCode   = 2
	ProtocolSteer        = 2
	ProtocolChatTurn     = 2
	ProtocolDiffSnapshot = 3
	ProtocolVersion      = 3
)

func AcceptedProtocol(header string) int {
	v, err := strconv.Atoi(strings.TrimSpace(header))
	if err != nil || v < ProtocolFolders || v > ProtocolVersion {
		return 0
	}
	return v
}

const ProtocolHeader = "X-Octopus-Runner-Protocol"

const (
	RegistrationPrefix = "ornreg_"
	CredentialPrefix   = "orn_"
)

const ContainerPrefix = "runner-"

func IsRunnerRun(runID string) bool { return strings.HasPrefix(runID, ContainerPrefix) }

func JobIDFromRun(runID string) string { return strings.TrimPrefix(runID, ContainerPrefix) }

func RunIDForJob(jobID string) string { return ContainerPrefix + jobID }

const (
	StateQueued   = "queued"
	StateRunning  = "running"
	StateFinished = "finished"
	StateLost     = "lost"
)

const (
	ExitLost     = 125
	ExitCanceled = 130
)

const (
	DefaultLease        = 60 * time.Second
	DefaultHeartbeat    = 15 * time.Second
	DefaultClaimTimeout = 10 * time.Minute
	ClaimWait           = 25 * time.Second
)

const ChatTurnHeartbeat = time.Second

const SourceRunnerLogin = engine.LLMSourceRunnerLogin

const HostRunEnv = "OCTOPUS_HOST_RUN"

const RunnerIDEnv = "OCTOPUS_RUNNER_ID"

const RunIDEnv = "THULU_RUN_ID"

const SteerEnabledEnv = "STEER_ENABLED"

type Runner struct {
	ID          string     `json:"id"`
	WorkspaceID string     `json:"workspace_id"`
	Name        string     `json:"name"`
	Hostname    string     `json:"hostname,omitempty"`
	Version     string     `json:"version,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	CreatedBy   string     `json:"created_by,omitempty"`
	LastSeenAt  *time.Time `json:"last_seen_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
	Online      bool       `json:"online"`
	Protocol    int        `json:"protocol"`
}

type Job struct {
	ID          string
	RunnerID    string
	WorkspaceID string
	TaskID      string
	ProjectID   string
	InstanceID  string
	AgentName   string
	AgentType   string
	Engine      string
	Stage       string
	LaunchKind  string
	State       string
	Cancel      bool
	ExitCode    *int
	Result      FinishRequest
	CreatedAt   time.Time
	ClaimedAt   *time.Time
	FinishedAt  *time.Time
	Reaped      bool
	Spec        JobSpec
}

func (j *Job) RunID() string { return RunIDForJob(j.ID) }

func (j *Job) Done() bool { return j.State == StateFinished || j.State == StateLost }

func (j *Job) ChatTurn() bool { return j.LaunchKind == LaunchKindChatTurn }

type JobSpec struct {
	ID              string            `json:"id"`
	InstanceID      string            `json:"instance_id"`
	TaskID          string            `json:"task_id"`
	Stage           string            `json:"stage"`
	AgentName       string            `json:"agent_name"`
	LaunchKind      string            `json:"launch_kind,omitempty"`
	ReadOnly        bool              `json:"read_only,omitempty"`
	Env             map[string]string `json:"env"`
	Projects        []JobProject      `json:"projects"`
	ChatID          string            `json:"chat_id,omitempty"`
	Stdin           string            `json:"stdin,omitempty"`
	StreamStdout    bool              `json:"stream_stdout,omitempty"`
	ResultRef       string            `json:"result_ref,omitempty"`
	TestLock        *TestLock         `json:"test_lock,omitempty"`
	ReturnBase      map[string]string `json:"return_base,omitempty"`
	DeadlineSeconds int               `json:"deadline_seconds,omitempty"`
	MemoryLimitMB   int               `json:"memory_limit_mb,omitempty"`
}

func (s JobSpec) SelfContained() bool {
	if len(s.Projects) == 0 {
		return false
	}
	for i := range s.Projects {
		p := &s.Projects[i]
		if p.Path == "" && !p.FromDaemon() {
			return false
		}
	}
	return true
}

func (s JobSpec) MinProtocol() int {
	need := ProtocolFolders
	if s.Env[SteerEnabledEnv] == "1" {
		need = ProtocolSteer
	}
	if s.ChatTurn() {
		need = max(need, ProtocolChatTurn)
	}
	for i := range s.Projects {
		p := &s.Projects[i]
		if p.FromDaemon() {
			return max(need, ProtocolDaemonCode)
		}
	}
	return need
}

const LaunchKindChatTurn = "chat_turn"

const ChatTurnOutput = "turn.jsonl"

const StdoutOffsetParam = "offset"

func (s JobSpec) ChatTurn() bool { return s.LaunchKind == LaunchKindChatTurn }

func (s JobSpec) Heartbeat() time.Duration {
	if s.ChatTurn() {
		return ChatTurnHeartbeat
	}
	return DefaultHeartbeat
}

const SourceDaemon = "daemon"

type JobProject struct {
	ID            string          `json:"id"`
	Name          string          `json:"name"`
	DefaultBranch string          `json:"default_branch"`
	Branch        string          `json:"branch"`
	RepoURL       string          `json:"repo_url,omitempty"`
	Path          string          `json:"path,omitempty"`
	Push          bool            `json:"push,omitempty"`
	Source        string          `json:"source,omitempty"`
	GatesProfile  json.RawMessage `json:"gates_profile,omitempty"`
	DiffSnapshot  bool            `json:"diff_snapshot,omitempty"`
	DiffFrom      []string        `json:"diff_from,omitempty"`
}

const DiffSnapshotPath = "diff"

const MaxDiffFrom = 5

func (p JobProject) FromDaemon() bool { return p.Source == SourceDaemon }

type RegisterRequest struct {
	Token    string `json:"token"`
	Hostname string `json:"hostname,omitempty"`
	Version  string `json:"version,omitempty"`
}

type RegisterResponse struct {
	RunnerID    string `json:"runner_id"`
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
	Credential  string `json:"credential"`
}

type ClaimRequest struct {
	Projects []string `json:"projects,omitempty"`
	Version  string   `json:"version,omitempty"`
	Kinds    []string `json:"kinds,omitempty"`
}

const (
	ClaimRun  = "run"
	ClaimChat = "chat"
)

type ClaimResponse struct {
	Job              *JobSpec `json:"job,omitempty"`
	LeaseSeconds     int      `json:"lease_seconds,omitempty"`
	HeartbeatSeconds int      `json:"heartbeat_seconds,omitempty"`
}

type HeartbeatResponse struct {
	Cancel       bool `json:"cancel"`
	LeaseSeconds int  `json:"lease_seconds"`
}

type SteerRequest struct {
	Acks []SteerAck `json:"acks,omitempty"`
}

type SteerAck struct {
	ID     string `json:"id"`
	Result string `json:"result"`
}

type SteerResponse struct {
	Messages []SteerMessage `json:"messages,omitempty"`
	Done     bool           `json:"done,omitempty"`
}

type SteerMessage struct {
	ID   string `json:"id"`
	Line string `json:"line"`
}

const (
	SteerAppended = "appended"
	SteerSealed   = "sealed"
	SteerLocked   = "locked"
	SteerFailed   = "error"
)

const MaxSteerLine = 256 << 10

type FinishRequest struct {
	ExitCode       int             `json:"exit_code"`
	Pushed         []PushedBranch  `json:"pushed,omitempty"`
	Error          string          `json:"error,omitempty"`
	Warnings       []string        `json:"warnings,omitempty"`
	OutputsSkipped []SkippedOutput `json:"outputs_skipped,omitempty"`
	OutputsError   string          `json:"outputs_error,omitempty"`
	TestFiles      []TestFiles     `json:"test_files,omitempty"`
	Heads          []ProjectHead   `json:"heads,omitempty"`
	StopReason     string          `json:"stop_reason,omitempty"`
}

const (
	StopDeadline         = "deadline"
	StopDaemonLost       = "daemon_lost"
	StopMemoryLimit      = "memory_limit"
	StopMachineLowMemory = "machine_low_memory"
	StopMachineLowDisk   = "machine_low_disk"
)

type OutputsResponse struct {
	Skipped []SkippedOutput `json:"skipped,omitempty"`
}

type PushedBranch struct {
	ProjectID string `json:"project_id"`
	Branch    string `json:"branch"`
	Commit    string `json:"commit,omitempty"`
	Remote    string `json:"remote,omitempty"`
}

func newSecret(prefix string) string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func NewJobID() string { return newID() }

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func hashSecret(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(h[:])
}

type WorktreesResponse struct {
	Projects map[string][]string `json:"projects"`
}

type Inventory struct {
	Roots      []string          `json:"roots"`
	Repos      []InventoryRepo   `json:"repos"`
	Mapped     map[string]string `json:"mapped,omitempty"`
	Truncated  bool              `json:"truncated,omitempty"`
	ScannedAt  time.Time         `json:"scanned_at"`
	Engines    []EngineState     `json:"engines,omitempty"`
	LocalTools *LocalToolsState  `json:"local_tools,omitempty"`
	Admission  *AdmissionState   `json:"admission,omitempty"`
}

const (
	AdmissionAccepting       = "accepting"
	AdmissionPausedLowMemory = "paused_low_memory"
	AdmissionPausedLowDisk   = "paused_low_disk"
)

type AdmissionState struct {
	State       string    `json:"state"`
	AvailableMB int64     `json:"available_mb,omitempty"`
	MinFreeMB   int64     `json:"min_free_mb,omitempty"`
	Since       time.Time `json:"since"`
}

const (
	LocalToolsThulu    = "thulu"
	LocalToolsSelected = "selected"
	LocalToolsAll      = "all"
)

type LocalToolsState struct {
	Mode           string   `json:"mode"`
	MCP            []string `json:"mcp,omitempty"`
	BypassDisabled bool     `json:"bypass_disabled,omitempty"`
	AllowedTools   int      `json:"allowed_tools,omitempty"`
}

type EngineState struct {
	Engine    string             `json:"engine"`
	Installed bool               `json:"installed"`
	Version   string             `json:"version,omitempty"`
	LoggedIn  bool               `json:"logged_in"`
	Email     string             `json:"email,omitempty"`
	Org       string             `json:"org,omitempty"`
	Method    string             `json:"method,omitempty"`
	Error     string             `json:"error,omitempty"`
	CheckedAt time.Time          `json:"checked_at"`
	CanUpdate bool               `json:"can_update,omitempty"`
	Update    *EngineUpdateState `json:"update,omitempty"`
}

type EngineUpdate struct {
	ID          string    `json:"id"`
	Engine      string    `json:"engine"`
	RequestedAt time.Time `json:"requested_at"`
}

const (
	EngineUpdateRequested = "requested"
	EngineUpdateRunning   = "running"
	EngineUpdateDone      = "done"
	EngineUpdateFailed    = "failed"
)

type EngineUpdateState struct {
	ID     string    `json:"id"`
	State  string    `json:"state"`
	Detail string    `json:"detail,omitempty"`
	At     time.Time `json:"at"`
}

type InventoryResponse struct {
	EngineUpdates []EngineUpdate `json:"engine_updates,omitempty"`
}

func (inv *Inventory) Engine(name string) *EngineState {
	if inv == nil {
		return nil
	}
	for i := range inv.Engines {
		if inv.Engines[i].Engine == name {
			return &inv.Engines[i]
		}
	}
	return nil
}

type InventoryRepo struct {
	Path   string `json:"path"`
	Name   string `json:"name"`
	Branch string `json:"branch,omitempty"`
	Origin string `json:"origin,omitempty"`
}

type AddProjectRequest struct {
	Path string `json:"path"`
	Name string `json:"name,omitempty"`
}

type AddProjectResponse struct {
	ProjectID   string `json:"project_id"`
	ProjectName string `json:"project_name"`
	Created     bool   `json:"created"`
}

const (
	MaxInventoryRepos = 500
	MaxInventoryRoots = 50
)

func Within(roots []string, path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	path = filepath.Clean(path)
	for _, r := range roots {
		if r == "" || !filepath.IsAbs(r) {
			continue
		}
		r = filepath.Clean(r)
		if path == r || strings.HasPrefix(path, strings.TrimSuffix(r, "/")+"/") {
			return true
		}
	}
	return false
}

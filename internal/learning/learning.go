package learning

import "time"

type SignalType string

const (
	SignalMark            SignalType = "mark"
	SignalErrorFix        SignalType = "error_fix"
	SignalErrorRepeat     SignalType = "error_repeat"
	SignalEditFailed      SignalType = "edit_failed"
	SignalQuestion        SignalType = "question"
	SignalHumanCorrection SignalType = "human_correction"
	SignalGateKickback    SignalType = "gate_kickback"
	SignalUnusedKnowledge SignalType = "unused_knowledge"
	SignalLongExploration SignalType = "long_exploration"
	SignalCostOutlier     SignalType = "cost_outlier"
	SignalRunnerCut       SignalType = "runner_cut"
)

var SignalTypes = []SignalType{
	SignalMark, SignalErrorFix, SignalErrorRepeat, SignalEditFailed, SignalQuestion, SignalHumanCorrection,
	SignalGateKickback, SignalUnusedKnowledge, SignalLongExploration, SignalCostOutlier, SignalRunnerCut,
}

var Weights = map[SignalType]int{
	SignalMark: 3, SignalErrorFix: 3, SignalQuestion: 3, SignalHumanCorrection: 3,
	SignalGateKickback: 2, SignalUnusedKnowledge: 2, SignalErrorRepeat: 2, SignalRunnerCut: 2,
	SignalEditFailed: 1, SignalLongExploration: 1, SignalCostOutlier: 1,
}

const weakMarkWeight = 1

type Outcome string

const (
	OutcomeMerged Outcome = "merged"
	OutcomeDone   Outcome = "done"
)

type Mark struct {
	Kind      string   `json:"kind"`
	Summary   string   `json:"summary"`
	WhyUseful string   `json:"why_useful"`
	Scope     string   `json:"scope"`
	Evidence  []string `json:"evidence,omitempty"`
}

const (
	MarkProcedure = "procedure"
	MarkFact      = "fact"
	MarkPitfall   = "pitfall"
	ScopeProject  = "project"
	ScopeGeneral  = "general"
)

type Evidence struct {
	Text  string   `json:"text,omitempty"`
	Input string   `json:"input,omitempty"`
	Fix   string   `json:"fix,omitempty"`
	Error string   `json:"error,omitempty"`
	Files []string `json:"files,omitempty"`
	Count int      `json:"count,omitempty"`
	Value float64  `json:"value,omitempty"`
	Limit float64  `json:"limit,omitempty"`
	Ref   string   `json:"ref,omitempty"`
	Where string   `json:"where,omitempty"`
	Mark  *Mark    `json:"mark,omitempty"`
}

type Signal struct {
	ID          string     `json:"id"`
	WorkspaceID string     `json:"workspace_id"`
	TaskID      string     `json:"task_id"`
	SessionID   string     `json:"session_id,omitempty"`
	Agent       string     `json:"agent,omitempty"`
	Stage       string     `json:"stage,omitempty"`
	ProjectID   string     `json:"project_id,omitempty"`
	Type        SignalType `json:"type"`
	Weight      int        `json:"weight"`
	Fingerprint string     `json:"fingerprint,omitempty"`
	Evidence    Evidence   `json:"evidence"`
	Turn        int        `json:"turn,omitempty"`
	At          time.Time  `json:"at"`
	ReviewID    string     `json:"review_id,omitempty"`
}

type Step struct {
	Turn    int       `json:"turn"`
	At      time.Time `json:"at,omitzero"`
	Tool    string    `json:"tool"`
	Kind    string    `json:"kind"`
	Input   string    `json:"input"`
	IsError bool      `json:"is_error,omitempty"`
	Result  string    `json:"result,omitempty"`
}

type Run struct {
	SessionID string
	Agent     string
	Stage     string
	ProjectID string
	Started   time.Time
	Finished  time.Time
	CostUSD   float64
	Steps     []Step
	Skills    []string
}

type Answered struct {
	ID       string
	Agent    string
	Stage    string
	Question string
	Answer   string
	By       string
	At       time.Time
}

type Correction struct {
	Ref   string
	By    string
	Stage string
	Text  string
	At    time.Time
}

type Cut struct {
	Agent  string
	Stage  string
	Reason string
	Detail string
	At     time.Time
}

type Kickback struct {
	From       string
	To         string
	Via        string
	Note       string
	At         time.Time
	NextPassed bool
}

type Known struct {
	Where       string
	Name        string
	Description string
	Text        string
	Loaded      bool
}

type Baseline struct {
	Runs       int
	P90Cost    float64
	P90Explore int
}

type Facts struct {
	WorkspaceID string
	TaskID      string
	Title       string
	ProjectIDs  []string
	Outcome     Outcome
	Rounds      int
	Runs        []Run
	Marks       []Signal
	Questions   []Answered
	Corrections []Correction
	Kickbacks   []Kickback
	Cuts        []Cut
	Known       []Known
	Baselines   map[string]Baseline
	Since       time.Time
}

func BaselineKey(agent, stage string) string { return agent + "|" + stage }

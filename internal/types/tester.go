package types

import (
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	ExecutorSame     = "same"
	ExecutorModel    = "model"
	ExecutorDecision = "decision"
)

const DecisionProviderJev = "jev"

type Tester struct {
	On       bool     `json:"on,omitempty"`
	Executor Executor `json:"executor,omitzero"`
}

func (t Tester) IsZero() bool { return t == Tester{} }

type Executor struct {
	Kind     string `json:"kind,omitempty"`
	Engine   string `json:"engine,omitempty"`
	Profile  string `json:"profile,omitempty"`
	Model    string `json:"model,omitempty"`
	Provider string `json:"provider,omitempty"`
}

func (e Executor) IsZero() bool { return e == Executor{} }

func (e Executor) Same() bool { return e.Kind == "" || e.Kind == ExecutorSame }

func (e Executor) Normalize() Executor {
	trim := strings.TrimSpace
	switch kind := strings.ToLower(trim(e.Kind)); kind {
	case "", ExecutorSame:
		return Executor{}
	case ExecutorModel:
		return Executor{Kind: kind, Engine: trim(e.Engine), Profile: trim(e.Profile), Model: trim(e.Model)}
	case ExecutorDecision:
		p := strings.ToLower(trim(e.Provider))
		if p == "" {
			p = DecisionProviderJev
		}
		return Executor{Kind: kind, Provider: p}
	default:
		return Executor{Kind: kind}
	}
}

const maxExecutorModel = 200

func (e Executor) Validate(engineKnown func(string) bool) error {
	switch e.Kind {
	case "":
		return nil
	case ExecutorDecision:
		if e.Provider != DecisionProviderJev {
			return apperr.Invalid("executor.errors.unknown_provider", "provider", e.Provider)
		}
		return nil
	case ExecutorModel:
		switch {
		case e.Engine == "":
			return apperr.Invalid("executor.errors.engine_required")
		case !engineKnown(e.Engine):
			return apperr.Invalid("executor.errors.unknown_engine", "engine", e.Engine)
		case e.Model == "":
			return apperr.Invalid("executor.errors.model_required")
		case len(e.Model) > maxExecutorModel || strings.HasPrefix(e.Model, "-") || strings.ContainsAny(e.Model, " \t\r\n"):
			return apperr.Invalid("executor.errors.model_invalid")
		}
		return nil
	}
	return apperr.Invalid("executor.errors.unknown_kind", "kind", e.Kind)
}

func (e Executor) OrSame(engineKnown func(string) bool) Executor {
	e = e.Normalize()
	if e.Validate(engineKnown) != nil {
		return Executor{}
	}
	return e
}

func (t Tester) Normalize() Tester {
	if !t.On {
		return Tester{}
	}
	t.Executor = t.Executor.Normalize()
	return t
}

func (t Tester) Portable() Tester {
	t.Executor.Profile = ""
	return t
}

func parseTesterLabels(labels map[string]string) Tester {
	return Tester{On: labels[LabelTester] == "true", Executor: Executor{
		Kind: labels[LabelTesterExecutor], Engine: labels[LabelTesterExecutor+".engine"],
		Model: labels[LabelTesterExecutor+".model"], Provider: labels[LabelTesterExecutor+".provider"],
	}}.Normalize()
}

func TesterLabels(t Tester) map[string]string {
	out := map[string]string{}
	if t = t.Normalize(); !t.On {
		return out
	}
	out[LabelTester] = "true"
	for k, v := range map[string]string{
		"": t.Executor.Kind, ".engine": t.Executor.Engine, ".model": t.Executor.Model, ".provider": t.Executor.Provider,
	} {
		if v != "" {
			out[LabelTesterExecutor+k] = v
		}
	}
	return out
}

func IsTesterLabel(key string) bool {
	return key == LabelTester || strings.HasPrefix(key, LabelTester+".")
}

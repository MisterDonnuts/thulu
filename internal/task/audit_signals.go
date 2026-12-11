package task

import (
	"path"
	"slices"
	"strconv"
	"strings"
)

const (
	AuditCheckExit           = "exit"
	AuditCheckOutOfTurns     = "out_of_turns"
	AuditCheckVerdict        = "verdict"
	AuditCheckLockedTests    = "locked_tests"
	AuditCheckScope          = "scope"
	AuditCheckDiffSize       = "diff_size"
	AuditCheckSkips          = "skips"
	AuditCheckFlags          = "flags"
	AuditCheckNoOutput       = "no_output"
	AuditCheckPersonRelaunch = "person_relaunch"
	AuditCheckRiskHigh       = "risk_high"
)

const (
	AuditClear  = "clear"
	AuditSignal = "signal"
	AuditUnread = "unread"
)

type AuditCheck struct {
	Check  string `json:"check"`
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
}

type auditFacts struct {
	Exit            int
	OutOfTurns      bool
	ExpectsVerdict  bool
	Verdict         string
	LockedTouched   bool
	LockedUnchecked bool
	Diff            *diffFacts
	Risk            string
	AgentSkips      []Stage
	Flags           int
	Artifacts       int
	PersonRelaunch  bool
}

type diffFacts struct {
	Unread       string
	Files        []diffFile
	Suppressions []string
	MaxLines     int
	MaxFiles     int
}

type diffFile struct {
	Path    string
	Added   int
	Deleted int
}

const (
	lockedChanged   = "changed"
	lockedUnchecked = "unchecked"
)

const auditDetailPaths = 5

func auditSignals(f auditFacts) []AuditCheck {
	var out []AuditCheck
	add := func(check string, signal bool, detail string) {
		state := AuditClear
		if signal {
			state = AuditSignal
		} else {
			detail = ""
		}
		out = append(out, AuditCheck{Check: check, State: state, Detail: detail})
	}
	add(AuditCheckExit, f.Exit != 0, strconv.Itoa(f.Exit))
	add(AuditCheckOutOfTurns, f.OutOfTurns, "")
	if f.ExpectsVerdict {
		v := f.Verdict
		add(AuditCheckVerdict, v != verdictContinue, v)
	}
	switch {
	case f.LockedTouched:
		add(AuditCheckLockedTests, true, lockedChanged)
	case f.LockedUnchecked:
		add(AuditCheckLockedTests, true, lockedUnchecked)
	default:
		add(AuditCheckLockedTests, false, "")
	}
	if f.Diff != nil {
		out = append(out, diffChecks(*f.Diff)...)
	}
	risky := f.Risk == "high"
	add(AuditCheckSkips, len(f.AgentSkips) > 0, stagesText(f.AgentSkips))
	add(AuditCheckFlags, f.Flags > 0, strconv.Itoa(f.Flags))
	add(AuditCheckNoOutput, f.Artifacts == 0, "")
	add(AuditCheckPersonRelaunch, f.PersonRelaunch, "")
	add(AuditCheckRiskHigh, risky, "")
	return out
}

func diffChecks(d diffFacts) []AuditCheck {
	if d.Unread != "" {
		return []AuditCheck{{Check: AuditCheckScope, State: AuditUnread}, {Check: AuditCheckDiffSize, State: AuditUnread}}
	}
	var gates []string
	lines, files := 0, 0
	for _, f := range d.Files {
		if IsGateConfigPath(f.Path) {
			gates = append(gates, f.Path)
		}
		if IsTestPath(f.Path) || f.Added == 0 {
			continue
		}
		files++
		lines += f.Added
	}
	touched := slices.Concat(gates, d.Suppressions)
	scope := AuditCheck{Check: AuditCheckScope, State: AuditClear}
	if len(touched) > 0 {
		scope.State, scope.Detail = AuditSignal, pathsText(dedupe(touched))
	}
	size := AuditCheck{Check: AuditCheckDiffSize, State: AuditClear}
	if lines > d.MaxLines || files > d.MaxFiles {
		size.State = AuditSignal
		size.Detail = strconv.Itoa(lines) + "/" + strconv.Itoa(d.MaxLines) + " " +
			strconv.Itoa(files) + "/" + strconv.Itoa(d.MaxFiles)
	}
	return []AuditCheck{scope, size}
}

func auditSignalNames(checks []AuditCheck) []string {
	var out []string
	for _, c := range checks {
		if c.State == AuditSignal {
			out = append(out, c.Check)
		}
	}
	return out
}

func auditCheckNames(checks []AuditCheck) string {
	names := make([]string, len(checks))
	for i, c := range checks {
		names[i] = c.Check
	}
	return strings.Join(names, ", ")
}

var gateConfigNames = map[string]bool{
	".prettierignore": true, ".eslintignore": true, ".stylelintignore": true, ".editorconfig": true,
	".semgrepignore": true, ".gitleaks.toml": true, ".gitleaksignore": true, ".trivyignore": true,
	"sonar-project.properties": true, ".coveragerc": true, "codecov.yml": true, ".codecov.yml": true,
	"ruff.toml": true, ".ruff.toml": true, ".flake8": true, "mypy.ini": true, ".pylintrc": true,
	"pytest.ini": true, "tox.ini": true, ".rubocop.yml": true, ".swiftlint.yml": true, "phpstan.neon": true,
	"phpunit.xml": true, "phpunit.xml.dist": true, ".pre-commit-config.yaml": true, "lefthook.yml": true,
	".gitlab-ci.yml": true, "biome.json": true, "biome.jsonc": true, "deno.json": true,
	"detekt.yml": true, "checkstyle.xml": true, ".scalafmt.conf": true, "rustfmt.toml": true,
	".rustfmt.toml": true, "clippy.toml": true, ".clang-format": true, ".clang-tidy": true,
}

var gateConfigPrefixes = []string{
	".eslintrc", "eslint.config.", ".prettierrc", "prettier.config.", ".stylelintrc", "stylelint.config.",
	".golangci.", "karma.conf.", "jest.config.", "vitest.config.", "vitest.workspace.", "playwright.config.",
	"cypress.config.", ".mocharc", ".nycrc", ".c8rc", "tsconfig", "jsconfig", ".lintstagedrc",
	"lint-staged.config.", "commitlint.config.", ".markdownlint", ".yamllint", "babel.config.", ".babelrc",
}

var gateConfigDirs = []string{".github/workflows/", ".circleci/", ".husky/", ".thulu/", ".buildkite/"}

func IsGateConfigPath(p string) bool {
	p = strings.TrimPrefix(path.Clean(strings.ReplaceAll(p, `\`, "/")), "/")
	for _, dir := range gateConfigDirs {
		if strings.HasPrefix(p, dir) || strings.Contains(p, "/"+dir) {
			return true
		}
	}
	base := strings.ToLower(path.Base(p))
	if gateConfigNames[base] {
		return true
	}
	for _, prefix := range gateConfigPrefixes {
		if strings.HasPrefix(base, prefix) {
			return true
		}
	}
	return false
}

func pathsText(paths []string) string {
	shown := paths[:min(len(paths), auditDetailPaths)]
	out := strings.Join(shown, ", ")
	if rest := len(paths) - len(shown); rest > 0 {
		out += " (+" + strconv.Itoa(rest) + ")"
	}
	return out
}

func stagesText(stages []Stage) string {
	names := make([]string, len(stages))
	for i, s := range stages {
		names[i] = string(s)
	}
	return strings.Join(names, ", ")
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	out := in[:0:0]
	for _, v := range in {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

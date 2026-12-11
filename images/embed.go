package images

import "embed"

// Runtime is the agent runtime tree: entrypoint-base.sh, kube-agent-entrypoint.sh and snippets/ (tests
// excluded).
//
//go:embed entrypoint-base.sh kube-agent-entrypoint.sh snippets
var Runtime embed.FS

// ThuluGates is the quality gates CLI the agent images install at /opt/thulu-gates and a runner writes
// into each job.
//
//go:embed runtime/thulu-gates/package.json runtime/thulu-gates/bin runtime/thulu-gates/lib runtime/thulu-gates/locales
var ThuluGates embed.FS

// ThuluGatesRoot is the folder ThuluGates keeps the CLI under.
const ThuluGatesRoot = "runtime/thulu-gates"

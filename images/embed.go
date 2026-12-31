package images

import "embed"

// Runtime is the agent runtime tree.
//
//go:embed entrypoint-base.sh kube-agent-entrypoint.sh snippets
var Runtime embed.FS

// ThuluGates is the quality gates CLI.
//
//go:embed runtime/thulu-gates/package.json runtime/thulu-gates/bin runtime/thulu-gates/lib runtime/thulu-gates/locales
var ThuluGates embed.FS

// ThuluGatesRoot is the folder ThuluGates keeps the CLI under.
const ThuluGatesRoot = "runtime/thulu-gates"

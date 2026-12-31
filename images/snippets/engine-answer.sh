#!/usr/bin/env bash

: "${OCTOPUS_ROOT:=/workspace}"

set -eo pipefail

_ANSWER_SNIPPETS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# shellcheck source=/dev/null
source "$_ANSWER_SNIPPETS/i18n.sh"

_answer_error() {
  echo "$1" >&2
  exit 3
}

: "${ENGINE:?}" "${MODEL:?}" "${ANSWER_SYSTEM:?}" "${ANSWER_DIR:?}" "${ANSWER_HOME:?}"
ADAPTER="$_ANSWER_SNIPPETS/engines/${ENGINE}.sh"
[ -f "$ADAPTER" ] || _answer_error "$(msg_en agent.errors.engine_no_adapter engine "$ENGINE" path "$ADAPTER")"

# shellcheck source=/dev/null
source "$ADAPTER"

declare -f engine_answer >/dev/null 2>&1 || _answer_error "$(msg_en agent.errors.adapter_no_engine_answer engine "$ENGINE")"
if [ -n "${ENGINE_BIN:-}" ] && ! command -v "$ENGINE_BIN" >/dev/null 2>&1; then
  _answer_error "$(msg_en agent.errors.engine_cli_missing engine "$ENGINE" bin "$ENGINE_BIN")"
fi

answer_js() { node "$_ANSWER_SNIPPETS/engine-answer.js" "$@"; }

cd "$ANSWER_DIR"
engine_answer

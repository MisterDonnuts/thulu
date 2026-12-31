#!/usr/bin/env bash

: "${OCTOPUS_ROOT:=/workspace}"

set -eo pipefail

# shellcheck source=/dev/null
source "${OCTOPUS_ROOT}/snippets/i18n.sh"

_engine_error() { jq -cn --arg e "$1" '{type: "error", error: $e}' >&2; }

ENGINE="${ENGINE:-claude-code}"
ADAPTER="${OCTOPUS_ROOT}/snippets/engines/${ENGINE}.sh"

if [ ! -f "$ADAPTER" ]; then
  _engine_error "$(msg_en agent.errors.engine_no_adapter engine "$ENGINE" path "$ADAPTER")"
  exit 3
fi

# shellcheck source=/dev/null
source "$ADAPTER"

if ! declare -f engine_run >/dev/null 2>&1; then
  _engine_error "$(msg_en agent.errors.adapter_no_engine_run path "$ADAPTER")"
  exit 3
fi

if [ -n "${ENGINE_BIN:-}" ] && ! command -v "$ENGINE_BIN" >/dev/null 2>&1; then
  _engine_error "$(msg_en agent.errors.engine_cli_missing engine "$ENGINE" bin "$ENGINE_BIN")"
  exit 3
fi

_TOKOPT_HOST_DIR=""
_TOKOPT_HOST_PID=""

_EXECUTOR_HOST_PID=""
_EXECUTOR_HOST_LOG=""

_executor_host_start() {
  _EXECUTOR_HOST_LOG=$(mktemp "${TMPDIR:-/tmp}/octopus-executor.XXXXXX") || return 0
  trap _hosts_stop EXIT
  node "$(dirname "${BASH_SOURCE[0]}")/executor-host.js" "$$" </dev/null >/dev/null 2>"$_EXECUTOR_HOST_LOG" &
  _EXECUTOR_HOST_PID=$!
}

_executor_host_stop() {
  [ -n "$_EXECUTOR_HOST_PID" ] || return 0
  kill "$_EXECUTOR_HOST_PID" 2>/dev/null || true
  wait "$_EXECUTOR_HOST_PID" 2>/dev/null || true
  [ -s "$_EXECUTOR_HOST_LOG" ] && cat "$_EXECUTOR_HOST_LOG" >&2
  rm -f "$_EXECUTOR_HOST_LOG"
  _EXECUTOR_HOST_PID=""
}

_hosts_stop() {
  _tokopt_host_stop
  _executor_host_stop
}

_tokopt_host_stop() {
  [ -n "$_TOKOPT_HOST_DIR" ] || return 0
  if [ -n "$_TOKOPT_HOST_PID" ]; then
    kill "$_TOKOPT_HOST_PID" 2>/dev/null || true
    wait "$_TOKOPT_HOST_PID" 2>/dev/null || true
  fi
  [ -s "$_TOKOPT_HOST_DIR/host.log" ] && cat "$_TOKOPT_HOST_DIR/host.log" >&2
  rm -rf "$_TOKOPT_HOST_DIR"
  _TOKOPT_HOST_DIR=""
  _TOKOPT_HOST_PID=""
}

_tokopt_host_start() {
  local dir sock tries=0
  dir=$(mktemp -d "${TMPDIR:-/tmp}/octopus-tokopt.XXXXXX") || return 0
  chmod 700 "$dir"
  sock="$dir/worker.sock"
  _TOKOPT_HOST_DIR="$dir"
  trap _hosts_stop EXIT
  node "$(dirname "${BASH_SOURCE[0]}")/token-optimizer-worker-host.js" "$sock" "$$" \
    </dev/null >/dev/null 2>"$dir/host.log" &
  _TOKOPT_HOST_PID=$!
  while [ ! -S "$sock" ] && [ "$tries" -lt 50 ] && kill -0 "$_TOKOPT_HOST_PID" 2>/dev/null; do
    sleep 0.1
    tries=$((tries + 1))
  done
  [ -S "$sock" ] || echo "WARN: $(msg_en agent.log.tokopt_host_not_ready socket "$sock")" >&2
  export OCTOPUS_TOKEN_OPTIMIZER_WORKER_SOCKET="$sock"
}

unset OCTOPUS_TOKEN_OPTIMIZER_WORKER_SOCKET
case "${OCTOPUS_TOKEN_OPTIMIZER:-}" in
suggest | enforce)
  _tokopt_bytes="${OCTOPUS_TOKEN_OPTIMIZER_THRESHOLD_BYTES:-}"
  case "$_tokopt_bytes" in '' | *[!0-9]*) _tokopt_bytes=24576 ;; esac
  _tokopt_bytes=$((10#$_tokopt_bytes))
  [ "$_tokopt_bytes" -gt 0 ] || _tokopt_bytes=24576
  export OCTOPUS_TOKEN_OPTIMIZER_THRESHOLD_BYTES="$_tokopt_bytes"
  PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bin:$PATH"
  export PATH
  rm -f "${OCTOPUS_TOKEN_OPTIMIZER_STATE_DIR:-${TMPDIR:-/tmp}/octopus-token-optimizer}/failures"
  # i18n-ignore a stream-json event, not a message
  printf '{"type":"octopus.token_optimizer","level":"%s","threshold_bytes":%d}\n' \
    "$OCTOPUS_TOKEN_OPTIMIZER" "$_tokopt_bytes"
  if [ "${OCTOPUS_TOKEN_OPTIMIZER_READ_VIA:-}" = cli ]; then
    if [ -n "${OCTOPUS_TOKEN_OPTIMIZER_WORKER_OAUTH_TOKEN:-}" ]; then
      _tokopt_host_start
    else
      echo "WARN: $(msg_en agent.log.tokopt_worker_no_token)" >&2
      export OCTOPUS_TOKEN_OPTIMIZER_WORKER_SOCKET=none
    fi
  fi
  ;;
*)
  unset OCTOPUS_TOKEN_OPTIMIZER OCTOPUS_TOKEN_OPTIMIZER_THRESHOLD_BYTES
  ;;
esac
unset OCTOPUS_TOKEN_OPTIMIZER_WORKER_OAUTH_TOKEN

[ "${OCTOPUS_EXECUTOR:-}" = cli ] && _executor_host_start
unset OCTOPUS_EXECUTOR OCTOPUS_EXECUTOR_OAUTH_TOKEN

engine_run

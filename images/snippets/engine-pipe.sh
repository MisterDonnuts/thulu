#!/usr/bin/env bash

_THULU_ENGINE_PGID=""
_THULU_ENGINE_SIGNAL=""

_thulu_engine_forward() {
  _THULU_ENGINE_SIGNAL="$1"
  [ -n "$_THULU_ENGINE_PGID" ] && kill "-$1" -- "-$_THULU_ENGINE_PGID" 2>/dev/null
  return 0
}

_thulu_kill_group() {
  local pg="$1" i=0
  kill -0 -- "-$pg" 2>/dev/null || return 0
  kill -TERM -- "-$pg" 2>/dev/null
  while [ "$i" -lt 30 ] && kill -0 -- "-$pg" 2>/dev/null; do
    sleep 0.1
    i=$((i + 1))
  done
  for i in 1 2 3 4 5; do
    kill -0 -- "-$pg" 2>/dev/null || return 0
    kill -STOP -- "-$pg" 2>/dev/null
    kill -KILL -- "-$pg" 2>/dev/null
    sleep 0.1
  done
  return 0
}

_thulu_engine_pipe() {
  local log="$1" dir fifo tee_pid code i sig
  shift
  dir=$(mktemp -d "${TMPDIR:-/tmp}/thulu-engine.XXXXXX") || dir=""
  if [ -z "$dir" ] || ! mkfifo "$dir/out"; then
    [ -n "$dir" ] && rm -rf "$dir"
    "$@" 2>&1 | tee -a "$log"
    return "${PIPESTATUS[0]}"
  fi
  fifo="$dir/out"
  tee -a "$log" <"$fifo" &
  tee_pid=$!
  _THULU_ENGINE_SIGNAL=""
  trap '_thulu_engine_forward TERM' TERM # i18n-ignore a trap handler, not a message
  trap '_thulu_engine_forward INT' INT # i18n-ignore a trap handler, not a message
  trap '_thulu_engine_forward HUP' HUP # i18n-ignore a trap handler, not a message
  set -m
  "$@" >"$fifo" 2>"$fifo" &
  _THULU_ENGINE_PGID=$!
  set +m
  while :; do
    wait "$_THULU_ENGINE_PGID"
    code=$?
    [ "$code" -le 128 ] && break
    kill -0 "$_THULU_ENGINE_PGID" 2>/dev/null || break
  done
  _thulu_kill_group "$_THULU_ENGINE_PGID"
  i=0
  while [ "$i" -lt 50 ] && kill -0 "$tee_pid" 2>/dev/null; do
    sleep 0.1
    i=$((i + 1))
  done
  kill "$tee_pid" 2>/dev/null
  wait "$tee_pid" 2>/dev/null
  rm -rf "$dir"
  _THULU_ENGINE_PGID=""
  trap - TERM INT HUP
  sig="$_THULU_ENGINE_SIGNAL"
  if [ -n "$sig" ]; then
    kill "-$sig" "$$"
  fi
  return "$code"
}

#!/usr/bin/env bash
name=${0##*/}

if [ "$name" = commit-msg ] && [ -f "${1:-}" ]; then
  tmp="$1.thulu-$$"
  # i18n-ignore an awk program, not a message
  if awk '
    { low = tolower($0) }
    low ~ /^(co-authored-by|claude-session):/ { next }
    index($0, "Generated with [Claude Code]") > 0 { next }
    { lines[++n] = $0 }
    END {
      while (n > 0 && lines[n] ~ /^[ \t\r]*$/) n--
      for (i = 1; i <= n; i++) print lines[i]
    }
  ' "$1" >"$tmp"; then
    cat "$tmp" >"$1"
  fi
  rm -f "$tmp"
fi

own=$(GIT_CONFIG_COUNT="${THULU_GIT_CONFIG_COUNT:-0}" git rev-parse --git-path "hooks/$name" 2>/dev/null) || own=""
if [ -n "$own" ] && [ -f "$own" ] && [ -x "$own" ]; then
  here=$(cd "$(dirname "$0")" && pwd -P)
  there=$(cd "$(dirname "$own")" && pwd -P)
  [ "$here" = "$there" ] || exec "$own" "$@"
fi
case "$name" in pre-push | post-rewrite | reference-transaction) cat >/dev/null ;; esac
exit 0

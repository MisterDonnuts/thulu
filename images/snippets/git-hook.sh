#!/usr/bin/env bash
# commit-msg drops the lines that credit the engine, as the daemon's stripEngineTrailers does; every
# hook then hands over to the repository's own with the same arguments and stdin.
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

# Without our GIT_CONFIG_* entry, git names the repository's own hook.
own=$(GIT_CONFIG_COUNT="${THULU_GIT_CONFIG_COUNT:-0}" git rev-parse --git-path "hooks/$name" 2>/dev/null) || own=""
if [ -n "$own" ] && [ -f "$own" ] && [ -x "$own" ]; then
  here=$(cd "$(dirname "$0")" && pwd -P)
  there=$(cd "$(dirname "$own")" && pwd -P)
  [ "$here" = "$there" ] || exec "$own" "$@"
fi
# No hook of its own: drain stdin so git never writes to a closed pipe.
case "$name" in pre-push | post-rewrite | reference-transaction) cat >/dev/null ;; esac
exit 0

#!/usr/bin/env bash
# A run's git hook, linked under every hook name by commit-hooks.sh. commit-msg drops the lines that
# credit the engine; then every hook hands over to the repository's own (core.hooksPath or
# .git/hooks), with the same arguments and stdin, and exits with its status. thulu-github's commit
# tool goes through the daemon instead, which drops the same lines (stripEngineTrailers).
name=${0##*/}

if [ "$name" = commit-msg ] && [ -f "${1:-}" ]; then
  tmp="$1.thulu-$$"
  # Trailing blank lines go too, so the message does not end in the gap the trailers left.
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
# No hook of its own: read what git feeds these hooks, so it never writes to a closed pipe.
case "$name" in pre-push | post-rewrite | reference-transaction) cat >/dev/null ;; esac
exit 0

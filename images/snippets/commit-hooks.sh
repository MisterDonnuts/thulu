#!/usr/bin/env bash
# Sourced by entrypoint-base.sh before the engine starts: never `exit` or change shell options
# outside a subshell.
#
# Agents sign their commits with Co-Authored-By, Claude-Session or a "Generated with [Claude Code]"
# line, and a readiness check then sends the task back to rewrite them (17 commits, USD 18 on one
# task). The run's git takes its hooks from a dir of its own: core.hooksPath travels in GIT_CONFIG_*,
# so no repository's config or hooks dir changes, on a machine either, and the setting ends with the
# run. Each hook there is git-hook.sh, which hands over to the repository's own hook.

_thulu_commit_hooks() {
  local dir="${OCTOPUS_TMP:-/tmp}/thulu-git-hooks" n name
  mkdir -p "$dir" && cp "${OCTOPUS_ROOT}/snippets/git-hook.sh" "$dir/.thulu-hook" &&
    chmod 755 "$dir/.thulu-hook" || return 0
  # Every hook git runs, so a repository's pre-commit or pre-push still runs through the hand-over.
  for name in applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit \
    prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push \
    pre-auto-gc post-rewrite reference-transaction post-index-change push-to-checkout \
    sendemail-validate; do
    ln -sf .thulu-hook "$dir/$name" || return 0
  done
  n="${GIT_CONFIG_COUNT:-0}"
  case "$n" in '' | *[!0-9]*) n=0 ;; esac
  # The entries before ours: what the repository's own git config says, for the hand-over.
  export THULU_GIT_CONFIG_COUNT="$n"
  export "GIT_CONFIG_KEY_${n}=core.hooksPath" "GIT_CONFIG_VALUE_${n}=${dir}"
  export GIT_CONFIG_COUNT=$((n + 1))
}
_thulu_commit_hooks

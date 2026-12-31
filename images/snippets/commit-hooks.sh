#!/usr/bin/env bash

_thulu_commit_hooks() {
  local dir="${OCTOPUS_TMP:-/tmp}/thulu-git-hooks" n name
  mkdir -p "$dir" && cp "${OCTOPUS_ROOT}/snippets/git-hook.sh" "$dir/.thulu-hook" &&
    chmod 755 "$dir/.thulu-hook" || return 0
  for name in applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit \
    prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push \
    pre-auto-gc post-rewrite reference-transaction post-index-change push-to-checkout \
    sendemail-validate; do
    ln -sf .thulu-hook "$dir/$name" || return 0
  done
  n="${GIT_CONFIG_COUNT:-0}"
  case "$n" in '' | *[!0-9]*) n=0 ;; esac
  export THULU_GIT_CONFIG_COUNT="$n"
  export "GIT_CONFIG_KEY_${n}=core.hooksPath" "GIT_CONFIG_VALUE_${n}=${dir}"
  export GIT_CONFIG_COUNT=$((n + 1))
}
_thulu_commit_hooks

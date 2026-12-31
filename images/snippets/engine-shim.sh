#!/usr/bin/env bash
set -euo pipefail

_es_engine="@ENGINE@"
_es_label="@LABEL@"
_es_package="@PACKAGE@"
_es_pinned="@VERSION@"
_es_bin="@BIN@"
_es_image_copy="@IMAGE_COPY@"
_es_env="@VERSION_ENV@"

_es_dir="${OCTOPUS_ENGINE_DIR:-${HOME:-/home/node}/.cache/thulu-engines}"

_es_run() {
  local version="$1" home
  shift
  home="/opt/thulu-engines-image/$_es_engine-$version"
  [ ! -x "$home/$_es_bin" ] || exec "$home/$_es_bin" "$@"
  home="$_es_dir/$_es_engine-$version"
  [ -x "$home/$_es_bin" ] || return 0
  touch -c "$home" 2>/dev/null || true
  exec "$home/$_es_bin" "$@"
}

_es_prune() {
  find "$_es_dir" -mindepth 1 -maxdepth 1 -type d \
    \( -name "$_es_engine-[0-9]*" -mtime +7 -o -name ".$_es_engine-[0-9]*" -mtime +0 \) \
    -exec rm -rf {} + 2>/dev/null || true
}

_es_install() {
  local version="$1" home="$_es_dir/$_es_engine-$1" lock="$_es_dir/.$_es_engine-$1.lock"
  local wait="${OCTOPUS_ENGINE_INSTALL_WAIT:-600}" start tmp
  mkdir -p "$_es_dir" || return 1
  [ -e "$lock" ] || : >"$lock" 2>/dev/null || true
  exec 9<"$lock"
  if ! flock -w "$wait" 9; then
    echo "ERROR: $(msg_en agent.errors.engine_install_busy seconds "$wait" engine "$_es_label" version "$version" dir "$_es_dir")" >&2
    return 1
  fi
  if [ ! -x "$home/$_es_bin" ]; then
    msg_en agent.log.engine_installing engine "$_es_label" version "$version" >&2
    start=$(date +%s)
    tmp=$(mktemp -d "$_es_dir/.$_es_engine-$version.XXXXXX") || return 1
    if ! npm install --global --prefix "$tmp" --cache "$tmp/.npm-cache" \
      --no-audit --no-fund --no-update-notifier --loglevel=error --logs-max=0 \
      --fetch-retries="${NPM_CONFIG_FETCH_RETRIES:-5}" \
      --fetch-retry-maxtimeout="${NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT:-120000}" \
      "$_es_package@$version" </dev/null >&2 || [ ! -x "$tmp/$_es_bin" ]; then
      rm -rf "$tmp"
      exec 9<&-
      return 1
    fi
    rm -rf "$tmp/.npm-cache"
    chmod 755 "$tmp"
    rm -rf "$home"
    mv "$tmp" "$home" || return 1
    msg_en agent.log.engine_installed engine "$_es_label" version "$version" seconds "$(($(date +%s) - start))" >&2
    _es_prune
  fi
  exec 9<&-
}

_es_chosen="${!_es_env:-}"
[[ "$_es_chosen" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || _es_chosen=""
if [ -n "$_es_chosen" ] && [ "$_es_chosen" != "$_es_pinned" ]; then
  _es_run "$_es_chosen" "$@"
  # shellcheck source=/dev/null
  source "${OCTOPUS_ROOT:-/workspace}/snippets/i18n.sh"
  _es_failed="$_es_dir/.$_es_engine-$_es_chosen.failed"
  if [ -z "$(find "$_es_failed" -mmin -10 2>/dev/null)" ]; then
    if _es_install "$_es_chosen"; then
      rm -f "$_es_failed"
      _es_run "$_es_chosen" "$@"
    fi
    touch "$_es_failed" 2>/dev/null || true
  fi
  echo "WARN: $(msg_en agent.log.engine_version_fallback engine "$_es_label" version "$_es_chosen" pinned "$_es_pinned")" >&2
fi

[ -z "$_es_image_copy" ] || [ ! -x "$_es_image_copy" ] || exec "$_es_image_copy" "$@"
_es_run "$_es_pinned" "$@"

# shellcheck source=/dev/null
source "${OCTOPUS_ROOT:-/workspace}/snippets/i18n.sh"
if ! _es_install "$_es_pinned"; then
  echo "ERROR: $(msg_en agent.errors.engine_install_failed engine "$_es_label" version "$_es_pinned")" >&2
  exit 1
fi
_es_run "$_es_pinned" "$@"

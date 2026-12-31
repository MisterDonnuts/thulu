#!/usr/bin/env bash
set -euo pipefail

image=${1:?usage: previous-release.sh <image without tag>}

versions=$(git show 'HEAD^:CHANGELOG.md' | sed -nE 's/^## \[([0-9]+\.[0-9]+\.[0-9]+)\].*/\1/p' | sed -n '1,2p')
if [ -z "$versions" ]; then
  echo "ERROR: CHANGELOG.md names no release" >&2
  exit 1
fi

for v in $versions; do
  if git rev-parse -q --verify "refs/tags/v$v" >/dev/null; then
    echo "$v"
    exit 0
  fi
  if docker image inspect "$image:$v" >/dev/null 2>&1; then
    echo "$v"
    exit 0
  fi
  if out=$(docker manifest inspect "$image:$v" 2>&1); then
    echo "$v"
    exit 0
  fi
  if ! echo "$out" | grep -qiE 'manifest unknown|no such manifest|not found'; then
    echo "ERROR: cannot tell whether $image:$v is published: $out" >&2
    exit 1
  fi
done
echo "ERROR: none of these releases has an image or a tag:" $versions >&2
exit 1

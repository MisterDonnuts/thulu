#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
# i18n-ignore a maintainer script, not shown to users
exec python3 -I - "${MAX_AGE_DAYS:-14}" "${ALLOW_OLD_ENGINES:-}" <<'PY'
import json, re, sys, urllib.parse, urllib.request
from datetime import datetime, timezone

max_age, allow = int(sys.argv[1]), sys.argv[2] not in ("", "0")
dockerfile = open("images/kube-agent/Dockerfile", encoding="utf-8").read()
engines = [("CLAUDE_CODE_VERSION", "@anthropic-ai/claude-code", True),
           ("CODEX_VERSION", "@openai/codex", False),
           ("OPENCODE_VERSION", "opencode-ai", False)]
stale = False
for arg, package, enforced in engines:
    pinned = re.search(rf"^ARG {arg}=(\S+)$", dockerfile, re.M).group(1)
    url = "https://registry.npmjs.org/" + urllib.parse.quote(package, safe="@")
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            doc = json.load(r)
    except OSError as e:
        sys.exit(f"ERROR: could not read {package} from the npm registry: {e}")
    latest, published = doc["dist-tags"]["latest"], doc["time"].get(pinned)
    if not published:
        sys.exit(f"ERROR: {package}@{pinned} is not on the npm registry")
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(published.replace("Z", "+00:00"))).days
    old = enforced and pinned != latest and age > max_age
    stale |= old
    print(f"    {package}: pinned {pinned} ({age} days old), latest {latest}{'  <-- update the pin' if old else ''}")
if stale:
    print(f"{'WARN' if allow else 'ERROR'}: the Claude Code pin is more than {max_age} days old. "
          "Update it in images/kube-agent/Dockerfile and internal/engine/claudecode, or pass ALLOW_OLD_ENGINES=1.")
    sys.exit(0 if allow else 1)
PY

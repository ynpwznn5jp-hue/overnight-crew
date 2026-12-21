#!/usr/bin/env bash
# Run one headless Tirion build session from a prompt file and keep its result JSON.
#   scripts/run_tirion.sh prompts/<name>.md
# The session export is written to tirion-sessions/<name>-result.json (redact before commit:
# python3 scripts/redact_sessions.py tirion-sessions/<name>*.json).
set -euo pipefail
[ "$#" -eq 1 ] && [ -f "$1" ] || { echo "usage: $0 prompts/<name>.md" >&2; exit 2; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
name="$(basename "$1" .md)"
mkdir -p "$root/tirion-sessions"
TIRION_BUILD_PROVIDER_PROFILE=claude_code tirion -C "$root" \
  --build-base-model claude-sonnet-5-5 --access workspace --mode build \
  --prompt "$(cat "$1")" 2>&1 | tee "$root/tirion-sessions/$name.log"

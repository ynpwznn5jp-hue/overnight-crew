#!/usr/bin/env bash
# Kill the active orchestrator mid-step and restart it against Omega's durable checkpoint.
# Usage: scripts/pull_the_plug.sh --after-sec N --pid-file PATH --log PATH -- <crew command...>
set -euo pipefail

 die() { echo "pull_the_plug: $*" >&2; exit 2; }
[ "$#" -ge 7 ] || die "usage: $0 --after-sec N --pid-file PATH --log PATH -- <crew command...>"
[ "$1" = --after-sec ] || die "expected --after-sec"
after_sec="$2"; shift 2
[ "$1" = --pid-file ] || die "expected --pid-file"
pid_file="$2"; shift 2
[ "$1" = --log ] || die "expected --log"
log_file="$2"; shift 2
[ "$1" = -- ] || die "expected -- before crew command"
shift
[ "$#" -gt 0 ] || die "missing crew command"
[[ "$after_sec" =~ ^[0-9]+$ ]] || die "after-sec must be a nonnegative integer"

sleep "$after_sec"
[ -s "$pid_file" ] || die "PID file missing/empty: $pid_file"
pid="$(<"$pid_file")"
[[ "$pid" =~ ^[0-9]+$ ]] || die "invalid crew PID"
kill -0 "$pid" 2>/dev/null || die "crew PID is not alive: $pid"

# State is a JSON checkpoint written atomically by the crew. Read current step from it.
step="$(python3 - "$pid_file" <<'PY'
import json, os, sys
pid_file = sys.argv[1]
root = os.path.dirname(os.path.dirname(os.path.realpath(pid_file)))
state_path = os.path.join(root, 'checkpoints', 'orchestrator-state.json')
try:
    state = json.load(open(state_path, encoding='utf-8'))
    current = state.get('current') or {}
    print(current.get('step') or 'unknown')
except Exception:
    print('unknown')
PY
)"
printf 'PLUG_PULLED %s %s pid=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$step" "$pid" >> "$log_file"
kill -9 "$pid"
# Restart the exact crew command. Its Omega checkpoint is loaded by the orchestrator.
nohup "$@" >> "$log_file" 2>&1 </dev/null &
new_pid=$!
printf '%s\n' "$new_pid" > "$pid_file"
printf 'CREW_RESTARTED %s pid=%s checkpoint_step=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$new_pid" "$step" >> "$log_file"

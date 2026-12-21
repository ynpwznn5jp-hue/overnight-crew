#!/usr/bin/env bash
# "Pull the plug" demo: start the real Night Shift crew, kill -9 it in the middle of the upgrade (fixer) step,
# restart it, and prove from the logs and checkpoint state that it resumed at the same step and finished.
#
#   scripts/pull-the-plug.sh [--runs N] [--log-out FILE] [--real-model] [--keep]
#
# Every run uses a fresh sandbox under $TMPDIR; the repo itself is never modified. Works with bash 3.2.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
TMP_ROOT="${TMPDIR:-/tmp}"
TMP_ROOT="${TMP_ROOT%/}"
[ -n "$TMP_ROOT" ] || TMP_ROOT="/"

KILLED_REPO="bravo"
KILLED_STEP="fixer"
KILLED_SUB="write-files"
REPOS="alpha,bravo,charlie"

RUNS=1
LOG_OUT=""
REAL_MODEL=0
KEEP=0

sandbox=""
CREW_PID=""
FAKE_PID=""

usage() {
  echo "usage: scripts/pull-the-plug.sh [--runs N] [--log-out FILE] [--real-model] [--keep]" >&2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --runs)
      [ $# -ge 2 ] || { usage; exit 2; }
      RUNS="$2"; shift 2 ;;
    --log-out)
      [ $# -ge 2 ] || { usage; exit 2; }
      LOG_OUT="$2"; shift 2 ;;
    --real-model) REAL_MODEL=1; shift ;;
    --keep) KEEP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

case "$RUNS" in
  ''|*[!0-9]*) echo "pull-the-plug: --runs needs a positive integer" >&2; exit 2 ;;
esac
if [ "$RUNS" -lt 1 ]; then echo "pull-the-plug: --runs needs a positive integer" >&2; exit 2; fi

if [ -n "$LOG_OUT" ]; then
  mkdir -p -- "$(dirname -- "$LOG_OUT")"
fi

# ---------------------------------------------------------------- output

USE_COLOR=0
if [ -t 1 ]; then USE_COLOR=1; fi

# Replace absolute paths (sandbox, repo, home, temp dir) so nothing machine specific is ever printed.
scrub() {
  local s="$1"
  if [ -n "$sandbox" ]; then
    s="${s//"/private$sandbox"/<sandbox>}"
    s="${s//"$sandbox"/<sandbox>}"
  fi
  s="${s//"$REPO_ROOT"/<repo>}"
  if [ -n "${HOME:-}" ] && [ "$HOME" != "/" ]; then s="${s//"$HOME"/~}"; fi
  printf '%s' "$s"
}

# say LEVEL MESSAGE...  -> "[HH:MM:SS] LEVEL message"; PASS/FAIL lines are also appended (plain) to --log-out.
say() {
  local level="$1"; shift
  local msg ts plain
  msg="$(scrub "$*")"
  ts="$(date +%H:%M:%S)"
  plain="[$ts] $level $msg"
  if [ "$USE_COLOR" = 1 ]; then
    case "$level" in
      PASS) printf '[%s] \033[32m%s\033[0m %s\n' "$ts" "$level" "$msg" ;;
      FAIL) printf '[%s] \033[31m%s\033[0m %s\n' "$ts" "$level" "$msg" ;;
      STEP) printf '[%s] \033[1m%s %s\033[0m\n' "$ts" "$level" "$msg" ;;
      *) printf '%s\n' "$plain" ;;
    esac
  else
    printf '%s\n' "$plain"
  fi
  if [ -n "$LOG_OUT" ]; then
    case "$level" in PASS|FAIL) printf '%s\n' "$plain" >> "$LOG_OUT" ;; esac
  fi
  return 0
}

# Echo each line of a command's output through say with the PASS/FAIL prefix it already carries.
say_lines() {
  local line
  while IFS= read -r line; do
    case "$line" in
      PASS\ *) say PASS "${line#PASS }" ;;
      FAIL\ *) say FAIL "${line#FAIL }" ;;
      *) say INFO "$line" ;;
    esac
  done
}

# ---------------------------------------------------------------- cleanup

alive() { [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null; }

stop_pid() {
  local pid="$1"
  if alive "$pid"; then
    kill "$pid" 2>/dev/null || true
    sleep 0.2
    if alive "$pid"; then kill -9 "$pid" 2>/dev/null || true; fi
    wait "$pid" 2>/dev/null || true
  fi
  return 0
}

remove_sandbox() {
  local dir="$sandbox"
  [ "$KEEP" = 0 ] || return 0
  [ -n "$dir" ] || return 0
  case "$dir" in
    *..*) return 0 ;;
    "$TMP_ROOT"/?*) rm -rf -- "$dir" ;;
  esac
  return 0
}

cleanup_run() {
  stop_pid "$CREW_PID"
  stop_pid "$FAKE_PID"
  CREW_PID=""
  FAKE_PID=""
  remove_sandbox
  sandbox=""
  return 0
}

trap cleanup_run EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---------------------------------------------------------------- scenario pieces

make_fixture() {
  local name="$1" dir="$sandbox/scratch/$1"
  mkdir -p "$dir/src"
  : > "$dir/.night-shift-scratch-copy"
  printf '# %s\n\nRun the tool with `python3 src/old_tool.py` to get started.\n' "$name" > "$dir/README.md"
  printf 'print("%s")\n' "$name" > "$dir/src/tool.py"
  git -C "$dir" init -q
  git -C "$dir" config user.name night-shift
  git -C "$dir" config user.email night-shift@example.invalid
  git -C "$dir" config commit.gpgsign false
  git -C "$dir" -c core.hooksPath=/dev/null add README.md
  git -C "$dir" -c core.hooksPath=/dev/null commit -q -m "Night Shift scratch baseline"
}

build_sandbox() {
  sandbox="$(mktemp -d "$TMP_ROOT/night-shift-plug.XXXXXX")"
  cp -R "$REPO_ROOT/crew" "$sandbox/crew"
  cp "$REPO_ROOT/package.json" "$sandbox/package.json"
  ln -s "$REPO_ROOT/node_modules" "$sandbox/node_modules"
  mkdir -p "$sandbox/scratch"
  : > "$sandbox/scratch/.night-shift-scratch"
  local name
  for name in alpha bravo charlie; do make_fixture "$name"; done
}

start_fake_ollama() {
  node "$REPO_ROOT/scripts/fake_ollama.js" --log "$sandbox/fake-ollama.log" --port 0 \
    > "$sandbox/fake-ollama.out" 2>&1 &
  FAKE_PID=$!
  local i port=""
  for i in $(seq 1 100); do
    port="$(sed -n 's/^PORT=\([0-9][0-9]*\)$/\1/p' "$sandbox/fake-ollama.out" 2>/dev/null | head -n 1 || true)"
    [ -z "$port" ] || break
    alive "$FAKE_PID" || break
    sleep 0.1
  done
  [ -n "$port" ] || return 1
  OLLAMA_URL="http://127.0.0.1:$port/api/generate"
}

# start_crew PAUSE_MS APPEND(0|1): launches the real orchestrator in the background; sets CREW_PID.
start_crew() {
  local pause="$1" append="$2"
  if [ "$append" = 1 ]; then
    (
      cd "$sandbox"
      NIGHT_SHIFT_RUN_DIR=runs/plug NIGHT_SHIFT_OLLAMA_URL="$OLLAMA_URL" NIGHT_SHIFT_SUBSTEP_PAUSE_MS="$pause" \
        exec node crew/orchestrator.js --repos "$REPOS" --interval-min 25 --once
    ) >> "$sandbox/crew.out" 2>&1 &
  else
    (
      cd "$sandbox"
      NIGHT_SHIFT_RUN_DIR=runs/plug NIGHT_SHIFT_OLLAMA_URL="$OLLAMA_URL" NIGHT_SHIFT_SUBSTEP_PAUSE_MS="$pause" \
        exec node crew/orchestrator.js --repos "$REPOS" --interval-min 25 --once
    ) > "$sandbox/crew.out" 2>&1 &
  fi
  CREW_PID=$!
}

plug_check() { node "$REPO_ROOT/scripts/plug_check.js" "$@"; }

count_lines() { wc -l | tr -d ' '; }

# ---------------------------------------------------------------- one run

# Returns 0 only if every check passed. Never relies on `set -e` (it is disabled inside `if run_once`).
run_once() {
  local ok=1 rc out jsonl state fakearg

  say STEP "build sandbox"
  if ! build_sandbox; then say FAIL "could not build sandbox"; return 1; fi
  jsonl="$sandbox/runs/plug/orchestrator.jsonl"
  state="$sandbox/runs/plug/orchestrator-state.json"
  say PASS "sandbox ready: crew + 3 fixture repos (alpha, bravo, charlie) at <sandbox>"

  if [ "$REAL_MODEL" = 1 ]; then
    OLLAMA_URL="http://127.0.0.1:11434/api/generate"
    fakearg="-"
    say INFO "model: local Ollama qwen2.5-coder:7b"
  else
    fakearg="$sandbox/fake-ollama.log"
    if ! start_fake_ollama; then say FAIL "fake ollama server did not report a port within 10 s"; return 1; fi
    say INFO "model: deterministic stand-in server (hermetic)"
  fi

  say STEP "start crew"
  start_crew 1500 0
  sleep 1
  if alive "$CREW_PID"; then
    say PASS "crew running (pid $CREW_PID), repos $REPOS, target: $KILLED_REPO / $KILLED_STEP / $KILLED_SUB"
  else
    say FAIL "crew exited within 1 s of starting"
    return 1
  fi

  say STEP "wait for the upgrade agent"
  rc=0
  out="$(plug_check wait-substep "$jsonl" "$KILLED_REPO" "$KILLED_STEP" "$KILLED_SUB" 180 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ] || [ "$out" != "FOUND" ]; then
    say FAIL "timed out waiting for $KILLED_REPO/$KILLED_STEP/$KILLED_SUB (${out:-no output})"
    return 1
  fi
  say PASS "upgrade agent has written the fix for $KILLED_REPO and not yet verified it"
  rc=0
  out="$(plug_check inflight "$state" 2>&1)" || rc=$?
  if [ "$rc" -ne 0 ]; then
    say FAIL "checkpoint shows nothing in flight ($out)"
    ok=0
  else
    say INFO "checkpoint in flight: $out"
  fi

  say STEP "kill -9"
  local killed_pid="$CREW_PID"
  kill -9 "$killed_pid" 2>/dev/null || true
  rc=0
  wait "$killed_pid" 2>/dev/null || rc=$?
  CREW_PID=""
  if [ "$rc" -eq 137 ]; then
    say PASS "killed pid $killed_pid with SIGKILL (exit status 137)"
  else
    say FAIL "pid $killed_pid did not die from SIGKILL (exit status $rc)"
    ok=0
  fi

  say STEP "restart"
  start_crew 0 1
  say INFO "restarted crew (pid $CREW_PID), same command, no pause"
  local waited=0
  while alive "$CREW_PID" && [ "$waited" -lt 480 ]; do
    sleep 0.5
    waited=$((waited + 1))
  done
  if alive "$CREW_PID"; then
    kill -9 "$CREW_PID" 2>/dev/null || true
    wait "$CREW_PID" 2>/dev/null || true
    CREW_PID=""
    say FAIL "restarted crew did not finish within 240 s; killed it"
    ok=0
  else
    rc=0
    wait "$CREW_PID" 2>/dev/null || rc=$?
    CREW_PID=""
    if [ "$rc" -eq 0 ]; then
      say PASS "restarted crew finished (exit status 0)"
    else
      say FAIL "restarted crew exited with status $rc"
      ok=0
    fi
  fi

  say STEP "verify"
  rc=0
  out="$(plug_check verify "$jsonl" "$state" "$fakearg" "$REPOS" "$KILLED_REPO" "$KILLED_STEP" "$KILLED_SUB" 2>&1)" || rc=$?
  printf '%s\n' "$out" | say_lines
  if [ "$rc" -ne 0 ]; then ok=0; fi

  local readme="$sandbox/scratch/$KILLED_REPO/README.md" fixed old commits r
  fixed="$(grep -o 'src/tool\.py' "$readme" 2>/dev/null | count_lines)"
  old="$(grep -o 'src/old_tool\.py' "$readme" 2>/dev/null | count_lines)"
  commits="$(git -C "$sandbox/scratch/$KILLED_REPO" log --oneline 2>/dev/null | count_lines)"
  if [ "$REAL_MODEL" = 1 ]; then
    # A real model chooses its own plan, so only "no duplicate application" is checkable.
    if [ "$commits" -le 2 ]; then
      say PASS "$KILLED_REPO git history has $commits commits (at most baseline + one Night Shift commit)"
    else
      say FAIL "$KILLED_REPO git history has $commits commits, expected at most 2"
      ok=0
    fi
  else
    if [ "$fixed" = 1 ] && [ "$old" = 0 ]; then
      say PASS "$KILLED_REPO README fixed exactly once (src/tool.py x1, src/old_tool.py x0)"
    else
      say FAIL "$KILLED_REPO README fix wrong (src/tool.py x$fixed, src/old_tool.py x$old)"
      ok=0
    fi
    if [ "$commits" = 2 ]; then
      say PASS "$KILLED_REPO git history: baseline + exactly one Night Shift commit"
    else
      say FAIL "$KILLED_REPO git history has $commits commits, expected 2"
      ok=0
    fi
  fi
  for r in alpha bravo charlie; do
    if [ -s "$sandbox/checkpoints/report-$r.md" ]; then
      say PASS "morning report for $r exists (<sandbox>/checkpoints/report-$r.md)"
    else
      say FAIL "morning report for $r missing or empty"
      ok=0
    fi
  done

  if [ "$ok" = 1 ]; then
    local replayed
    replayed="$(grep '"event":"SUBSTEP_REPLAYED"' "$jsonl" 2>/dev/null | grep -c "\"repo\":\"$KILLED_REPO\"" || true)"
    say INFO "resume point: repo=$KILLED_REPO step=$KILLED_STEP sub=$KILLED_SUB (replayed ${replayed:-0} journaled sub-steps, did not redo triage or planner)"
  fi
  return $((1 - ok))
}

# Append the killed repo's event excerpt to --log-out (plain text, scrubbed).
append_excerpt() {
  [ -n "$LOG_OUT" ] || return 0
  local jsonl="$sandbox/runs/plug/orchestrator.jsonl" line
  [ -f "$jsonl" ] || return 0
  plug_check excerpt "$jsonl" "$KILLED_REPO" 2>/dev/null | while IFS= read -r line; do
    printf '[%s] INFO excerpt %s\n' "$(date +%H:%M:%S)" "$(scrub "$line")" >> "$LOG_OUT"
  done || true
  return 0
}

# ---------------------------------------------------------------- main

if [ "$REAL_MODEL" = 1 ]; then
  if ! curl -s -m 3 127.0.0.1:11434/api/tags > /dev/null 2>&1; then
    say FAIL "--real-model: no local Ollama answering at 127.0.0.1:11434 (start it with 'ollama serve' and pull qwen2.5-coder:7b)"
    exit 1
  fi
fi

say STEP "Night Shift crash-safety demo: kill -9 the crew mid-upgrade, then resume"

passed=0
failed=0
n=1
while [ "$n" -le "$RUNS" ]; do
  if [ "$RUNS" -gt 1 ]; then say INFO "run $n of $RUNS"; fi
  if [ -n "$LOG_OUT" ]; then
    printf '[%s] INFO run %s of %s\n' "$(date +%H:%M:%S)" "$n" "$RUNS" >> "$LOG_OUT"
  fi
  if run_once; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
  fi
  append_excerpt
  if [ "$KEEP" = 1 ] && [ -n "$sandbox" ]; then say INFO "sandbox kept: <tmp>/$(basename -- "$sandbox")"; fi
  cleanup_run
  n=$((n + 1))
done

if [ "$failed" -eq 0 ]; then
  say PASS "RESULT: $passed/$RUNS runs PASS"
  exit 0
fi
say FAIL "RESULT: $failed/$RUNS runs FAIL ($passed passed)"
exit 1

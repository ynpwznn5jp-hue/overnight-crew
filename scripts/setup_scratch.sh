#!/usr/bin/env bash
# Create a scratch copy of a repo for the Night Shift triage module.
#
#   scripts/setup_scratch.sh SOURCE_DIR [NAME]
#
# Copies SOURCE_DIR to ./scratch/NAME (default: basename of SOURCE_DIR) and prints the
# destination path. The source is only ever read; if it is a git work tree its
# `git status` is compared before and after, and the script fails if it changed.
# .git, node_modules, .env files and ./scratch itself are not copied.
#
# crew/triage.js only accepts repos that carry the marker files written here.
set -euo pipefail

ROOT_MARKER=".night-shift-scratch"
COPY_MARKER=".night-shift-scratch-copy"

die() { echo "setup_scratch: $*" >&2; exit 1; }

[ $# -ge 1 ] && [ $# -le 2 ] || die "usage: scripts/setup_scratch.sh SOURCE_DIR [NAME]"

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
scratch="$project_root/scratch"

[ -d "$1" ] || die "source is not a directory: $1"
src="$(cd "$1" && pwd -P)"

name="${2:-$(basename "$src")}"
case "$name" in
  [A-Za-z0-9]*) ;;
  *) die "invalid name '$name' (must start with a letter or digit)" ;;
esac
case "$name" in
  *[!A-Za-z0-9._-]*) die "invalid name '$name' (allowed: letters, digits, '.', '_', '-')" ;;
esac

case "$src/" in
  "$scratch"/*) die "source is already inside scratch: $src" ;;
esac

[ ! -L "$scratch" ] || die "$scratch is a symlink; refusing"
mkdir -p "$scratch"
touch "$scratch/$ROOT_MARKER"

dest="$scratch/$name"
[ ! -e "$dest" ] && [ ! -L "$dest" ] || die "destination already exists: $dest"

git_status() {
  if git -C "$src" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$src" status --porcelain --untracked-files=all 2>/dev/null || true
  fi
}
before="$(git_status)"

mkdir "$dest"
created=1
cleanup() {
  if [ "${created:-0}" = 1 ]; then
    rm -rf -- "$dest"
  fi
}
trap cleanup EXIT

tar -C "$src" -cf - \
    --exclude='./.git' --exclude='./node_modules' --exclude='./scratch' \
    --exclude='./.env' --exclude='./.env.*' . \
  | tar -C "$dest" -xf -

printf 'scratch copy "%s" created %s\n' "$name" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$dest/$COPY_MARKER"

# Install locked npm dependencies in the scratch copy only so baseline tests can run.
if [ -f "$dest/package.json" ] && [ -f "$dest/package-lock.json" ]; then
  (cd "$dest" && npm ci --ignore-scripts --no-audit --no-fund)
fi

# Give the reviewer an isolated baseline. Track only files the safe fixer may edit.
git -C "$dest" init --quiet
tracked=()
for file in README.md package.json package-lock.json; do
  if [ -f "$dest/$file" ] && [ ! -L "$dest/$file" ]; then tracked+=("$file"); fi
done
if [ "${#tracked[@]}" -gt 0 ]; then
  python3 "$project_root/scripts/redact_sessions.py"
  python3 "$project_root/scripts/pii_check.py" "${tracked[@]/#/$dest/}"
  git -C "$dest" -c core.hooksPath=/dev/null add -- "${tracked[@]}"
  git -C "$dest" -c core.hooksPath=/dev/null commit -qm "Night Shift scratch baseline"
fi

after="$(git_status)"
[ "$before" = "$after" ] || die "source git status changed during copy; aborting"

created=0
echo "$dest"

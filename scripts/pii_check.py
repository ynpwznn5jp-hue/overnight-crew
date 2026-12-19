#!/usr/bin/env python3
"""PII scrubber for the overnight-crew repo.

    python3 scripts/pii_check.py            # check staged + tracked files, exit 1 on any hit
    python3 scripts/pii_check.py PATH...    # check specific files

Run before every commit (the crew calls it before pushing anything).
"""
import re
import subprocess
import sys
from pathlib import Path

PATTERNS = [
    r"[A-Za-z0-9._%+-]+@(gmail|icloud|privaterelay\.appleid)\.com",
    r"christopher" + r"dunn321",
    r"red\s+" + r"morganite",
    r"\b78610\b",
    r"\bbuda\b",
    r"831[-. ]?252[-. ]?6446",
    r"/Users/chrisdunn",
    r"\bchrisdunn\b",
    r"\bchristopher\b",
    r"(?<!\d)\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?!\d)",
]
RX = [re.compile(p, re.I) for p in PATTERNS]
SKIP = {"scripts/pii_check.py", "scripts/redact_sessions.py", "package-lock.json"}


def files(argv):
    if argv:
        return argv
    out = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"],
                         capture_output=True, text=True, check=True).stdout
    return [f for f in out.splitlines() if f and f not in SKIP]


def main(argv):
    hits = 0
    for f in files(argv):
        p = Path(f).resolve()
        try:
            p.relative_to(Path.cwd().resolve())
        except ValueError:
            print(f"{f}: refusing path outside repository", file=sys.stderr)
            return 2
        if not p.is_file() or p.stat().st_size > 5_000_000:
            continue
        try:
            text = p.read_text(errors="ignore")
        except OSError:
            continue
        for n, line in enumerate(text.splitlines(), 1):
            for rx in RX:
                if rx.search(line):
                    print(f"{f}:{n}: matches {rx.pattern}")
                    hits += 1
                    break
    print(f"pii_check: {hits} hit(s)")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

#!/usr/bin/env python3
"""Redact personal paths and identifiers from Tirion session exports before committing.

    python3 scripts/redact_sessions.py tirion-sessions/*.html tirion-sessions/*.json

Only replaces identifiers (home path, username, email, phone, address); conversation content
is otherwise untouched, so the export remains an authentic record of the session.
"""
import re
import sys
from pathlib import Path

SUBS = [
    (re.compile("/Users/" + "chrisdunn"), "~"),
    (re.compile(r"/private/var/folders/[A-Za-z0-9_+/-]+"), "[temporary path]"),
    (re.compile("christopher" + "dunn321", re.I), "user"),
    (re.compile(r"[A-Za-z0-9._%+-]+@(gmail|icloud|privaterelay\.appleid)\.com", re.I), "user@example.com"),
    (re.compile(r"\bchris" + r"dunn\b", re.I), "user"),
    (re.compile(r"\bChristopher\b"), "Chris"),
    (re.compile("466 Red " + "Morganite" + r"[^<\"\n]*", re.I), "[address]"),
    (re.compile(r"831[-. ]?252[-. ]?" + "6446"), "[phone]"),
]

for f in sys.argv[1:]:
    p = Path(f).resolve()
    try:
        p.relative_to(Path.cwd().resolve())
    except ValueError:
        print(f"{f}: refusing path outside repository", file=sys.stderr)
        sys.exit(2)
    if not p.is_file():
        continue
    t = p.read_text(errors="ignore")
    n = 0
    for rx, rep in SUBS:
        t, k = rx.subn(rep, t)
        n += k
    p.write_text(t)
    print(f"{f}: {n} redactions")

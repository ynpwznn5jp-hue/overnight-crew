# Hand-edited files

| File | Line range | Reason |
|---|---:|---|
| `crew/orchestrator.js` | 99 | Unwrap Omega tool-result `content` before passing context to downstream stages; the original input envelope dropped repo/triage fields and caused planner failure. |

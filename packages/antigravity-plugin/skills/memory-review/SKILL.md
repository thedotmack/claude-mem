---
name: memory-review
description: Audit recent CMEM observations, redact sensitive details, and promote repeated lessons into Antigravity rules or skills.
---

Help the user review recent session memories and turn recurring lessons into permanent workspace guidance:

1. Call `search({ project })` and `timeline({ anchor })` to inspect recent observations and decisions for the current project.
2. Call `get_observations({ ids })` on items that look stale, noisy, sensitive, or repeatedly re-discovered.
3. Flag any observations that should be updated, redacted, or forgotten, and summarize recurring repo invariants or workflow rules.
4. When a lesson recurs across multiple sessions, propose a concise rule edit for `AGENTS.md` / `GEMINI.md` or a targeted Antigravity skill (bridging automatic CMEM capture with `/learn`).
5. Wait for user confirmation before modifying workspace rule files.

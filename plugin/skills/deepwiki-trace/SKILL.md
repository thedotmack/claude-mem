---
name: deepwiki-trace
description: >-
  Locate code, check blast radius (dependents and dependencies), read line-numbered
  snippets, and see current reviewed checkout decisions in one call using the opt-in
  `deepwiki_trace` MCP tool in enrolled local repositories. Skip in unenrolled repos.
---

# DeepWiki Code Trace

Use `deepwiki_trace({query})` **before** running Grep, Glob, or reading files whenever `deepwiki_trace` is advertised and you are working inside an enrolled local checkout.

## What one call gives you

- **Reviewed Checkout Decisions** — user-approved current rules for the matched files (with recorded date). Always follow these over older conflicting memory notes.
- **Entry Points** — ranked hand-written code ahead of generated stubs and test fixtures.
- **Blast Radius & Dependencies** — multi-hop import/dependent graph (up to depth 3) plus the shortest import path connecting top matches.
- **Per-File Staleness Flags** — if local files changed on disk since the last index, only those drifted files are flagged; read them directly and trust everything else.
- **Line-Numbered Source Snippets** — verbatim code safe to edit from without re-reading the same file.

## When to call it first

- *"How does X work?"* or *"Where is Y implemented?"* -> `deepwiki_trace({query: "X"})`
- *"What breaks if I change `foo`?"* -> `deepwiki_trace({query: "foo", depth: 2})`
- *"Update `file.ts` to match our decided policy"* -> `deepwiki_trace({query: "file.ts"})` surfaces any current reviewed decision alongside the code.

## When to skip it

- If `deepwiki_trace` is not advertised (the user has not opted in), or if it replies that the current directory is not in an enrolled checkout, **skip it for the rest of this repository** and use built-in Read, Grep, and Glob tools directly.
- Never index or enable DeepWiki on the user's behalf; only mention `npx claude-mem deepwiki setup` if they ask.

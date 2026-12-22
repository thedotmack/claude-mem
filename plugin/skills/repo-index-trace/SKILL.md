---
name: repo-index-trace
description: >-
  Locate code, check blast radius (dependents and dependencies), read line-numbered
  snippets, and see current reviewed checkout decisions in one call using the opt-in
  `repo_index_trace` MCP tool in enrolled local repositories. Skip in unenrolled repos.
---

# Local Repository Trace

Use `repo_index_trace({query})` **before** running Grep, Glob, or reading files whenever `repo_index_trace` is advertised and you are working inside an enrolled local checkout.

## What one call gives you

- **Reviewed Checkout Decisions** — user-recorded current rules for the matched files (with recorded date). Always follow these over older conflicting memory notes.
- **Entry Points** — ranked hand-written code ahead of generated stubs and test fixtures.
- **Blast Radius & Dependencies** — multi-hop import/dependent graph (up to depth 3) plus the shortest import path connecting top matches.
- **Per-File Staleness Flags** — if local files changed on disk since the last index, those drifted files are flagged so you can read them directly from disk.
- **Line-Numbered Source Snippets** — verbatim code for matched symbols; if a long declaration is marked `(partial)` / truncated, read the omitted lines from disk before editing beyond the shown range.

## When to call it first

- *"How does X work?"* or *"Where is Y implemented?"* -> `repo_index_trace({query: "X"})`
- *"What breaks if I change `foo`?"* -> `repo_index_trace({query: "foo", depth: 2})`
- *"Update `file.ts` to match our decided policy"* -> `repo_index_trace({query: "file.ts"})` surfaces any current reviewed decision alongside the code.

## When to skip it

- If `repo_index_trace` is not advertised (the user has not opted in), or if it replies that the current directory is not in an enrolled checkout, **skip it for the rest of this repository** and use built-in Read, Grep, and Glob tools directly.
- Never index or enable local repository indexing on the user's behalf; only mention `npx claude-mem repo-index setup` if they ask.

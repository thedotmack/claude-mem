# Opt-in Local Repository Index, Trace, and Reviewed Decisions

This optional POSIX feature maintains a local SQLite index of file paths, Tree-sitter declarations, resolved import edges, and checkout-scoped reviewed decisions for Git folders you explicitly choose. When recall is opted in, it offers compact prompt-time location hints and an on-demand read-only `repo_index_trace` MCP tool.

## Defaults and boundaries

- **Off by default.** Installing Claude-Mem never discovers repositories, writes indexes, or advertises `repo_index_trace`.
- **Explicit opt-in.** Run `npx claude-mem repo-index setup` (or from a local build, `node dist/npx-cli/index.js repo-index setup`) to choose folders. Prompt-time recall and the `repo_index_trace` MCP tool stay **off** unless explicitly enabled.
- **Consent and exclusions.** Respects `CLAUDE_MEM_EXCLUDED_PROJECTS` (both top-level and `env`-wrapped `settings.json`), `CLAUDE_MEM_REPO_RECALL_PAUSED`, and `CLAUDE_MEM_DISABLED`. Excluded, symlinked, and skipped directories are pruned before scanning and removed on refresh.
- **No source bodies in SQLite or network calls.** The local SQLite database (`~/.claude-mem-lab/ri/map.sqlite`) stores file paths, stamps, declarations, import edges, and explicit user-recorded decisions only. `repo_index_trace` reads current snippets on demand from local disk and flags any files modified since the last index.
- **Incremental refresh.** Replacing indexed source content drops old parse facts and symbol postings once no indexed file references them. Identical content shared by other checkouts stays indexed, and reviewed decisions remain available with their existing staleness status.

## Commands

```sh
# Interactive setup (creates an isolated Python venv after confirmation)
npx claude-mem repo-index setup

# Non-interactive enrollment (indexing only; add --recall to enable prompt hints and repo_index_trace)
npx claude-mem repo-index enable /path/to/workspace --no-watch

# Read-only corpus census (counts code, tests, fixtures, and generated files)
npx claude-mem repo-index census

# Structural code trace: entry points, BFS blast radius, snippets, staleness, and reviewed decisions
npx claude-mem repo-index trace "verifySessionToken" --depth 2

# Record or list reviewed checkout decisions pinned to a file's current fingerprint
npx claude-mem repo-index decision src/auth.ts \
  --approach "Verify tokens strictly against active key set" \
  --reason "Prevent stale signing key reuse" \
  --evidence "Security review signoff"
npx claude-mem repo-index decisions

# Preview prompt recall, check status, refresh, or disable (--forget deletes map.sqlite)
printf 'Where is findRecord defined?\n' | npx claude-mem repo-index preview
npx claude-mem repo-index status
npx claude-mem repo-index refresh
npx claude-mem repo-index disable --forget
```

For a known file, search by its indexed filename (such as `file.ts`) or checkout-relative path (such as `src/file.ts`). Use the relative path to disambiguate files with the same name. Snippet ranges describe the source lines actually returned; a partial snippet signals that more code should be read from disk, including the last displayed line when it is marked as cut within the line.

A checkout covered by a selected parent folder cannot be removed individually in the viewer, even if it was also selected directly. Update the covering folder selection first.

Pause prompt recall and `repo_index_trace` at any time via **Settings → Privacy → Pause repository recall** (`CLAUDE_MEM_REPO_RECALL_PAUSED=true`).

## Attribution

Generated-file classification, corpus census, suffix query stemming, project-name de-biasing, level-batched BFS traversal, per-file staleness notices, and compact trace formatting include portions adapted from Google LLC's [SpannerCG](https://github.com/cloudspannerecosystem/spannercg) under the MIT License (Copyright 2026 Google LLC).

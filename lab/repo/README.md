# Opt-in Local Repository Index and Recall Pilot

This optional POSIX pilot maintains a local SQLite index of file paths, Tree-sitter declarations, and resolved import edges for Git folders you explicitly choose, and can optionally add compact location hints (at most 800 characters) to eligible prompts.

## Defaults and boundaries

- **Off by default.** Installing Claude-Mem never discovers repositories, writes indexes, or prompts for repository access.
- **Explicit opt-in.** Run `npx claude-mem repo-index setup` (or from a local build, `node dist/npx-cli/index.js repo-index setup`) to choose folders. Prompt-time recall defaults to **off** unless explicitly enabled.
- **Consent and exclusions.** Respects `CLAUDE_MEM_EXCLUDED_PROJECTS` (both top-level and `env`-wrapped `settings.json`), `CLAUDE_MEM_REPO_RECALL_PAUSED`, and `CLAUDE_MEM_DISABLED`. Excluded, symlinked, and skipped directories are pruned before scanning and removed on refresh.
- **No source bodies or network calls.** The local SQLite database (`~/.claude-mem-lab/ri/map.sqlite`) stores file paths, stamps, declarations, and import edges only. Private prompts (`<private>`) and internal payloads never trigger recall.

## Commands

```sh
# Interactive setup (creates an isolated Python venv after confirmation)
npx claude-mem repo-index setup

# Non-interactive enrollment (indexing only; add --recall to enable prompt hints)
npx claude-mem repo-index enable /path/to/workspace --no-watch

# Preview what recall would return for a prompt in the current checkout (local only)
printf 'Where is findRecord defined?\n' | npx claude-mem repo-index preview

# Check status, refresh index, or disable (use --forget to also delete map.sqlite)
npx claude-mem repo-index status
npx claude-mem repo-index refresh
npx claude-mem repo-index disable --forget
```

Pause prompt injection at any time via **Settings → Privacy → Pause repository recall** (`CLAUDE_MEM_REPO_RECALL_PAUSED=true`).

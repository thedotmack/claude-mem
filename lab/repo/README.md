# Local repository intelligence pilot

This pilot adds an opt-in local executable to the installer. It does not replace the installed worker. No remote model, embedding service, source upload or Git fetch is required. Local Git checkouts, including linked worktrees, remain separate. Use Python 3.12+ with SQLite and a POSIX host. The benchmark and hybrid mode also use Bun and the release's Node dependencies.

## Use

From the checkout root, create the local Python environment once.

```sh
python3 -m venv .venv
.venv/bin/pip install -r lab/repo/requirements.txt
export RI="$PWD/lab/repo/run"
"$RI" install "$HOME/Projects"
"$RI" list
"$RI" overview
"$RI" search generateServerSessionStartContext
"$RI" neighbors src/services/context/ContextBuilder.ts
"$RI" watch
```

Run project commands inside the desired checkout. The first positional directory on install scopes discovery. With no directories, install scans eligible working trees under the current user's home. The current checkout gets priority within scope. The lab reads comma-separated CLAUDE_MEM_EXCLUDED_PROJECTS patterns and skips common dependency, build, system, hidden and sensitive paths. Its glob handling approximates CMEM. Review scope before using on a shared machine. The lab uses file eligibility heuristics and cannot guarantee that all sensitive names are filtered. It does not index every mounted volume, non-Git directory or hidden workspace.

For a local build of the installer, set CLAUDE_MEM_REPO_LAB to the absolute path of the trusted run script before a fresh install. After worker startup the installer launches discovery as a detached job. This environment flag is specific to this branch. Set CLAUDE_MEM_REPO_SIGNALS=1 to include local workflow analysis. No live install, persistent service or shell profile change is necessary to test the CLI.

- `install --signals` also links observation IDs from the existing local SQLite store and aggregates top-level Claude Code tool calls from session JSONL. It never queues prompts for inference. Re-run to refresh these links and aggregates. Use `profile`, `profile --all`, `skills`, or `skills NAME` to inspect them. Skill declarations and invocations are separate. Session totals cover matched sessions with tools. Review-like shell commands show attempted actions, without exit status or proof of approval.
- `search "question" --memory-project CMEM` combines local SessionSearch results with lexical matches and direct dependency neighbors. Only memory links to the selected checkout can affect ranking. Without the flag the search uses the repository index and lists any linked observation IDs. No automatic remote disclosure is enabled.
- `hook` accepts Claude Code UserPromptSubmit JSON on stdin. It returns up to five local candidates for the request's cwd. Registering this hook would send derived context to the configured agent and potentially its provider. It is deliberately disconnected from live clients. Test locally with `echo '{"prompt":"generateServerSessionStartContext"}' | "$RI" hook`.
- `watch` monitors the current checkout until interrupted. `watch --all` covers currently indexed checkouts. The watcher debounces filesystem events and reconciles at startup and every 30 minutes. It checks file metadata and reparses changed, uncached blobs. It rebuilds dependencies for affected checkouts. New clones require rediscovery. Run `scan` to reconcile one checkout. No watcher is left running after the tests.
- `forget` removes the current checkout and unreferenced derived records. Stop the watcher first and exclude the project before rediscovery to keep it out. Set CMEM_REPO_HOME to isolate a new database. The default location is ~/.claude-mem-lab/ri/map.sqlite. The database includes private paths, symbols, possible literal destinations, file activity and action counts. Keep it local.

## Verification

Run from the root with dependencies installed. The code baseline requires a functional compatible Tree-sitter CLI in PATH. The replay reads the local Claude-Mem database and requires a prior scan with signals. It prints aggregates. Results depend on the local data and current checkout revisions. The tokenizer may download its public vocabulary on first use.

```sh
.venv/bin/python lab/repo/test_lab.py -v
"$HOME/.local/bin/mac-heavy" -- .venv/bin/python lab/repo/bench.py code
"$HOME/.local/bin/mac-heavy" -- .venv/bin/python lab/repo/bench.py replay
```

On hosts without mac-heavy, run the Python commands directly. The runner uses a separate process for the current checkout’s SessionSearch and smart_search code. Replay compares the persisted lookup with the in-memory ranker and reconstructs pre-request snapshots from Git objects in memory. It never checks out old revisions.

## Limits

- Syntax support covers TS/TSX, JS/JSX and Python up to 512 KiB. Other eligible files contribute paths. Import edges are best effort. The overview is generated locally from evidence on request. It does not resolve all aliases, infer runtime data flow or generate a prose wiki.
- The latest 500 non-merge commits supply weekly project activity. Counts include all contributors. The latest HEAD timestamp is separate. Repositories without commits have no history.
- Links use paths, without reliable rename lineage or reused-path detection. Ignored files, malformed sessions, edits outside tracked roots and incomplete logs can distort coverage. The workflow sample excludes Codex, subagent streams and unmatched workspaces.
- No resource quota, dashboard integration, installer-wide rollout or automatic background restart is included. This prototype needs privacy and scale testing before shipping.

Run `.venv/bin/python lab/repo/read_cost.py` to count raw JS, TS and Python source tokens in the pinned release. This is a reading-cost proxy. It does not run learn-codebase.

## GitHub onboarding pilot

The optional connector uses a dedicated GitHub App. CMEM account sign-in, including Google sign-in, is independent. This pilot does not use personal access tokens, gh credentials or the CMEM cloud login. Use a trusted app registered for device flow with expiring user access tokens, only read access to Contents and the default read access to Metadata. Configure its public identifiers in the installer environment. Never supply a private key or client secret.

```sh
export CLAUDE_MEM_REPO_LAB="$PWD/lab/repo/run"
export CMEM_GITHUB_CLIENT_ID='<public client ID>'
export CMEM_GITHUB_APP_SLUG='<app URL slug>'
"$CLAUDE_MEM_REPO_LAB" github connect
```

Run the direct command to test without reinstalling. The branch's built installer also offers this step on an interactive fresh install when the worker is reachable and all three variables are set. Skipping leaves local discovery running. Without an app registration the installer does not offer GitHub. No public registration is bundled.

1. Follow the app installation link for each personal or organization account. If approval is required, request it from the organization owner and retry when granted. Authorize the CLI using the GitHub device code in your own browser.
2. Review the signed-in identity, accessible repositories and estimated sizes. Select numeric IDs or type `all` to pin the current list. Verify the download count before confirming. GitHub repository sizes are approximate, not a guarantee of required disk space. A first local scan still in progress can miss duplicates. Re-run sync after discovery.
3. Use the commands below with the numeric ID from the list. Search and overview are explicit terminal actions. The local agent hook, local aggregate database and cloud sync do not read remote indexes. Do not pipe private output to external services.

| Command after `lab/repo/run github` | Behavior |
|---|---|
| `list` | Recheck access and list selected repositories |
| `select` | Replace the selection, purge deselected indexes and sync |
| `sync` | Check the default branch and download changed snapshots |
| `watch` | Run sync every 15 minutes in the foreground with error backoff, interrupt to stop |
| `search 123 SymbolName` | Recheck access and rank local snapshot locations |
| `overview 123` | Show architecture evidence and snapshot SHA |
| `disconnect` | Remove local GitHub indexes and the pilot Keychain entry. Manage GitHub-side grants separately in GitHub settings |

**Storage and isolation.** The persistent grant uses macOS Keychain. If unavailable, choose an interactive temporary session with automatic cleanup. The pilot keeps selected IDs and a derived SQLite index for each downloaded repository in `$CMEM_REPO_HOME/github` (default `~/.claude-mem-lab/ri/github`). Each snapshot streams through a bounded archive reader. No worktree is materialized. No shell command, dependency installation or build runs against remote files. Private paths, names, symbols and possible storage destinations remain sensitive. Local matching recognizes canonical GitHub SSH and HTTPS origin names in the local index. Renamed repositories and nonstandard remote aliases may be missed. A matched local clone that disappears requires a fresh selection to enable downloading.

Revocation takes effect on the next online check. A missing or suspended installation drops the corresponding selection. If authorization cannot be verified, commands withhold results. Network errors leave existing snapshots on disk for retry. Full disconnection removes only the pilot's remote cache and local grant. Stop a running sync before disconnecting. Data already printed to a terminal cannot be retracted.

**Limits.** GitHub.com only. The pilot downloads the entire default-branch archive when the SHA changes. It skips unchanged SHAs and retains no remote commit history beyond the current revision and timestamp. Maximum expanded archive size is 512 MiB. Large repositories may need a future file-delta implementation. Local exclusions apply to remote names as owner/repo or basename patterns. Machine-specific absolute path rules do not identify a remote name, so review the repository selection. No background daemon is installed.

Run `.venv/bin/python -m unittest discover -s lab/repo` for offline tests. Run `.venv/bin/python lab/repo/public_smoke.py` for an optional network test of five known symbols in psf/requests with a temporary, unauthenticated cache. No private GitHub account is required for either check.

For direct CLI connection, you can set CMEM_GITHUB_APP_OWNER and CMEM_GITHUB_APP_SLUG instead of copying a public client ID. With CMEM_GITHUB_CLIENT_ID unset, the CLI verifies the owner, slug and read-only permissions using GitHub's public app metadata before beginning device authorization. This requires the app to be discoverable through GitHub's app endpoint. The installer prompt still expects a configured client ID.

If public lookup returns 404 in an interactive terminal, the connector can instead prompt for a public GitHub App Client ID from the registration's General settings. Confirm the app name and owner in GitHub before approving. The grant's permissions are checked during installation discovery.

To exercise private snapshot ingestion independently of app authorization, run `.venv/bin/python lab/repo/private_smoke.py OWNER/REPO` with the name of a small private test repository. This explicit diagnostic uses the GitHub CLI account and ephemeral indexes. It checks that up to 20 unique indexed symbols resolve to their recorded locations and that a second sync skips the unchanged archive. It does not establish app authentication or estimate real query accuracy.

### Reviewed portfolio experiment

Connect the read-only app first. From the checkout root run `.venv/bin/python lab/repo/portfolio.py plan OWNER`. Review the local `github/portfolio.json` under the pilot data directory before applying. The plan uses repository metadata and local Git origins. It skips forks, archived repositories and suspected sensitive collections. These heuristics can miss sensitive content. Put any additional repository IDs in `github/portfolio-skip.json` as a JSON array of strings and regenerate the plan. Keep both files private.

Run `.venv/bin/python lab/repo/portfolio.py apply` to select all reviewed remote entries, then `run` to refresh or `retry` for missing snapshots. Only apply expands selection. A newly visible repository requires a new plan and review. Changing the pilot selection does not change GitHub permissions. Use `lab/repo/run github disconnect` to clear the remote cache, inventory and grant. Account-level access can be removed separately on GitHub.

Run `.venv/bin/python lab/repo/portfolio_bench.py` for aggregate coverage, index consistency and a comparison with smart_search. This comparison fetches small, selected private snapshots again at the indexed SHA. It writes supported source files into a private temporary directory for the duration of the comparison and removes them on normal exit. It uses up to three unique top-level function or class names per project, sampled from source with a fixed seed. Output token counts exclude requests and tool overhead. The comparison measures known-name lookup in a specified project. Use the separate historical replay to study prompt-based memory recall.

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

## Learn my workspace

The draft package includes the POSIX runner. From a local build, run `node dist/npx-cli/index.js deepwiki setup`. Interactive setup asks before downloading binary wheels into a private versioned environment. The copy remains available if the package cache disappears. Rerun setup to enroll a newer version. From a trusted source checkout with the environment above, use the following commands. This remains an unreleased pilot.

```sh
export CLAUDE_MEM_REPO_LAB="$PWD/lab/repo/run"
bun src/npx-cli/index.ts deepwiki setup
bun src/npx-cli/index.ts deepwiki status
bun src/npx-cli/index.ts deepwiki refresh
bun src/npx-cli/index.ts deepwiki disable
```

The local installer offers setup after a fresh, interactive install when the worker is available and a bundled or explicitly configured runner is available. A blank folder skips setup. Noninteractive installs and updates never initiate discovery. Setup asks for a folder, permission to include locations in prompts, local memory ranking, optional parent-folder routing, optional refresh of an existing GitHub selection and background maintenance. Each enrollment replaces the previous folder list and settings. Keep the runner in a trusted location. Enabled hooks execute it under your account.

For explicit scope, run `"$RI" deepwiki enable "$HOME/Projects/example" --recall --memory`. Without a folder, enable selects the current directory. Without `--recall`, the workspace is index-only. Maintenance starts a detached process, watches edits and reconciles discovery about every 30 minutes. It can restart on a subsequent eligible hook. There is no login service. Use `--no-watch` for one scan, and refresh manually. Status includes the last scan, error count, process lock and database sizes. Disable removes enrollment and stops maintenance after its current operation. It retains existing indexes. Use forget in each checkout and GitHub disconnect to remove their respective data.

### Prompt context

The locally built session-init hook augments supported local interactive prompts after ordinary memory and rules. It requires the default pilot data directory. A custom CMEM_REPO_HOME isolates CLI experiments from the live hook. The handler leaves private, excluded, transcript-only and skipped turns alone. Retrieval has at most one second and returns up to five relative file locations with optional line numbers in 800 characters. No source bodies are included. Paths may be sensitive and any included context can reach the model provider. Use **Settings → Privacy → Pause DeepWiki recall** to suspend injection while leaving indexing on.

- `--memory` allows prior observations to influence ranking. The latest edit observation in this session can contribute up to two paths. Lookup falls back to the index if local memory is unavailable.
- By default the nearest Git checkout determines scope. `--follow` with `--memory` allows a session started directly in an enrolled non-Git parent directory to follow its last edited descendant checkout. This can choose the wrong project after a topic switch. Only enable it in a trusted workspace.
- To look across projects explicitly, pass `--share /absolute/path/to/a --share /absolute/path/to/b` with both checkouts in the selected folders. From a, ask `@repo:b findRecord`. Both endpoints must be shared. Missing, ambiguous and excluded targets yield no context. Remote-only GitHub snapshots stay out of automatic prompts.
- `--github` refreshes an existing reviewed selection during reconciliation. Use `deepwiki github connect` through the local Node CLI for first-time authorization. Future repositories require another selection.

### Measuring recall and cost

Run `.venv/bin/python lab/repo/session_bench.py` with the same workload coordinator as the other benchmarks. It uses recorded user prompts and later modified files as labels, checks earlier session observations, and reconstructs tracked files on the current Git history before each request. The replay simulates memory ranking and opted-in parent routing. Git timestamps approximate the then-current checkout. Paths created later cannot be found in these snapshots. Search results are a proxy for recall and do not measure task completion.

The replay counts added location tokens with o200k_base. Where local top-level Claude transcripts match by session ID, it also counts provider usage and Grep/Glob result text from the prompt until the next recorded prompt or 30 minutes, whichever comes first. A search result being present does not mean it could be removed.

For a prospective test, enroll a stable folder with `--recall --trial` and use `"$RI" deepwiki report` before disabling. Each eligible session is assigned to normal behavior or additional locations by a salted hash. The local ledger retains hashed IDs and first eligibility times. The report joins top-level Claude transcripts locally and counts deduplicated assistant message usage after enrollment. It separates normal input, output, cache creation and cache reads. Counts can include unfinished work and omit tools running in subagents. Compare similar workloads over enough sessions, keep settings fixed, and record success separately. A hook timeout can prevent an assigned session from receiving context. No paid agent runs start automatically.

## Standalone tools

- `install --signals` also links observation IDs from the existing local SQLite store and aggregates top-level Claude Code tool calls from session JSONL. It never queues prompts for inference. Re-run to refresh these links and aggregates. Use `profile`, `profile --all`, `skills`, or `skills NAME` to inspect them. Skill declarations and invocations are separate. Session totals cover matched sessions with tools. Review-like shell commands show attempted actions, without exit status or proof of approval.
- `search "question" --memory-project CMEM` combines local SessionSearch results with lexical matches and direct dependency neighbors. Only memory links to the selected checkout can affect ranking. Without the flag the search uses the repository index and lists any linked observation IDs. No automatic remote disclosure is enabled.
- `hook` accepts Claude Code UserPromptSubmit JSON on stdin. It returns up to five local candidates for the request's cwd. Registering this hook would send derived context to the configured agent and potentially its provider. This standalone diagnostic is separate from the bounded DeepWiki hook. Test locally with `echo '{"prompt":"generateServerSessionStartContext"}' | "$RI" hook`.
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
- The private dashboard and runtime are experimental. There is no system login service, general resource quota or release rollout. Measure on larger workspaces before shipping.

Run `.venv/bin/python lab/repo/read_cost.py` to count raw JS, TS and Python source tokens in the pinned release. This is a reading-cost proxy. It does not run learn-codebase.

## GitHub onboarding pilot

The optional connector uses a dedicated GitHub App. CMEM account sign-in, including Google sign-in, is independent. The repository connector does not use personal access tokens, gh credentials or the CMEM cloud login. An optional, separate dashboard command can request pull request metadata through a matching, signed-in GitHub CLI. Use a trusted app registered for device flow with expiring user access tokens, only read access to Contents and the default read access to Metadata. For an existing trusted public registration, run the local CLI with `deepwiki github connect` and enter its owner/slug when prompted. The pilot checks the app owner and read-only permissions. For installer integration, configure its public identifiers in the installer environment. Never supply a private key or client secret.

```sh
export CLAUDE_MEM_REPO_LAB="$PWD/lab/repo/run"
export CMEM_GITHUB_CLIENT_ID='<public client ID>'
export CMEM_GITHUB_APP_SLUG='<app URL slug>'
"$CLAUDE_MEM_REPO_LAB" github connect
```

Run the direct command to test without reinstalling. The branch's built installer also offers this step on an interactive fresh install when the worker is reachable and all three variables are set. Skipping GitHub does not change workspace enrollment. Without an app registration the installer does not offer GitHub. No public registration is bundled.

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

**Limits.** GitHub.com only. The pilot downloads the entire default-branch archive when the SHA changes. It skips unchanged SHAs and retains no remote commit history beyond the current revision and timestamp. Maximum expanded archive size is 512 MiB. Large repositories may need a future file-delta implementation. Local exclusions apply to remote names as owner/repo or basename patterns. Machine-specific absolute path rules do not identify a remote name, so review the repository selection. The GitHub CLI installs no background daemon.

Run `.venv/bin/python -m unittest discover -s lab/repo` for offline tests. Run `.venv/bin/python lab/repo/public_smoke.py` for an optional network test of five known symbols in psf/requests with a temporary, unauthenticated cache. No private GitHub account is required for either check.

For direct CLI connection, you can set CMEM_GITHUB_APP_OWNER and CMEM_GITHUB_APP_SLUG instead of copying a public client ID. With CMEM_GITHUB_CLIENT_ID unset, the CLI verifies the owner, slug and read-only permissions using GitHub's public app metadata before beginning device authorization. This requires the app to be discoverable through GitHub's app endpoint. The installer prompt still expects a configured client ID.

If public lookup returns 404 in an interactive terminal, the connector can instead prompt for a public GitHub App Client ID from the registration's General settings. Confirm the app name and owner in GitHub before approving. The grant's permissions are checked during installation discovery.

To exercise private snapshot ingestion independently of app authorization, run `.venv/bin/python lab/repo/private_smoke.py OWNER/REPO` with the name of a small private test repository. This explicit diagnostic uses the GitHub CLI account and ephemeral indexes. It checks that up to 20 unique indexed symbols resolve to their recorded locations and that a second sync skips the unchanged archive. It does not establish app authentication or estimate real query accuracy.

### Reviewed portfolio experiment

Routine refresh can drop an excluded, renamed, newly local or withdrawn repository while updating the others. A changed name requires review before download. Run `github select` for a manual selection or review and apply the new portfolio plan. If macOS Keychain is temporarily unavailable during disconnect, retry `github disconnect` after it recovers. Local access remains disabled in the meantime.

Connect the read-only app first. From the checkout root run `.venv/bin/python lab/repo/portfolio.py plan OWNER`. Review the local `github/portfolio.json` under the pilot data directory before applying. The plan uses repository metadata and local Git origins. It skips forks, archived repositories and suspected sensitive collections. These heuristics can miss sensitive content. Put any additional repository IDs in `github/portfolio-skip.json` as a JSON array of strings and regenerate the plan. Keep both files private.

Run `.venv/bin/python lab/repo/portfolio.py apply` to select all reviewed remote entries, then `run` to refresh or `retry` for missing snapshots. Only apply expands selection. A newly visible repository requires a new plan and review. Changing the pilot selection does not change GitHub permissions. Use `lab/repo/run github disconnect` to clear the remote cache, inventory and grant. Account-level access can be removed separately on GitHub.

Run `.venv/bin/python lab/repo/portfolio_bench.py` for aggregate coverage, index consistency and a comparison with smart_search. This comparison fetches small, selected private snapshots again at the indexed SHA. It writes supported source files into a private temporary directory for the duration of the comparison and removes them on normal exit. It uses up to three unique top-level function or class names per project, sampled from source with a fixed seed. Output token counts exclude requests and tool overhead. The comparison measures known-name lookup in a specified project. Use the separate historical replay to study prompt-based memory recall.

## Persistent project knowledge

After the installation steps above, choose an explicit workspace. Use a disposable pilot directory to try the CLI in isolation. The live prompt hook reads only the default pilot directory.

```sh
export RI="$PWD/lab/repo/run"
export CMEM_REPO_HOME="$(mktemp -d)"
"$RI" deepwiki enable "$PWD" --learn --recall --no-watch
"$RI" deepwiki status
# After the first scan reports ready
"$RI" deepwiki document
"$RI" deepwiki explore
```

Open the printed HTML path locally. This is a private offline snapshot with searchable paths, direct imports in both directions, package descriptions, possible entry points and literal write destinations. Connections show common import names. Matching names can come from standard libraries or aliases and do not prove the projects depend on one another. The developer profile uses existing local aggregates collected by the separate `install --signals` command. Commit counts cover all contributors. Review activity is a heuristic. No model interprets the source during indexing.

The database updates the architecture document inside the scan transaction when the tree or revision changes. Run `deepwiki explore` again to regenerate the export. The generated file can contain private paths, decisions and activity. Disabling the workspace or forgetting a project does not delete earlier exports. Delete them separately.

### Learning and decisions

- `--learn` enables a compact ranking mode for the current checkout. It returns at most three locations with matching declarations. With `--recall` these can reach your model provider. A small vocabulary hash is guessable, so keep the local database private.
- Add `--memory` to connect recorded prompts with modified files from previous Claude-Mem observations. Add `--citations` separately to scan the selected checkout's top-level Claude Code transcript folder for successful reads cited by path in the same turn. The reader ignores sidechains, private tags, failed reads and uncited suggestions. Nonstandard transcript directory names and non-text prompts can be missed. Associations are refreshed during reconciliation. They store topic hashes, event identifiers, relative paths and content digests. Changes to the file invalidate the previous match.
- To record an architectural decision, run `"$RI" deepwiki decision src/example.ts` inside the selected checkout and enter the rationale on stdin. An explicit note is stored verbatim on this device. It can influence ranking but its prose stays out of prompt context. Use `"$RI" deepwiki why src/example.ts` to inspect the timeline. A later note for that file supersedes the previous one. The status reflects the most recent scan, with changed and removed files flagged. The pilot does not infer intent or trace file renames.
- Use `deepwiki refresh` to reconcile, `deepwiki disable` to stop and `forget` from the checkout to remove its indexed knowledge. The ephemeral CLI setup above never enrolls an installed client.

[100-session benchmark, limitations and reproduction](LONGITUDINAL.md)

## Independent-session experiment

[Study setup, measurement and removal](STUDY.md) covers the separate opt-in 33/33/34 Claude Code trial. This is distinct from the older two-arm `--trial` and from the 100 generated code-navigation sessions.

### Optional portfolio ranking

Use this on a pilot workspace. Enabling a workspace replaces its previous enrollment and options. Include every folder and checkout you intend to keep sharing. Confirm the indexing status before testing recall.

```sh
export RI="$PWD/lab/repo/run"
"$RI" deepwiki enable "$HOME/Projects" --recall --memory --ranking personal \
  --share "$HOME/Projects/app" --share "$HOME/Projects/library"
"$RI" deepwiki status
(cd "$HOME/Projects/app" && "$RI" deepwiki related)
```

* `--ranking static` shows up to three validated local locations and matching declarations in an 800-character budget.
* `--ranking portfolio` reorders up to five local candidates using shared fingerprints and filename words across explicitly shared local checkouts. A matching word is weak evidence. A shared fingerprint can represent upstream or generated code. Neither implies ownership.
* `--ranking personal` also needs `--memory`. It weights previously edited paths three times as strongly as other observed paths. Each path counts once per memory session, using up to the last 100 linked observations per candidate. Ranking saturates at 15 points and preserves literal symbol matches. File activity alone does not establish preferences or successful outcomes.

Automatic ranking emits only current-checkout paths and symbols. Named `@repo:` queries still use the existing explicit sharing policy. Unshared roots get static ranking. GitHub snapshot data is excluded from live prompts. The local `related` command compares shared indexed snapshots, including shared skill folder names and examples of matching files. Check current revisions before porting a fix. Refresh after enrollment changes. Use `deepwiki disable` to stop the pilot.

These ranking modes replace the separate `--learn` and `--follow` policies. Leaving out `--ranking` preserves the previous defaults.

### Matched four-way evaluation

Compare ordinary memory context with the same memory plus each of the three ranking modes. Freeze the memory, activity and candidate data before running. Randomize the run order, use new model sessions and identical read-only working copies for each task, and grade against withheld answers. See [the evaluation protocol](FOUR_WAY.md).

Run `.venv/bin/python lab/repo/four_way.py sessions.csv` on the locally graded session ledger. Required fields are `task,method,session,complete,tools,input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens`. Each task needs one unique session per method (`memory`, `static`, `portfolio`, `personal`). Use 0 or 1 for completion. Token totals include failed tasks and cache reads. The separate count excluding cache reads still includes cache writes. Costs vary by model and cache policy.

### Decisions and implementation outcomes

Choose `--ranking decisions` to add design evidence or `--ranking lessons` to also retrieve successes, failures and graded checks. Both modes preserve local path hints and the 800-character cap. Sharing a pair of checkouts with `--share` also enables portfolio ranking. The historical text is always scoped to the current checkout.

Enabling a workspace replaces its enrollment. Include every folder and option you want to retain. From the pilot checkout, set the absolute path to the runner and enroll a local repository.

```sh
export RI="$PWD/lab/repo/run"
"$RI" deepwiki enable "$HOME/Projects/app" --recall --ranking lessons
"$RI" deepwiki status
```

After the scan, work inside the enrolled checkout. These examples assume a current indexed file called `src/queue.ts`. A lesson has three short fields. Record the approach, why it worked or failed, and the check that supports that conclusion. Each field needs at least eight characters. The combined text including separators must fit 220 characters.

```sh
cd "$HOME/Projects/app"
echo '{"approach":"Persist pending jobs before dispatch","reason":"An interrupted worker must recover the queue","evidence":"Queue recovery design review"}' |
  "$RI" deepwiki lesson src/queue.ts --kind decision --prompt-safe
echo '{"approach":"Retry immediately on a full queue","reason":"Retries blocked all waiting consumers","evidence":"Reproduced in the queue saturation test"}' |
  "$RI" deepwiki lesson src/queue.ts --kind failure --prompt-safe
echo '{"approach":"Bound retries and delay the next dispatch","reason":"Consumers can drain the queue","evidence":"Queue saturation test passed ten times"}' |
  "$RI" deepwiki lesson src/queue.ts --kind success --prompt-safe
"$RI" deepwiki lessons src/queue.ts
```

Omit `--prompt-safe` for local-only notes. Existing `deepwiki decision` text is never automatically shared. Explicit lesson records include the file fingerprint and revision. Replaced decisions and earlier reports about the same approach stay inspectable. Removed or changed file versions are suppressed from automatic recall until a current lesson is recorded or the original content returns. A short note summarizes the evidence supplied by its author. The pilot does not execute the described tests.

A local grader may submit true/false results for one primary file per session. Use opaque IDs and short labels safe to send to a model. Re-submitting the same session replaces its checks. The hook summarizes up to three check labels for retrieved paths, counting each session once and excluding matching `sessionId` and, if supplied, `taskId`. These are historical statistics tied to a path across revisions.

```sh
echo '{"task":"case-12","session":"run-173","checks":{"Queue recovery after restart":true,"No lost jobs under load":false}}' |
  "$RI" deepwiki checks src/queue.ts --prompt-safe
```

Two additional sources require explicit enrollment options. Review the workspace before enabling them. Matching text can reach your model provider. The heuristic filters cannot guarantee redaction.

* `--git-subjects` caches eligible subjects from the most recent 100 first-parent commits touching indexed files. The cache refreshes when the indexed HEAD changes.
* `--memory --lesson-titles` reads titles of observations linked to the retrieved files. Raw prompts and tool output are excluded.

Automatic text matches are labeled as historical claims. A fix subject can describe intent without showing that the fix passed. Prefer verified evidence when recording a lesson. Disable recall or re-enroll without these options to stop sharing. Use `forget` to remove the checkout's lesson records and cached evidence from the pilot database. See [the matched rerun protocol](LESSONS.md).

### Automatic lessons from repeated validation failures

The experimental `automatic` mode adds a short reminder about checks that failed in at least two distinct sessions linked to currently relevant files. The default mode remains unchanged. Enabling a workspace replaces prior enrollment, so include all folders you want to retain.

```sh
export RI="$PWD/lab/repo/run"
"$RI" deepwiki enable "$HOME/Projects/app" --recall --ranking automatic
"$RI" deepwiki status
(cd "$HOME/Projects/app" && "$RI" deepwiki extracted)
```

This mode reads top-level local Claude Code transcripts for enrolled checkouts during refresh, including the periodic maintenance cycle. Add `--codex-checks` to include supported Codex logs for threads started in those checkouts. Run `"$RI" deepwiki refresh` to request an earlier scan. The extractor does not execute commands. It recognizes a limited set of direct test, build, typecheck and lint calls. Compound shell commands, missing completion records, opaque tool wrappers, and unsupported runners can leave gaps.

An attempt is associated with an indexed file named in a check or a confirmed edit in the same turn. A failed command followed by the identical successful command in the same turn counts as a recovery and remains evidence of a prior failure. This is an association. Another edit, environment change or intermittent failure may explain the pass.

Only checkout and file links, hashed session identifiers, fixed check labels and outcome categories are stored in the derived table. Raw conversation text, commands and output are excluded. Refresh rebuilds these records, so deleting a transcript removes its evidence after reconciliation. The existing `deepwiki checks` API also accepts explicit grader labels approved for prompts. Automatic recall combines both sources and returns at most two recurring check names with counts to the model. It excludes a matching session ID and any supplied task ID. An empty match sends no reminder. Disable the pilot to stop recall or forget a checkout to erase its local index.

See [the recurrence evaluation](RECURRENCE.md) for the distinction between graded task failures and tool failures.

### Selective reminders

Choose `--ranking selective` in place of `--ranking automatic` to send at most one check label. This opt-in mode uses the same local session extractor and optional Codex inputs. It leaves automatic mode and default enrollment unchanged. Enabling a workspace replaces the existing enrollment, so include any other folders or options you want to keep.

```sh
"$RI" deepwiki enable "$HOME/Projects/app" --recall --ranking selective
```

The label must overlap a search term in the request. It needs at least ten distinct prior sessions, three failed sessions across at least three task IDs and a failure rate of 15% or higher. A native transcript without a separate task ID uses its hashed session ID as a proxy. The current session and any supplied current task ID are excluded. Duplicate observations within a session contribute one vote. If multiple checks qualify, the most frequent failure by rate wins, then the one with the most failed sessions. Without a qualifying check, no reminder is sent.

These are experimental thresholds. In small projects, selective mode may rarely add context. See [the matched comparison](SELECTIVE.md) for how the experiment separates changed prompts from identical ones.

### Just-in-time reminders for Claude Code

The opt-in `jit` mode starts a turn without adding a check to the prompt. A successful direct read or file-specific search can trigger a reminder. A failed edit, write or recognized validation command can also trigger one when it names an existing indexed file. Directory searches, commands without file arguments, unrelated files and unrecognized commands stay silent.

From the trusted pilot checkout, generate per-launch settings. This example replaces the previous workspace enrollment. Include every folder and option you want to retain.

```sh
export RI="$PWD/lab/repo/run"
JIT_SETTINGS=$("$PWD/.venv/bin/python" -I "$PWD/lab/repo/jit.py" settings)
"$RI" deepwiki enable "$HOME/Projects/app" --recall --ranking jit
"$RI" deepwiki status
(cd "$HOME/Projects/app" && claude --settings "$JIT_SETTINGS")
```

Wait for the scan to finish before expecting a match. Launching without those settings removes the per-launch hooks. Run `"$RI" deepwiki disable` to stop the workspace. The generated commands point to the pilot checkout and virtual environment. Keep them trusted. The pilot does not modify global Claude settings.

The [Claude Code hooks](https://code.claude.com/docs/en/hooks) use `UserPromptSubmit` to arm a turn and `PostToolUse` or `PostToolUseFailure` to deliver context. The same evidence and relevance thresholds as selective mode apply to the file the tool actually touched. Prior graded checks and extracted validation events are eligible. Passing `--codex-checks` also includes supported Codex logs as evidence. Delivery is specific to Claude Code.

At most one reminder is claimed per turn, even when tools finish concurrently. The next prompt replaces the pending turn. The temporary SQLite ledger stores a hashed session ID, a scope hash, salted term hashes, and an expiry. Entries expire after 30 minutes and are cleaned on later prompts. These hashes are not encryption. Private prompts, excluded paths, stale files, disabled recall and subagent tool events are suppressed. The hook does not use command output to choose or compose a reminder. The [evaluation protocol](JIT.md) explains which paths were exercised in the private trial.

## What Claude-Mem Knows About Me

Open **Memory → Profile** on the local worker from this branch, normally at [localhost](http://127.0.0.1:37701/viewer#/profile). The tab sits alongside Timeline and Sessions. In My Work on this computer, **Workspace → This computer → Memory profile** opens the same tab. A released worker from before this change will still show the older tabs. Pick the workspace or a separately approved portfolio when both are available. Use **Refresh** to load the latest completed snapshot. It does not start a scan.

Bookmark [Decisions](http://127.0.0.1:37701/viewer#/profile/decisions) to check past choices or [Resume](http://127.0.0.1:37701/viewer#/profile/resume) to prepare a handoff. If you have both profiles, bookmark [Local workspace → Resume](http://127.0.0.1:37701/viewer#/profile/workspace/resume) or [Repository portfolio → Decisions](http://127.0.0.1:37701/viewer#/profile/portfolio/decisions). Back and Forward move between sections and profiles. A section link leaves out project names, observation IDs, searches and draft text. A link without a profile choice opens the default snapshot. Save any review changes before switching profiles or refreshing. A section with no enabled data opens Overview instead.

During the first scan the tab shows aggregate project and file counts. It loads the first usable snapshot as soon as one is available and leaves any subsequent review in place. A visible tab checks small status counters every five seconds during indexing. With a watched workspace open, it checks about once a minute after that. A newer result shows an update hint. Save any draft, then select **Refresh** to load it. No prompt or draft content goes into those checks. **Automatic updates enabled** describes the workspace setting. Use `deepwiki status` to verify that the watcher is currently running.

The private report works without a GitHub account. After [preparing the pilot](#use), enroll a folder with `lab/repo/run deepwiki setup`. Wait for `lab/repo/run deepwiki status` to show the first completed index. The report can show code evidence before the first coding session.

```sh
lab/repo/run deepwiki dashboard --workspace
lab/repo/run deepwiki dashboard --workspace --include-history --installed
```

The first command respects the enrolled history choice. The second explicitly adds history for those folders and local skill and plugin labels. It reads skill directory names in the standard Claude, Codex and Agents locations and the Claude installed plugin registry. The report does not open skill instructions or assume use from installation. The report path prints after generation. The same view is available in Memory. The printed file is a portable offline copy that can open without a worker or embedding service.

The local viewer reads a data-only snapshot on demand. The worker rejects remote, forwarded and cross-origin profile reads. Changing the local selection, skip list or excluded projects invalidates the snapshot on the next load. GitHub installation permissions are checked during a portfolio refresh. A disconnected computer cannot learn about a remote revocation until it reconnects and refreshes. Close open views and delete any independent downloads when removing access. Use `deepwiki dashboard --workspace --forget` for the local profile or `deepwiki dashboard --forget` for a connected portfolio. The separate source history stays intact.

The navigation and setup guidance follow the viewer language. Profile contents currently use English. No profile is sent to a model by opening the tab. The browser can hold private project notes on this origin. Remove notes in the report or clear that origin's browser storage to erase them.

For the optional GitHub App flow, select repositories first. A GitHub CLI login alone cannot provide this app's grant. The report verifies selection and current access. It never expands the grant or enables automatic context.

```sh
lab/repo/run deepwiki dashboard
lab/repo/run deepwiki dashboard --include-history --all-indexed --installed
```

With GitHub connected the first command uses the existing approved indexes. The second also examines other previously indexed local groups, registered Git worktree locations and unassigned local history. Only use it if that wider scope is intended. Scope checks apply to each source. If GitHub is disconnected, use the workspace view. A report represents its last successful refresh. Review the dates before relying on it.

- **Overview** compares recent focus, source overlap, recurring requests and unresolved evidence. A preference gets at most one vote per session. A negative request takes precedence in a mixed session. Repeated support requires at least five sessions across three days, positive evidence newer than any counterexample within 60 days and fewer than one conflicting session for four supporting sessions. These are qualitative signals. Review every suggestion.
- **Projects** groups checkouts by origin or Git family, using the newest indexed commit as representative. On **Overview**, choose a bar under **Private repositories** to inspect projects with indexed files, file history, requests with a later file record in the same turn, or repeated links across sessions. The **Project evidence** selector counts matches within the current scope and search. The groups overlap. Automated work can appear here. Select a project to inspect its supporting records. Inspect framework imports, topics from documentation, frequent changes, integration points and file-backed decisions. An overlap needs an identical source fingerprint with at least three parsed symbols in two to eight groups. Shared code cannot establish ownership or dependency direction.
- **Workflow** separates presence from use. Tool distributions include automation. A matching command can be quoted or fail. The report cannot determine review quality or task success from command fragments.
- **Evidence** distinguishes direct file references, same-session tool directories, session folders and abstentions. The closest reviewed checkout wins. Paths may be relative to a recorded folder. Conflicting directory evidence stays unresolved. Imported benchmark namespaces are filtered. One observation may link to several projects but counts once in the overall total.

### Correct or clear a profile

**Distinguish a combined request from a long session.** In **Workflow → Which requests appear together?**, compare the number of sessions containing both categories with the number where a single short request matched both. An example with two prompt IDs shows separate requests. Either category may recur during a session. A shared session alone cannot establish an instruction to apply both preferences together.

**See why a preference appeared.** Expand **Evidence and controls → What matched** to see the wording categories behind the suggestion. A session can match several categories. “Only matching category” counts sessions where no other wording for this preference matched. Main-thread matches are separate from sessions supported only by older records with no author marker. The label on a request is a built-in category. A person can approve one step without authorizing future actions.

**Check where a request recurs.** In **Memory → Profile → Overview → Working preferences**, open **Where this came up**. Compare the number of supporting sessions with the subset that had file activity in the same turn. Each group links to its project, latest matching request and file record. Contrary examples appear alongside supporting ones. A session can touch several projects in different turns. Project counts can therefore overlap. A request repeated in one folder may be a local convention. Review each suggestion before applying it across an enrolled workspace.

**Compare requests over time.** Open **History → What changed in your requests**. Each row compares the share of sessions with a supporting request in the earlier and latest 14 days. Expand a row for counts, contrary wording and example records from both periods. The denominator includes sessions with an eligible short request, even when none match the label. A session active in both periods can appear on both sides. A larger count may simply reflect more activity. **Overview** shows one vote per session across all dates, so the period counts need not add up to the overall count.

**Review a portfolio suggestion in your workspace.** When both local profiles are available, choose **Review in local workspace** beside a current suggestion in **Repository portfolio → Overview**. This opens the matching workspace setting. The workspace keeps its own evidence, contradictions and choice. No setting changes until you explicitly confirm, suppress or reset and save there. A preference blocked in the workspace stays blocked. Opening the setting does not change automatic recall.

**Set a preference before you have history.** In an enrolled continuity workspace, open **Overview → Set a working preference**. The seven choices cover local implementation, validation, visual review, autonomy, pull requests, exploratory questions and explanation length. The menu shows choices without supporting requests. Other choices appear alongside observed evidence. Everything starts unset. A direct selection adds no observations. Only saved preferences can affect a preview or automatic recall.

After confirming and saving a choice, select **Try a saved preference**. In **Resume**, choose the preference to fill in an example and click **Preview locally**. Try changing the request to a lookup or adding a conflicting instruction. The example itself is never submitted automatically. If the memory database is unavailable, saved choices wait until the worker can check for contrary requests. A workspace preference applies across its enrolled checkouts. Automatic delivery requires separate permission. Selecting a preference in a portfolio never changes a workspace.

In **Memory → Profile → Overview**, expand a working preference. Choose **Confirm**, **Suppress** or **Reset**, then **Save preferences**. The worker writes only reviewed choices to the selected profile's local SQLite database. It checks the version you saw and refuses to overwrite a newer review or refresh. Read the updated evidence before retrying. You can change your mind and save again. The separate portfolio never grants permission to send suggestions to your provider.

For an offline copy, export the review file and import it locally. The importer accepts the built-in preference choices and the record actions below. Browser notes remain in that browser. A free-form note can enter the manually selected brief when you copy it. It cannot become an automatic instruction.

```sh
lab/repo/run deepwiki preferences import ~/Downloads/cmem-review.json --workspace
lab/repo/run deepwiki preferences list --workspace
lab/repo/run deepwiki preferences suppress 'Visual review' --workspace
lab/repo/run deepwiki preferences reset 'Visual review' --workspace
lab/repo/run deepwiki dashboard --workspace --include-history
```

Omit `--workspace` from preference commands for the separate portfolio review. Rebuild offline exports after changing the scope or review. The SQLite graph stores source references and derived labels. Refresh updates changed evidence, prunes missing sources and retains review choices. A suppressed suggestion remains visible for review and is omitted from the session brief.

`lab/repo/run deepwiki dashboard --workspace --forget` clears that generated report, derived graph and choices. With GitHub connected use `lab/repo/run deepwiki dashboard --forget` for the portfolio. Disconnect removes the managed portfolio report and its reviews. The original local memories and Git checkouts stay intact. Remove any saved copies, browser notes and downloaded reviews separately. A watched profile may be rebuilt while enabled.

Keep files under `$CMEM_REPO_HOME/personal` (default `~/.claude-mem-lab/ri/personal`) private. The HTML includes repository and workspace names, relative paths, record IDs and activity. The graph can still reveal relationships. The report omits raw prompts, command text, source bodies and memory narratives. A copied snapshot cannot be revoked. See the [design review and research](INTELLIGENCE_DESIGN.md) for the rationale and limits.

## Fresh sessions and personal continuity

Start with `deepwiki setup`. Skip the folder to decline. Indexing is local, progressive and independent of a GitHub grant. Start with one folder, then enroll additional folders together. The first successful scan can produce an offline profile while slower repositories are still pending. Use the existing GitHub connection and repository picker for remote snapshots. Keep the optional portfolio report separate from prompt context.

To try a fresh-session prompt privately, decline automatic sharing during setup and agree to local profile history and preview. In a prepared checkout you can also choose the private mode explicitly.

```sh
lab/repo/run deepwiki enable "$HOME/Projects" --profile-history --ranking continuity
lab/repo/run deepwiki status
```

If you usually open a session in a parent folder, answer **yes** to the separate file-history question or add `--parent-history` to the enable command. The default is off. Every referenced file in a record must point to a single permitted checkout. Parent prompts and titles stay out of this view. Selecting this option in local preview keeps automatic recall off. In a workspace that already sends matched paths to a provider, the setup prompt explains that the new file matches can be shared too. This choice never enables requests from a parent folder.

Adding parent history to the same selection preserves existing pins and hidden records. Removing it clears the broader profile and removes parent pins. Hidden record choices and verified pins from sessions directly in the selected checkouts remain. Use `deepwiki dashboard --forget --workspace` to clear the generated profile and its record choices.

Open **Memory → Profile** in the local viewer. The status should read **Local preview only. Automatic recall is off.** In **Resume**, select a project, save a file-linked pin and try **Use “Continue” → Preview locally**. You can also run `claude-mem deepwiki preview` from that checkout and enter “Continue where we left off.” The command reads a prompt on standard input, uses a fresh identity and shows what would qualify at that moment. It leaves the live hook, the duplicate filter and study enrollment untouched. A hidden, missing or changed source can leave the preview empty.

To allow automatic use, repeat setup and explicitly approve matched paths, memory ranking and continuity. For an existing local checkout the equivalent commands are below. Enabling a new scope can clear pins and output derived from the previous scope. Check the latest profile before relying on it.

```sh
lab/repo/run deepwiki enable "$HOME/Projects" --profile --recall --memory --ranking continuity
lab/repo/run deepwiki status
lab/repo/run deepwiki dashboard --workspace
```

- For a private history report without building the preview index, run `lab/repo/run deepwiki enable "$HOME/Projects" --profile-history` for a folder you choose. This flag enables the profile and uses scoped historical records. It does not switch on recall or history-based ranking. Omitting it on re-enrollment with `--profile` alone clears the derived history from the next local report.
- `--profile` alone provides a local viewer tab and an offline copy. No prompt sharing is required. With continuity, this view is maintained automatically. The settings in the last enrollment replace earlier options.
- Automatic delivery with `--ranking continuity` requires explicit `--memory` and `--recall` permission. A scoped prompt can receive up to 800 characters of checked locations, session counts, local observation IDs, dates, reviewed lessons or preferences and sampled Git co-changes. Context can reach your model provider. Titles stay off unless `--lesson-titles` is selected. Titles are historical assertions from the original memory, which may be inaccurate. User-confirmed preferences can be superseded by a later conflicting request.
- `--parent-history` can link records from sessions opened above a checkout. All referenced paths must resolve to one enrolled checkout. Parent headings stay local even with title sharing enabled. The status count of candidate records includes records without a usable file. Look for `with_indexed_files` and the separate project detail in the dashboard.
- `--validation-history` reads top-level Claude logs for enrolled checkouts. Add `--codex-checks` to include local Codex threads started in a selected checkout. The index keeps session hashes, fixed check labels and observed results per file. On relevant prompts it can share counts from two or more other sessions. Count a failure followed by the same successful command separately. A check associated with an edit cannot establish causality or task completion.
- For a reviewed GitHub portfolio use `lab/repo/run deepwiki dashboard --include-history --all-indexed --installed --commit-activity --titles`. The additional options include eligible local projects outside the portfolio, local skill and plugin labels, sampled commit activity and filtered observation headings. Commit sampling reads up to 50 commits per remote head through the authorized app. It keeps counts and time ranges. Local counts use Git author identities without assuming they are yours. Repeated heads use cached counts. No PR or review permission is requested.
- Use `deepwiki preferences import ~/Downloads/cmem-review.json --workspace` to apply choices from a workspace report. Only the closed set of choices passes this boundary. Confirming a portfolio suggestion does not grant prompt access. Leave uncertain suggestions unconfirmed. Use `deepwiki preferences suppress 'Visual review' --workspace` to withdraw one. Browser notes and exported files stay separate.
- The watcher handles changed files and local Git events. About every two minutes it checks for continuity history changes and combines eligible file, commit and history changes into one new workspace profile. A new main-thread request from a checkout or its subdirectories can update a preference even without a file event. An unrelated memory write alone does not rebuild it. The full enrollment is reconciled about every 30 minutes. `deepwiki refresh` requests an immediate pass. Missed events and check history can lag until reconciliation. Automatic refresh requires a running watcher.
- Suspend delivery with **Settings → Privacy → Pause DeepWiki recall**. Use `deepwiki disable` to stop maintenance or `deepwiki disable --forget` to also clear the workspace report, choices, offered-packet hashes, check cache, co-change data and derived episode links. This preserves source memories, the portfolio, file indexes and explicit lessons. Remove exported copies separately.

For a new user with no history, the evidence comes from folders, Git, checked source files, imports and project documentation. Empty memory panels are expected. Repeated requests can qualify for review as evidence accumulates. Repetition alone never authorizes personalized instructions.

### Understand code review practices

The repository App remains read-only with Contents and Metadata. To add review evidence, explicitly run `deepwiki dashboard --github-reviews` alongside any other desired dashboard flags. This is a separate read-only request through an existing GitHub CLI login on GitHub.com. It never runs during setup, credential renewal, background refresh or recall. There is no need to enable PR permissions in the App.

The CLI must match the App account. The command uses only previously selected, currently visible repositories owned by that account. It discards missing, transferred or renamed repository results, checks account identity in every response and ignores token overrides. It sends only approved node IDs and pagination arguments to GitHub. Queries exclude titles, patches, reviewer logins, comments and review text. The local report includes PR numbers, account roles, dates, merge and reviewer categories and project aggregates. Graph records link a hashed PR reference to the project and the account’s observed action. A later export without the flag clears these derived observations.

**Workflow** shows aggregate counts, concentration and monthly rates by PR opening date. Select a project to see its examples. Reviews after merge, pending reviews and self-reviews cannot count toward pre-merge coverage. A GitHub user account can be automated. Absence of a submitted review cannot rule out comments, CI, offline work or a separate process.

The command checks up to 300 repositories in batches of ten. It starts with the 20 most recently updated pull requests per project and up to 20 review records per PR. Up to 30 additional pages of 100 PRs are available, with at most 220 PRs per project. It stops if the reported GraphQL budget drops below 100 points. The report shows sample denominators, incomplete review counts and API usage. Missing permission or an unavailable CLI leaves the optional section empty. The next explicit export rechecks the live state because reviews can change independently of commits.

### See what else could be affected

Run `deepwiki impact src/adapter.py` from an enrolled checkout. The JSON lists resolved imports in each direction. In a continuity workspace it also lists repeated Git changes, with the number of shared commits, how often the focus file changed in the sample and the earliest and latest overlap. This command is local. It requires no model call or additional sharing permission.

For interactive exploration, generate a private report with `deepwiki dashboard --workspace --file-map`. Select **Files** to search relative paths across enrolled projects. Click a path to follow its imports or co-changes and inspect available evidence. For a reviewed GitHub portfolio use `deepwiki dashboard --file-map --commit-activity`. This adds paths for eligible selected repositories, including private ones. Remote snapshots show resolved imports. Local history is available from a continuity index or with the explicit activity option. Only the activity option can make additional GitHub commit requests. The static export retains paths until regenerated or removed.

Extra local projects stay out of the portfolio file map by default. To include their eligible paths just for this export, run `deepwiki dashboard --all-indexed --file-map --include-local-maps`. This uses already indexed local checkouts. It leaves GitHub selection, workspace enrollment, history access and automatic context settings unchanged. Adding `--include-history` to `--all-indexed` also includes eligible **unassigned** history. Use `--workspace` separately for a narrower report.

Open **Files → Scope and limits** to see how many projects have paths. Large projects can show a **Partial map** around matched decisions when you also request `--include-history --titles --decision-notes`. This map includes eligible files and their direct import links. A branch without a first commit is labeled. You can remove additional maps by regenerating without `--include-local-maps`. Previously exported copies are independent.

The dashboard option applies to one export. To keep **Files** available through workspace refreshes, add `--file-map` when enrolling the workspace. For example, `deepwiki setup --file-map` asks you to select a folder and enable Profile. `deepwiki enable "$PWD" --exact --profile --file-map` enrolls just this checkout, with history and model recall off. Enrollment replaces the existing selection and options. Include every intended folder and setting. Re-enroll without the flag to stop maintaining the map and clear the managed export. This option does not add paths to prompts, enroll GitHub projects or retain other one-time export options.

A repeated pair appears in two or more sampled commits, with the last occurrence in the previous year. Git history uses at most 500 non-merge commits, skipping broad changes outside 1–16 eligible files. One burst of changes can produce many pairs. Missing import links can reflect limited parser coverage. These are suggestions to inspect. No change is required solely because two paths appear together.

In **Memory → Profile → Files**, choose a project and filter **Changed together** to explore pairs without a direct import. Open **Trace imports** on a pair to follow the files in import order, even when that chain starts at the other file. For a shared dependency or importer, open the explanation to inspect the common file. Counts refer to pairs in the chosen project. The results list counts distinct matching files. The viewer only follows links inside that project's map and keeps file names out of the URL.

The map skips a checkout on revision mismatch and filters missing or changed files, symlinks, exclusions and sensitive paths. Run `deepwiki refresh` to reconcile edits. For large projects over 25,000 indexed paths or 100,000 import edges use the single-file command. No code, commit subjects or author names are embedded by this option. Local exports require the same care as the source data.

### Check a claim before using it

Select a numbered prompt or observation to see its date, why the match was made, related evidence and a link back to the relevant project. Prompt and observation numbers are separate. The report includes only a bounded sample. Opening a citation requires no server, model or network connection. Raw prompts stay out of the report. The `--titles` option adds filtered observation examples. Keep the generated HTML, browser notes and downloaded reviews private.

For optional session navigation, generate a dashboard with `--viewer-port 37701` using the port of your own local Claude-Mem worker. This adds platform and conversation identifiers to eligible citations. This flag also explicitly enables the portfolio in the local viewer. Selecting a citation can open the session in Memory. An offline copy opens the local worker in a separate tab on `127.0.0.1`. The viewer can show content beyond the sampled evidence. Parent sessions, ambiguous identifiers, unsupported clients and detected mixed or excluded locations have no session link. The option applies only to this export. Automatic refresh omits it.

A newer contrary request pauses a confirmed suggestion, even if later positive matches make it look frequent again. A fresh confirmation after inspection can restore it. The browser binds new exports to this profile and snapshot. Import refuses a stale confirmation after a newer conflicting record has been reconciled. While waiting for refresh, prompt delivery checks up to 32 more recent short requests in the exact starting checkout and abstains on overflow or unavailable data. The broader workspace can lag until the next full reconciliation. Browser-only notes never become prompt instructions.

### Choose only specific repositories

For a fixed selection, pass the exact Git checkout roots. This example runs a single scan, waits for the result and leaves the watcher off. The workspace will be available for recall on the next matching prompt. Standard setup saves the selection in the default local pilot directory. Use an isolated `CMEM_REPO_HOME` for a separate preview that the installed hook cannot see.

```sh
export CMEM_REPO_HOME="$HOME/.claude-mem-lab/preview"
lab/repo/run deepwiki enable "$HOME/work/one" "$HOME/work/two" --exact --no-watch --foreground --recall --memory --ranking continuity --parent-history
lab/repo/run deepwiki status
lab/repo/run deepwiki dashboard --workspace
```

Use `--exact` to skip discovery of nested repositories. Exclusions still apply. Omit `--no-watch --foreground` for background maintenance. Where a local workload coordinator is provided, run large foreground scans through it.

A continuity workspace shows distinct file-linked records and contributing sessions over 180 days. It shows the busiest session's share, references, edits and decisions separately. The optional parent-folder analysis can add records even when no sessions started within a checkout. The general workflow analysis still uses sessions started within the selected checkouts. A record can touch multiple files. Each counts once in the headline total.

### Start from a parent folder

A session can start outside Git, with several checkouts below it. Use the optional `--from-folder` with `--exact` and explicitly mark each allowed destination with `--share`. Re-enabling saves the whole selection and all options. The following commands create a separate local preview.

```sh
export CMEM_REPO_HOME="$HOME/.claude-mem-lab/preview"
lab/repo/run deepwiki enable "$HOME/work/one" "$HOME/work/two" \
  --exact --recall --memory --ranking continuity --no-watch --foreground \
  --from-folder "$HOME/work" --share "$HOME/work/one" --share "$HOME/work/two"
```

In the named parent folder, try `deepwiki preview` and enter `@repo:one Where is the import handler?` on stdin. The folder must itself be outside any Git checkout. Only that exact starting folder qualifies. This does not add its contents to the scan. A unique whole checkout name can also work for distinctive names. A generic “continue” requires an eligible user pin in just one selected child. Multiple matching names, negated references, multiple pinned projects or missing permissions suppress the suggestion. A valid match can report the checkout path relative to that folder and the reason for choosing it. Parent delivery withholds titles, reviewed prose, preferences and check history. It can include matched file paths and local record IDs. The existing `--share` option also enables explicit peer lookup between the shared roots. A named project can still be incidental to a prompt, so enable this only for a folder whose members you are willing to share in context.

`--parent-history` is independent. That option identifies earlier work in a specific checkout from parent-folder observations. It cannot enable parent-folder delivery.

### Read the evidence

**Overview** can suggest a starting project from recent, distinct sessions with a short request followed by a file reference. If this is a parent workspace, compare the nested projects with linked requests in the last 14 days and the final 24 hours of the snapshot. The most recent pair has two receipts. Use **Check workspace → Related checkouts** to see the other matches. The latest request time is separate from the date of the newest standalone file record. Recency grants no automatic cross-project sharing. **History** compares two 14-day windows. Each window shows its own denominator. A change in captured clients, activity or coverage can move the results. The project view links a request to a later file observation only within the same session and turn, before the next prompt and within an hour. It requires a single project among the included file records. The report keeps references and fixed topic labels. It never displays raw prompts.

**Evidence** separates short requests marked as main thread from older records without an agent attribution. Named subagents are excluded. Automated requests may remain. A single prompt can contribute to several categories. The overview shows combinations observed in at least three sessions and counts how often each order occurred. The counts can overlap when the same request recurs. Review the dated source IDs before generalizing.

A priority phrase with a tracked topic links to the source ID for review. It cannot establish an active goal. The separate long-message view checks a single passage near explicit goal wording in eligible records of 601 to 4,000 characters. It only retains labels from a fixed vocabulary. The source may be truncated or quoted. Up to four competing projects can appear as candidates when the same turn has file evidence. An unambiguous match is available to select manually in Resume. Longer messages never establish preferences. Project details distinguish nested folders from reused code. Historical file references use literal POSIX paths. Shell variables, home shorthand, remote URLs, drive letters, parent traversal and globs do not establish a checkout. The scoped report rejects the whole mixed record. Without exclusions a wider portfolio can count a separate literal path from that record. It withholds the title and viewer link.

With the local `--titles` option, a failure report and later fix or check report can appear together when they share a file, session and two terms within two hours. The presentation shows the individual records. Sequence does not prove a fix, its cause or user acceptance. The profile never inserts these candidate pairs into model prompts.

### See which projects appear together

Open **Memory → Profile → History → Which projects appear together?** in a report with request history. Choose a project, an exact combination and, optionally, a session. Select a dated request or its supporting observations to inspect the evidence. You can also start from a project’s details. The panel appears only when the report has multi-project evidence.

Each example has a short request and file references in two to six projects in the same turn. The panel shows the newest 512 examples and reports omitted groups. One long session can supply many requests. The session selector puts the busiest sessions first. A request to compare projects or an automated check may explain the overlap. Claude-Mem keeps these turns separate from single-project requests, personal preferences and dependency claims.

### See which files recur across sessions

In a workspace using continuity history, open **Memory → Profile → History**. The file summary counts an indexed path separately in each checkout and distinguishes references from recorded edits or decisions. One long session counts once. The examples require two different sessions with file records at least 24 hours apart. Open either dated record to inspect or hide it. Counts update on rebuild. A link to **Files** appears only when both records support the same location in the selected map.

The panel shows up to six examples across projects. A project with several copies contributes to totals but cannot supply a named example. Repeated reads may be routine. These examples cannot grant a preference, mark a task complete or trigger automatic context.

### Look up an earlier decision

Choose **Decisions → Evidence → Open in Files** to find decisions with a verified file link. Select a path to see its import relationships and follow the observation number back to the evidence. A file can match local metadata and still be absent from the map, for example if its type is unsupported.

To see work spanning two projects, set **Evidence** to **Session started in another project**. The result links the starting project and the project whose files appeared in the observation. Search either name. A shared workspace or parent directory can explain the link. Inspect the record before assuming the code depends on the other project. **Recording checkout unknown** keeps records without an identifiable starting checkout out of later-activity comparisons.

To investigate past design choices locally, run the following in the development checkout. Omit `--workspace` for the separately reviewed GitHub portfolio. Include `--all-indexed` there only if you want other local groups and unassigned history in scope.

```sh
lab/repo/run deepwiki dashboard --workspace --include-history --titles --decision-notes --file-map
```

In **Decisions**, type a topic or path. Filter by project, possible reason, later activity, a matching path or previous work in another checkout. When the report is built, a path match requires the same indexed checkout and matching file metadata (modification time, size and inode). It cannot establish unchanged content since the original decision. The viewer labels evidence from an alternate worktree. A later mention requires the same checkout and relative path in a different session. A matching name in a sibling checkout is insufficient. Select a result to inspect the observation ID, the referenced files, and the most recent eligible later mention of a shared path in another session. File presence alone cannot establish that the original reasoning still holds. Later activity can include a read. Choose **Start a brief with this decision** to preselect one item in a private draft, then edit the selection in Resume. The browser does not send the draft anywhere.

`--decision-notes` requires `--include-history` and `--titles`. This local export embeds additional filtered titles, paths and at most one bounded subtitle or fact from the **same** decision record. It omits narratives, command text and user messages. Keep it private. Filters reject many sensitive patterns but cannot detect every private detail. The excerpt needs explanatory wording, at least two specific terms in common with the title, and at least two additional terms. A stored explanation can still be wrong. No automatic hook reads this export or sends the excerpts to a provider. The report is limited to the newest 120 eligible decisions per project and 1,200 overall. Earlier versions of the memory schema without subtitles and facts produce no excerpts. Refreshing without this option removes this extension from the resulting dashboard. An exported copy remains independent.

Run `.venv/bin/python -m unittest discover -s lab/repo -p test_decisions.py` for an isolated report, correction, refresh and removal test. To exercise browser interactions at two widths with no downloads, set `CMEM_TEST_PLAYWRIGHT` to an absolute installation of Playwright Core and `CMEM_TEST_CHROME` to your Chromium executable before the test.

When the optional **Files** map is enabled, open a project's **Latest linked request** or a file-linked observation. **In the selected checkout** lists paths that also matched the local map. Choose a path to inspect imports, related changes and other evidence. A matching name in another worktree cannot create a link. The path can still have changed since that session. Rebuild an older report to add the checked links.

### Resume a task and correct the evidence

If both profiles are available, open **Repository portfolio → Projects** and choose a locally indexed project. **Find in local workspace** opens **Resume** when the two snapshots share one working copy and that workspace entry has a single checkout. The two profiles can use different names. If there is no unique match, the viewer lets you choose a project yourself. The link never selects a similarly named checkout, copies a draft, saves a preference or runs a preview. A downloaded repository index without a local checkout has no such link.

Try **Resume → Preview locally** with a project and a request that names a file. An indexed path takes priority over partial matches. The selector checks a relative path in the current folder first and then against the checkout root. Words inside a resolved filename do not count as a request to edit or test it. If sampled history suggests another file, the preview shows both paths, the change count and the most recent shared date. **Inspect this pair in Files** opens the exact evidence when the current export agrees. Rebuild an outdated file map to restore that link. The preview also identifies available reviewed lessons and distinguishes failed checks from checks that later passed.

Open **Memory → Profile → Resume**. Choose **Local workspace** if both profiles are available. Pick a project with file history. Under **“Continue where we left off.”**, select a record to see its file, date, role and source ID. Select **Inspect** for the evidence. Choosing an example leaves the draft and saved choices alone. The file list is a sample from the last scan. Live recall checks the current file and original source again. Separately approved titles or decisions can add context.

**Try a fresh session** in the same tab. On the private runtime installed by setup, select a project with one enrolled checkout. Enter a short first request, or choose **Use “Continue”** to fill in an example. Click **Preview locally**. Opening the tab, typing or choosing the example does not submit the request. A preview shows why each file or memory was selected. Expand **Exact context from this feature** to inspect the text. An empty result means the current settings and evidence added nothing for that request. The live hook can also suppress duplicates and paused context. Other Claude-Mem features and the model's response are outside this preview.

The local worker receives the draft only for this explicit check. The request stays out of the URL, profile, review export, enrollment ledger and prompt history. It does not call a model, save a choice or change automatic recall. **Clear** removes the text and result. Editing removes the previous answer. Changing projects clears both. Use the CLI inside the desired copy when multiple checkouts are grouped together. The portfolio, offline export, source-only installations and older runtimes do not launch previews from the browser.

Choose **Pin for next session** and **Save pin** to keep that record. With local preview only, the pin is available to the preview command and automatic recall stays off. When several pins are valid for a checkout, the most recently saved one takes priority. The portfolio can help you prepare a brief but cannot supply a pin.

Use the topic search to choose evidence for a fresh-session brief. The draft starts empty, accepts up to six items, and stays on the page. It can include private project names, paths, record IDs and filtered assertions. Review it before copying. The separate working-preference brief omits project details unless added to a personal note.

The same controls are in **Projects → Past work linked by file**. **Hide record** withholds that observation from personal recall after you save it. The current snapshot can contain earlier references until the next build. **Overview → Record choices** lists pending and saved actions. Choose **Reset** and save to remove one.

For an offline copy, export the review in **Overview**, import it into the same local profile and refresh. The importer checks the profile identifier, observation time and any newer viewer correction. Browser drafts, downloaded files and original Claude-Mem rows remain separate.

```sh
lab/repo/run deepwiki preferences import ~/Downloads/cmem-review.json --workspace
lab/repo/run deepwiki refresh
lab/repo/run deepwiki evidence list --workspace
```

From within an enrolled checkout, use `claude-mem deepwiki preview` and enter a prompt on standard input. Try “Continue where we left off.” It can reference a pinned record from that checkout, subject to the current file, source fingerprint, scope and 180-day history limit. Without an eligible pin the generic request abstains. If a decision on that same file is still current and was explicitly saved with `--prompt-safe`, the packet can also include its rationale. Pinning never approves new text for sharing. The preview uses a fresh identity and the current continuity policy. It neither registers a trial session nor advances the live duplicate filter. The real hook also respects privacy, timeouts, its current session, visible paths and pause state.

When you rebuild a local profile in continuity mode, the index catches up with authorized history first. If a background scan is still running, you can inspect new records while they wait for the recall index. Pin becomes available after the next successful update and profile rebuild. Automatic recall stays off in preview mode.

Use `deepwiki evidence hide ID --workspace`, `pin ID --workspace` or `reset ID --workspace` to change one choice. Use the numeric observation ID from the workspace report. Only a file-linked workspace record can be pinned. Hiding withholds the episode immediately from this retrieval path. A refresh prunes derived links and rebuilds the display. Resetting a hidden record can require a refresh to reindex its source. Other retrieval mechanisms and source history are unchanged. The portfolio profile has its own hide and reset choices without `--workspace`.

### What wider indexing adds

The coverage panel separates projects with observed work from repositories known through code alone. A shared fingerprint suggests a place to investigate. In **Prior work on matching code**, an earlier record mentioned the matching path in another repository. Neither current fingerprint establishes what the historical bytes were. The original observation stays attributed to the original repository. Cross-project examples belong to the private dashboard. They are excluded from automatic personal prompts.

See the [evaluation protocol and results](INTELLIGENCE_EVALUATION.md) for the controlled study and its limits.

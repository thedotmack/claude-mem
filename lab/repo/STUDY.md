# Independent-session pilot

This opt-in lab compares ordinary Claude-Mem with a current repository map and a map that learns from earlier conversations. It measures one first-prompt intervention per new Claude Code CLI session. It does not run generated tasks, enroll Codex conversations or initiate model calls.

## Check coverage before enrollment

Use the source checkout to see whether recent sessions actually started in the proposed folders.

```sh
.venv/bin/python lab/repo/studyctl.py coverage /absolute/path/to/repo /absolute/path/to/another
# Omit paths to check an already enabled study
.venv/bin/python lab/repo/studyctl.py coverage
```

This read-only check uses the configured local Claude-Mem database. It counts recorded starts and active checkouts by client over the last 14 days. It reads session metadata only, emits no identifiers, and leaves hooks and enrollment unchanged. It skips ambiguous session IDs within the window, known evaluation namespaces, excluded locations and unselected nested checkouts. The check requires permitted roots and respects the recall pause.

The check includes both seconds and milliseconds. Like the viewer, it groups records with a null platform under Claude. Look at the Claude count before choosing a sample size. Codex activity can explain a busy project with zero enrollments. Even a recorded Claude start may be automated, resumed or otherwise ineligible. Missing capture can also produce a zero. These numbers measure potential coverage only. Keep a frozen trial intact when designing a study for a different client or set of folders.

For an enabled trial, `roots` counts checkouts still available and `unavailable_roots` counts missing, redirected or now excluded folders. The command leaves enrollment intact. A former nested checkout's activity cannot be credited to its parent. If every saved checkout is unavailable, the check stops without reporting an empty sample. A proposed list supplied on the command line must contain only valid, permitted folders.

## Enrollment and control

Use a trusted POSIX checkout with the lab dependencies installed in the root .venv, an existing Claude Code setup under ~/.claude, Claude-Mem enabled, and the normal Claude Code transcript location. Use explicit checkout roots. Disable any other automatic DeepWiki context first.

```sh
.venv/bin/python lab/repo/studyctl.py enable /absolute/path/to/repo /absolute/path/to/another
study="$HOME/.claude-mem-lab/study100/study"
"$study" status
# After at least 24 hours, substitute the ticket number shown on enrollment
"$study" review 1 confirmed
"$study" review 2 partial --reopened
# To stop and remove these three hook entries
"$study" disable
```

Enable freezes a private copy of the Python runner and its parser modules and adds SessionStart, UserPromptSubmit and SessionEnd commands to ~/.claude/settings.json. It leaves the existing plugin in place. New CLI launches pick up the hooks. To preserve the experiment, re-enabling the same scope resumes the same runner, plan and ledger. Disable before deleting ~/.claude-mem-lab/study100 to erase local records or start a new study. Disabling mid-session prevents further collection. There is no scheduled background process.

Eligibility requires an interactive CLI startup in an enrolled Git checkout, followed by a first prompt of 12–2,000 characters passing local privacy, topic and English coding-keyword filters. Exclusions, the repository recall pause and another active workspace recall suppress participation. The pilot skips slash commands, headless SDK sessions, tagged private prompts, nested unenrolled checkouts, subagents as independent sessions, resumes and duplicate normalized prompts within a checkout. It relies on the CLI entrypoint environment observed with Claude Code 2.1.353. The filter can miss genuine work and cannot distinguish a paraphrased retry from a new task. A user can work on more than one task in a session. No automated task-equivalence judgment is claimed.

## Allocation and feedback

Record the frozen runner version alongside any reported result. In the revised runner a named main agent can participate. A child agent with its own agent ID cannot enroll independently. A tested edit keeps both the test weight and an edit flag. Only independent confirmation with no reopening can upgrade that edit to the resolved weight. Older two-field records can establish an edit only when the saved weight explicitly says edit. Earlier frozen enrollments retain their original policy. A source update does not rewrite installed hooks, receipts or assignments.

The plan uses 33 independently shuffled blocks containing one session per arm, then one final learning session. The ledger caps assignments at 100 and never replaces failures. All arms retain their normal plugin memory and tools. At the first prompt all arms scan the same checkout and generate local rankings. Control receives no repository hints. Static and learning can receive up to three file locations and declarations within 800 characters. No further study context is sent in that session.

| Arm | Sessions | Added behavior |
| --- | ---: | --- |
| Current | 33 | No pilot hints. Unshown static predictions are measured separately. |
| Static | 33 | Current file, declaration and dependency ranking |
| Learning | 34 | Protect the first two available static choices and allocate at most one slot to prior work |

The index refreshes at the eligible prompt and again when closing a session with observed file activity. Eligible files up to 512 KiB get a content digest even without a language parser. Current imports and declarations are rebuilt on edits where parsing is supported. Historical associations are scoped to the checkout and relative path. A changed digest discounts the association to 35% of its previous strength. Missing paths are skipped. Reused paths can mislead the learner, and renames do not transfer associations. Directory and first-two-directory predictions are scored in shadow mode. These prefixes approximate subsystems.

All arms contribute to a shared pool of earlier closed sessions. Only sessions closed before the new session started are eligible. At least two topics must match. Scores are inversely weighted by age, halving at 14 days, and normalized for file count. The strongest recorded action per file has weight 1 for a successful read, 2 for a read cited by path in the final text, 3 for an edit, 4 for an observed file explicitly named by a recognized passing test command, and 6 for an edit in a confirmed unreopened task. Test detection is heuristic. Broad test runs earn no per-file bonus. The session’s first prompt supplies topics for that session, so multi-task sessions may produce noisy links.

## Review and interpretation

Review tickets by number after 24 hours. Use confirmed only with user acceptance or an independent check of the original requirement. Other outcomes are partial, failed, abandoned or unknown. Mark reopened for rework on the same task within the follow-up period. A green test or session exit alone never counts as completion. Follow-up is manual and final. The primary endpoint is confirmed unreopened tasks divided by all assigned sessions. Inspect unverified counts before comparing arms.

Status reports early and late halves, observed tool calls, available model identifiers, file hits, directory hits, returned hints and transcript receipts. File hits compare predictions against successful direct Read, Edit, MultiEdit or Write calls. Commands reading files through a shell are not labeled. Control recall is an unshown static comparison and does not measure ordinary memory recall. Examine unexpected hints as possible contamination. A returned hint without a receipt does not establish delivery.

Compare learning with static to estimate extra value from earlier sessions. Compare static with current to estimate the value of file hints. Mean token reduction uses measured sessions. Tokens per confirmed task include failed sessions and require complete usage and known outcomes in that arm. Provider-message IDs are deduplicated, including available child logs, and the four categories are input, output, cache creation and cache read. Counts reflect volume, not billed dollars. Missing logs, abrupt exits, delayed child work, changed working directories and hook timeouts can leave incomplete observations. Model and task mix may vary. The study is exploratory and shared history can cause spillover across arms. At roughly 33 sessions per arm, small differences are inconclusive.

The index contains private paths and symbol metadata. The ledger stores pseudonymous session, checkout and path keys, hashed topics, file fingerprints, usage, model names and review metadata. The topic hashes can be guessed. Keep local data private. The pilot reads transcripts locally and does not upload them. Returned relative paths and declaration names can reach the model provider through normal prompt processing.

## Ten-start rehearsal across working folders

A conversation can start in an organizing folder that has no commits. The actual work may happen in another checkout. The optional rehearsal records possible Git revisions before the request, then uses existing file associations during offline review to identify which checkout was involved. Later file evidence is a label for review only. It must never route the assistant in a comparison.

This is a separate local measurement. It changes no prompts, makes no model calls, does not alter the existing study and never counts a startup as a completed task. It supports Claude Code CLI and Codex on a POSIX host with Git and a compatible Python already installed.

### Prepare and inspect

Use a trusted source checkout. Choose one exact opening folder with a Git marker and one to eight permitted work checkouts. The opening folder can be an uncommitted repository. The paths and their filesystem identities belong to this specific selection. The check never discovers additional folders automatically.

```sh
umask 077
.venv/bin/python lab/repo/handoff_starts.py prepare /absolute/start /absolute/project-a /absolute/project-b
runner="$HOME/.claude-mem-lab/handoff-starts/handoff_starts.py"
.venv/bin/python -I -B "$runner" check
.venv/bin/python -I -B "$runner" status
```

Preparation creates a user-private directory, a fixed copy of the runner and scope helper, a private folder list with a random key, and an empty SQLite file. It neither installs a hook nor enables recording. The check reports how many candidate revisions are currently available and how long the Git checks took. It writes no startup record.

### Opt in to the clients you use

Only after reviewing the selection and the fixed local code, add a **SessionStart** command group with matcher `startup` and a two-second timeout in the desired host. Append the group without moving existing hooks. Use stable absolute paths to the Python interpreter and the private runner. Substitute the appropriate final argument for each client.

```sh
/absolute/python3 -I -B /absolute/path/to/handoff_starts.py hook claude
/absolute/python3 -I -B /absolute/path/to/handoff_starts.py hook codex
```

See the [Claude Code hook reference](https://code.claude.com/docs/en/hooks#sessionstart) for user settings and [Codex hook review](https://developers.openai.com/codex/hooks/#review-and-trust-hooks) for the user hooks file and host trust. Review the exact Codex command in `/hooks`. A local enable flag cannot grant host trust. Then enable the reviewed copy and start a fresh session.

```sh
.venv/bin/python -I -B "$runner" enable
.venv/bin/python -I -B "$runner" status
# Run the following from the source checkout for a read-only assessment
.venv/bin/python lab/repo/handoff_review.py
```

Recording stops at ten distinct starts **total** or 14 days after enablement, whichever comes first. The first launch at the exact opening folder can check all selected targets. A launch in an approved target checks that target alone. Other nested repositories, changed folder identities, excluded checkouts, resumes, forks, explicit subagents and a recall pause cannot supply a revision. An unmarked automated launch can still appear. Review identity and independence separately.

The small start record contains a keyed session identifier, the client, folder number, two timestamps and candidate Git revisions or missing values. It contains no prompt, command, file contents, transcript or tool output. The Git time budget is 800 ms across candidates and 220 ms per invocation. A busy machine can miss a start. A nonempty Git status, an unresolved head, a timeout or a changed revision yields no candidate. Even a clean status cannot establish ignored files, dependencies, runtime state or subsequent edits. Verify the environment separately before replay.

### Interpret or stop

Read the two clients separately. The offline check uses existing session IDs, folder and file associations, event timing, prompt numbers and agent markers from the configured local store. It never selects prompt bodies. It requires a matched launch, request number one recorded strictly after the check within a day, no earlier recorded tool action and one eligible destination in the first turn within an hour. It requires the private-turn metadata table. A private opening rules out a match. The next public or private request ends the window for file evidence. A missing receipt, stale assignment, deleted path, different client, unsupported schema or missing observation can prevent a match.

| Count | Required evidence |
| --- | --- |
| `one_target` | Absolute file associations identify a single selected checkout. |
| `with_base` | Its earlier clean revision is still available locally as a commit. |
| `relative_one_target` | A launch in the exact opening folder has only literal relative associations. Every linked observation has supporting tool metadata from the same client, session, project, turn and opening directory. All files exist in one selected checkout. |
| `relative_with_base` | Its earlier clean revision is still available and lists at least one of those exact paths as a regular file. The check reads Git tree metadata only. |

The relative counts are separate diagnostics. The check rejects mixed absolute and relative references, conflicting tool links for relative paths, traversal, unselected folders and ambiguous destinations. Never infer a checkout from a basename. Neither method establishes decision relevance, grading, token savings or success. Freeze the original request, earlier evidence, settings and acceptance rubric separately before an isolated comparison. Never combine these counts with the three-arm trial.

```sh
.venv/bin/python -I -B "$runner" disable
```

Remove only the command groups added for this rehearsal in the respective clients. Disablement and automatic expiry stop recording. They retain the private selection and metadata for review. Remove that dedicated directory separately to forget the rehearsal after removing its hooks. Installed copies remain fixed across source updates. Nothing in this workflow replays observer inputs.

# OpenCode Work-State Recovery

Explicit, operator-initiated recovery for lost direct `work_state_write` calls recorded in an OpenCode host SQLite database.

## Contract Alignment

This workflow implements the recovery boundary defined in [observer-lifecycle.md](./observer-lifecycle.md):

1. **Explicit authorization:** Preview (`dry-run`) is the default. Nothing is written to the local `claude-mem` database unless `--apply` is passed by the operator. There is no startup sweep, no durable queue, no retry store, and no background recovery loop.
2. **Source position and bounded skips:** Every scan reports `scannedParts`, `earliestEpochMs`, `latestEpochMs`, and typed skip reasons (`WORK_STATE_RECOVERY_SKIP_LABELS` in `src/services/recovery/types.ts`). Every part that is not a direct `work_state_write` call (unrelated tools as `non_work_state_tool`, Code Mode `execute` parts as `codemode_execute_unsupported`, and parts with no readable tool object as `empty_input`) and status-filtered parts (`status_filtered`) are counted in `skipsByReason` without emitting a per-part object in `outcomes`, so long, Code Mode and forked sessions keep reports bounded. Only direct `work_state_write` calls produce per-item skips. The text output prints each reason with its label.
3. **Matching reconstruction boundary:**
   - The host OpenCode SQLite database is opened strictly read-only (`readonly: true`).
   - Schema discovery uses `openCodeHistoryLayout` (V1 `message`/`part`, V2 `session_message` + `session_part` split and inline `$.content`).
   - Forked V2 sessions exclude inherited parts (`m.time_created < s.time_created`), recording inherited direct `work_state_write` calls as `fork_inherited` skips (other inherited parts are only counted).
   - Only direct `work_state_write` tool calls are recovered; Code Mode `execute` parts are skipped as `codemode_execute_unsupported`.
   - Default status filter is `error` (configurable via `--status`). Tool errors whose `state.error` (or `state.output`) indicates a worker 4xx client/guard refusal (`HTTP 4xx` or `Not saved:`) are skipped as `refused_at_write`; connection failures and 5xx errors remain recoverable.
   - Sessions with no `directory` and no `--project` override are skipped as `missing_directory` rather than falling back to `process.cwd()`.
4. **Deduplication & causal ordering:**
   - Entries are written with `created_at_epoch` set to the original source tool event timestamp so `foldWorkStateList` preserves causal order and never lets a recovered older event clobber a newer manual update.
   - `work_state_recovery_receipts` is created lazily by `WorkStateRecoveryStore` on first `--apply` (never during normal `SessionStore` initialization) without bumping `schema_versions`. It records `(source_key, payload_digest)` atomically alongside `appendWorkStateEntry`. Re-runs return `already_recovered`; mutated source payloads for an existing `source_key` are rejected as `digest_mismatch`; identical rows already in `work_state_entries` (checked through `store.getWorkStateEntries(checkout.allProjects, list)`) are skipped as `already_present`.
5. **Known spend scope:** `inferenceCalls: 0`, `httpRequests: 0`. No LLM or worker HTTP endpoint is called.

## Local Write-Guard Checks

Recovery applies the local `WorkStateRoutes` write checks:

- `CLAUDE_MEM_EXCLUDED_PROJECTS` (`excluded_project`)
- Reserved list prefixes/names (`__my_work_v*`, `my-rules`, `my-focus`) (`reserved_list`)
- `parseWorkStateWriteArgs` (`work-state-batch.ts`, including `owner-goals` validation) (`invalid_args`)
- `work-state-write-guard.json` via shared `buildWorkStateGuardContext` using `store.getWorkStateEntries(checkout.allProjects, list)` (`write_guard_refused`)

## CLI Usage

```bash
# Preview (dry-run, no writes)
npx claude-mem work-state recover --from opencode --json

# Scoped preview
npx claude-mem work-state recover --from opencode --session <session-id> --since 2026-11-26T00:00:00Z

# Apply locally with proof lines
npx claude-mem work-state recover --from opencode --apply --proof
```

# Tool-Error Qualification Across Native Harnesses

Native harnesses emit rejected tool calls in host-specific formats. `src/integrations/tool-call-issues.ts` provides one pure, zero-I/O qualification module shared by OpenCode, DeepSeek Harness (DSH), and Pi, while `src/shared/capture-tool-names.ts` provides the single canonical tool-name mapping (`read`/`write`/`edit`/`bash` → `Read`/`Write`/`Edit`/`Bash`).

## Shared Parser and Privacy Boundaries

- **Single-format selection:** `parseValidationIssues` scans lines once and commits to at most one host format (`HOST_FORMAT_SPECS`): OpenCode (`Invalid arguments for tool …`), Pi 1.0.4 (`Validation failed for tool "…":`), or DSH 0.2.2 (`invalid arguments: ` anchored strictly to line 0). Even if the selected format yields zero issues, the parser never falls through to another format.
- **Argument-payload stops:** OpenCode parsing stops before `Arguments provided:` and Pi parsing stops before `Received arguments:`.
- **OpenCode parity:** `parseValidationIssues` preserves OpenCode's untruncated messages and count trailer (`{ path: "", message: "...and N more issue(s)" }`).
- **Bounded structured storage:** `boundValidationIssues` drops count trailers (empty `path`), caps entries at `MAX_VALIDATION_ISSUES = 5`, and truncates `path` (`120` chars) and `message` (`200` chars). `buildQualifiedToolError` runs `stripValidationArgumentsBlock` unconditionally on Pi validation headers (including 0-issue `Unknown validation error`), caps stored error text at `MAX_TOOL_ERROR_CHARS = 100_000`, and emits `{ is_error: true, error, validationIssues? }`.
- **Closed hint allowlist:** `classifyValidationIssue` maps host validation messages onto a fixed set of generic phrases (`Missing required key`, `Expected <type>`, `Undeclared key`, `Invalid option`, `Invalid format`, or `invalid value`) so raw host text never enters a system prompt.

## DeepSeek Harness (DSH)

- **Default transcript watcher (`dsh/transcript-schema.json`, `processor.ts`):** Maps `data.message.isError` onto `tool-result.fields.isError`. When `fields.isError === true`, `TranscriptEventProcessor` strips `<private>` tags, qualifies the error through `buildQualifiedToolError`, and canonicalizes DSH built-in tool names (`read`/`write`/`edit`/`bash`) while preserving `nativeToolName`. Failed writes/edits are excluded from `files_modified`/`files_read` in `ResponseProcessor.extractObservationFileEvidence`. Existing user-managed watches are left untouched; reinstalling a `managedBy: "claude-mem"` watch refreshes `config.schemas.dsh` only when no other watch shares that schema.
- **Opt-in plugin ingestion (`src/integrations/dsh-plugin/hooks.ts`):** `ingest` remains `false` by default. When enabled, `tools/post-execute` captures failed results through `worker.save` with `<private>` stripped on both error and success paths, caps error text at `100_000` chars, and records `is_error: true` plus optional bounded `validationIssues` in `metadata`.

## Pi Extension

- **Immediate validation capture (`src/integrations/pi-extension/index.ts`):** Captures `message_end` events where `role === "toolResult"` and `isError === true`, deduplicates bidirectionally against `tool_result` by non-empty `toolCallId` (FIFO cap 200), strips `<private>` and `Received arguments:`, and records qualified `{ is_error: true, error, validationIssues? }` observations.
- **Opt-in one-shot hint (`CLAUDE_MEM_PI_TOOL_HINT_ENABLED`):** Off by default (`'false'`), configured via `settings.json` or environment variable only (not exposed through the local HTTP settings API). When enabled on an anchored, non-excluded turn, injects a single bounded `<claude-mem-tool-hint>` block (≤ 400 chars, newest tool first, allowlisted labels only) into the next `context_with_system` call and clears pending hints on injection, tool success, unrecognized error, or turn reset.

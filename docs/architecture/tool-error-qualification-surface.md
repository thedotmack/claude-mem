# Tool Error Qualification Surface

## Purpose

Observations generated from failed tool calls (or saved with tool-error metadata) can carry `is_error` and `validationIssues` provenance in `observations.metadata`. Exposing a bounded, privacy-safe summary of that provenance lets search and the Memory viewer distinguish failed tool attempts from successful work without scanning free-text narratives or leaking raw tool error messages.

## Contract (`src/shared/tool-error-qualification.ts`)

Every projected observation carries two additive fields:

- `hasToolError: boolean` — `true` when `metadata.is_error === true`, when `metadata.validationIssues` is a non-empty array, or when `metadata.validationIssueCount` is a positive integer.
- `validationIssueCount: number` — non-negative integer count of validation issues (`validationIssues.length` when present as an array, else positive integer `validationIssueCount`, else `0`).

### Privacy Invariant

Raw `validationIssues[].message`, raw `tool_response.error`, and tool argument values are never stored by `withToolErrorQualification` and never returned by `projectToolErrorQualification`, search API endpoints, or viewer feed endpoints.

### Fail-Closed Parsing

`null`, `undefined`, empty strings, malformed JSON, JSON arrays/primitives, and non-boolean values such as `{ "is_error": "true" }` project to `{ hasToolError: false, validationIssueCount: 0 }` and never throw in TypeScript or SQLite.

## Write Path

`ResponseProcessor` summarizes the claimed batch's `tool_response` entries via `summarizeBatchToolErrorQualification` and merges `{ is_error: true, ...(validationIssueCount > 0 ? { validationIssueCount } : {}) }` into each stored observation's `metadata` via `withToolErrorQualification`, preserving existing keys such as line anchors.

The batch qualifies only when every observed tool call in it (every `observation` message) reported an error; a call with no `tool_response` reported none. `validationIssueCount` is then the sum over those calls. One batch yields several observations and nothing ties an observation to the call it came from, so a batch that mixes failed and successful calls stores no `is_error`: marking it would badge the observations of the successful calls too.

## Read & Filter Path

- **SQLite predicate**: `toolErrorMetadataSqlPredicate(alias)` filters `hasToolError: true` using `json_valid`, `json_type`, `json_extract`, and `json_array_length` with zero schema migration and zero backfill.
- **Single projection path**: `SessionSearch`, `SessionStore.getObservationsByIds`, and `PaginationHelper` all project `{ hasToolError, validationIssueCount }` through `projectToolErrorQualification`. Search projections and viewer feeds omit the raw `metadata` column; export callers of `getObservationsByIds` keep it (the projection is additive).
- **HTTP query parameter**: `/api/search` accepts `hasToolError=true` (boolean or `'true'`) to restrict search results to observations with tool-error qualification.

## Viewer Surface

- `RecordRow` renders a compact localized badge driven strictly by `item.hasToolError` and `item.validationIssueCount` (never by text heuristics on `title` or `narrative`).
- `MemorySearchControls` provides a localized `Tool errors` toggle wired through `memorySearchUrl` (`hasToolError=true`).

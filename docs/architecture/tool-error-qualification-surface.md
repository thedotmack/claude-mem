# Tool Error Qualification Surface

## Purpose

Observations generated from failed tool calls (or saved with tool-error metadata) can carry `is_error` and `validationIssues` provenance in `observations.metadata`. Exposing a bounded, privacy-safe summary of that provenance lets search and the Memory viewer distinguish failed tool attempts from successful work without scanning free-text narratives or leaking raw tool error messages.

## Contract (`src/shared/tool-error-qualification.ts`)

Every projected observation carries two additive fields:

- `hasToolError: boolean` — `true` when `metadata.is_error === true`, when `metadata.validationIssues` is a non-empty array, or when `metadata.validationIssueCount` is a positive safe integer.
- `validationIssueCount: number` — non-negative integer count of validation issues (`validationIssues.length` when present and non-empty, else positive safe integer `validationIssueCount`, else `0`).

### Privacy Invariant

Raw `validationIssues[].message`, raw `tool_response.error`, and tool argument values are never stored by `withToolErrorQualification` and never returned by `projectToolErrorQualification`, search API endpoints, or viewer feed endpoints.

### Fail-Closed Parsing

`null`, `undefined`, empty strings, malformed JSON, JSON arrays/primitives, and non-boolean values such as `{ "is_error": "true" }` project to `{ hasToolError: false, validationIssueCount: 0 }` and never throw in TypeScript or SQLite. A positive `validationIssueCount` must be a safe integer; integral JSON real encodings such as `1.0` or `1e2` are accepted, while fractional or unsafe counts are ignored.

## Write Path

`ResponseProcessor` summarizes the claimed batch's `tool_response` entries via `summarizeBatchToolErrorQualification` and merges `{ is_error: true, ...(validationIssueCount > 0 ? { validationIssueCount } : {}) }` into each stored observation's `metadata` via `withToolErrorQualification`, preserving existing keys such as line anchors.

The batch qualifies only when every observed tool call in it (every `observation` message) reported an error; a call with no `tool_response` reported none. `validationIssueCount` is then the sum over those calls. One batch yields several observations and nothing ties an observation to the call it came from, so a batch that mixes failed and successful calls stores no `is_error`: marking it would badge the observations of the successful calls too.

## Read & Filter Path

- **SQLite predicate**: `toolErrorMetadataSqlPredicate(alias)` filters `hasToolError: true` using `json_valid`, `json_type`, `json_extract`, and `json_array_length` with zero schema migration and zero backfill. It accepts the same integral counts as the projector, capped at `Number.MAX_SAFE_INTEGER`.
- **Projection paths**: `SessionSearch` observation searches, `SessionStore.getObservationsByIds` search hydrations, and `PaginationHelper` feed rows all project `{ hasToolError, validationIssueCount }` through `projectToolErrorQualification`. Interactive search (`format=json`) and viewer feeds omit the raw `metadata` column; the explicit `format=export` export rehydrates it with raw tool-error details stripped, so media refs, line anchors, and provenance survive an export/import round-trip without exposing messages. Metadata that cannot be parsed is omitted from the export because it cannot be checked for raw messages. `findByConcept` and `findByType` keep metadata for internal ingest callers, and `getObservationsByIds` keeps it unless `omitMetadata` is set.
- **HTTP query parameter**: `/api/search` accepts `hasToolError=true` (query strings are strings; internal callers may pass a boolean). The filter applies to observation searches, including `/api/search/by-file`; sessions and prompts are not returned when it is set, and the by-file session list is empty. The raw deep-search tier reports `not_applicable` with this filter.

## Viewer Surface

- `RecordRow` renders a compact localized badge driven strictly by `item.hasToolError` and `item.validationIssueCount` (never by text heuristics on `title` or `narrative`).
- `MemorySearchControls` provides a localized `Tool errors` toggle wired through `memorySearchUrl` (`hasToolError=true`).

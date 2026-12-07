// SPDX-License-Identifier: Apache-2.0

/**
 * Privacy-safe tool error qualification for observations.
 *
 * Raw tool error messages, stderr output, and validation issue messages may
 * contain secrets or user arguments and must never be returned by search
 * projections or viewer feeds. This module reduces stored `observations.metadata`
 * and raw `tool_response` payloads to two bounded fields:
 *   - `hasToolError`: boolean
 *   - `validationIssueCount`: non-negative integer
 */

export interface ToolErrorQualification {
  hasToolError: boolean;
  validationIssueCount: number;
}

export interface ToolErrorQualificationInput {
  isError?: boolean;
  validationIssueCount?: number;
}

const NO_TOOL_ERROR: ToolErrorQualification = {
  hasToolError: false,
  validationIssueCount: 0,
};

function parsePlainObject(raw: unknown): Record<string, unknown> | null {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return null;
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readPositiveInteger(value: unknown): number {
  // Safe integers only: the SQLite predicate applies the same ceiling so the
  // filter and the projection accept exactly the same rows.
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * SQLite predicate matching rows whose `metadata` column carries a valid
 * tool-error qualification (`is_error: true`, non-empty `validationIssues`
 * array, or positive integer `validationIssueCount`). Fails closed on NULL,
 * malformed JSON, non-object JSON, or stringified booleans.
 *
 * The guards are nested CASEs, not `AND`: SQLite does not promise to evaluate
 * `AND` operands left to right, and a planner that runs `json_type` before
 * `json_valid` raises "malformed JSON" on a corrupt row (seen with macOS's
 * system SQLite 3.54 on the by-file query). CASE evaluates its branches in
 * order.
 *
 * JSON numbers such as `1.0` or `1e2` are stored as SQLite REAL values but are
 * integral in JavaScript; they count as a positive integer when they compare
 * equal to their integer cast. The `Number.MAX_SAFE_INTEGER` ceiling mirrors
 * `Number.isSafeInteger` in the projector.
 */
export function toolErrorMetadataSqlPredicate(tableAlias: string): string {
  const col = `${tableAlias}.metadata`;
  const count = `json_extract(${col}, '$.validationIssueCount')`;
  return `(CASE WHEN json_valid(${col}) THEN (
    CASE WHEN json_type(${col}) = 'object' THEN (
      (json_type(${col}, '$.is_error') = 'true' AND json_extract(${col}, '$.is_error') = 1)
      OR (json_type(${col}, '$.validationIssues') = 'array' AND json_array_length(${col}, '$.validationIssues') > 0)
      OR (
        json_type(${col}, '$.validationIssueCount') IN ('integer', 'real')
        AND ${count} > 0
        AND ${count} <= ${Number.MAX_SAFE_INTEGER}
        AND CAST(${count} AS INTEGER) = ${count}
      )
    ) ELSE 0 END
  ) ELSE 0 END)`;
}

/**
 * Project stored `observations.metadata` into privacy-safe tool-error fields.
 * Fails closed to `{ hasToolError: false, validationIssueCount: 0 }` on null,
 * malformed JSON, non-object values, or wrong-typed fields.
 */
export function projectToolErrorQualification(metadata: unknown): ToolErrorQualification {
  const record = parsePlainObject(metadata);
  if (!record) return { ...NO_TOOL_ERROR };

  const issuesLength = Array.isArray(record.validationIssues) ? record.validationIssues.length : 0;
  const validationIssueCount = issuesLength > 0 ? issuesLength : readPositiveInteger(record.validationIssueCount);
  const hasToolError = record.is_error === true || validationIssueCount > 0;

  return {
    hasToolError,
    validationIssueCount,
  };
}

/**
 * Extract privacy-safe tool-error qualification from a raw `tool_response`
 * payload (JSON string or object). Accepts both `is_error` and `isError`.
 */
export function extractToolErrorQualificationFromToolResponse(
  toolResponse: unknown,
): ToolErrorQualification {
  const record = parsePlainObject(toolResponse);
  if (!record) return { ...NO_TOOL_ERROR };

  const issuesLength = Array.isArray(record.validationIssues) ? record.validationIssues.length : 0;
  const validationIssueCount = issuesLength > 0 ? issuesLength : readPositiveInteger(record.validationIssueCount);
  const hasToolError = record.is_error === true || record.isError === true || validationIssueCount > 0;

  return {
    hasToolError,
    validationIssueCount,
  };
}

/**
 * Qualify a claimed batch as a tool error only when every observed tool call
 * in it (every `observation` message) reported an error. One batch yields
 * several observations and nothing ties an observation to the call it came
 * from, so a batch that mixes failed and successful calls is not qualified:
 * marking it would badge observations of the successful calls. A call with no
 * `tool_response` reported no error. `validationIssueCount` is the sum over
 * the all-failed batch.
 */
export function summarizeBatchToolErrorQualification(
  messages: ReadonlyArray<{ type?: string; tool_response?: unknown }>,
): ToolErrorQualification {
  let toolCalls = 0;
  let validationIssueCount = 0;

  for (const message of messages) {
    if (message.type !== 'observation') continue;
    toolCalls += 1;
    const entry = extractToolErrorQualificationFromToolResponse(message.tool_response);
    if (!entry.hasToolError) return { ...NO_TOOL_ERROR };
    validationIssueCount += entry.validationIssueCount;
  }

  return toolCalls > 0 ? { hasToolError: true, validationIssueCount } : { ...NO_TOOL_ERROR };
}

/**
 * Merge privacy-safe tool-error qualification into an observation's `metadata`
 * JSON string while preserving existing keys (such as line anchors). Never
 * stores raw error strings or validation issue messages, and never overwrites
 * malformed non-object metadata.
 */
export function withToolErrorQualification(
  metadata: string | null | undefined,
  qualification: ToolErrorQualificationInput,
): string | null {
  const count = readPositiveInteger(qualification.validationIssueCount);
  const hasError = qualification.isError === true || count > 0;
  if (!hasError) return metadata ?? null;

  const existing = metadata ? parsePlainObject(metadata) : {};
  if (!existing) return metadata ?? null;

  return JSON.stringify({
    ...existing,
    is_error: true,
    ...(count > 0 ? { validationIssueCount: count } : {}),
  });
}

/**
 * Remove raw tool-error details from metadata destined for an export archive.
 * Keeps unrelated keys (media refs, line anchors, provenance) and the
 * privacy-safe qualification, but never copies validation issue messages or
 * raw tool responses.
 */
export function sanitizeToolErrorMetadataForExport(metadata: string | null | undefined): string | null {
  if (!metadata) return null;
  const record = parsePlainObject(metadata);
  // An unparseable blob cannot be checked for raw messages, so the export drops
  // it; the row itself keeps the original metadata locally.
  if (!record) return null;
  const hasToolErrorField = 'validationIssues' in record || 'is_error' in record
    || 'validationIssueCount' in record || 'tool_response' in record || 'error' in record;
  if (!hasToolErrorField) return metadata;

  const qualification = projectToolErrorQualification(record);
  const {
    validationIssues: _validationIssues,
    tool_response: _toolResponse,
    error: _error,
    is_error: _isError,
    validationIssueCount: _validationIssueCount,
    ...rest
  } = record;
  return JSON.stringify({
    ...rest,
    ...(qualification.hasToolError ? { is_error: true } : {}),
    ...(qualification.validationIssueCount > 0 ? { validationIssueCount: qualification.validationIssueCount } : {}),
  });
}

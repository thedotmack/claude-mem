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
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * SQLite predicate matching rows whose `metadata` column carries a valid
 * tool-error qualification (`is_error: true`, non-empty `validationIssues`
 * array, or positive integer `validationIssueCount`). Fails closed on NULL,
 * malformed JSON, non-object JSON, or stringified booleans.
 */
export function toolErrorMetadataSqlPredicate(tableAlias: string): string {
  const col = `${tableAlias}.metadata`;
  return `(
    json_valid(${col})
    AND json_type(${col}) = 'object'
    AND (
      (json_type(${col}, '$.is_error') = 'true' AND json_extract(${col}, '$.is_error') = 1)
      OR (json_type(${col}, '$.validationIssues') = 'array' AND json_array_length(${col}, '$.validationIssues') > 0)
      OR (json_type(${col}, '$.validationIssueCount') = 'integer' AND json_extract(${col}, '$.validationIssueCount') > 0)
    )
  )`;
}

/**
 * Project stored `observations.metadata` into privacy-safe tool-error fields.
 * Fails closed to `{ hasToolError: false, validationIssueCount: 0 }` on null,
 * malformed JSON, non-object values, or wrong-typed fields.
 */
export function projectToolErrorQualification(metadata: unknown): ToolErrorQualification {
  const record = parsePlainObject(metadata);
  if (!record) return { ...NO_TOOL_ERROR };

  const validationIssueCount = Array.isArray(record.validationIssues)
    ? record.validationIssues.length
    : readPositiveInteger(record.validationIssueCount);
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

  const validationIssueCount = Array.isArray(record.validationIssues)
    ? record.validationIssues.length
    : readPositiveInteger(record.validationIssueCount);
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

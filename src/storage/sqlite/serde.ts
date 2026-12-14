// SPDX-License-Identifier: Apache-2.0

import { logger } from '../../utils/logger.js';

export function stringifyJson(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    // Only the error's name is logged: JSON.parse messages can quote a token
    // of the input (`Unexpected identifier "..."`), and the column holds
    // captured tool input or memory text.
    logger.warn('DB', 'Failed to parse stored JSON object column; using empty object', {
      length: value.length,
      errorName: err.name,
    });
    return {};
  }
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  // Same contract as the shared timeline parser (#7079/#7080): a list column
  // stored as a plain string (#3423 legacy rows) becomes one entry, both when
  // it parses as a bare JSON string and when it fails to parse at all, so a
  // row reads the same through the server storage API and the timeline. This
  // copy keeps storage-specific logging: only the column length and the error
  // name are logged (#6534), never a fragment of the column value.
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    if (typeof parsed === 'string') {
      return parsed.trim() ? [parsed] : [];
    }
    return [];
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    // Same rule as parseJsonObject: the parse error can quote the input.
    logger.warn('DB', 'Failed to parse stored JSON array column; using plain string fallback', {
      length: value.length,
      errorName: err.name,
    });
    return value.trim() ? [value] : [];
  }
}

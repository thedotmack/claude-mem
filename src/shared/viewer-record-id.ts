// SPDX-License-Identifier: Apache-2.0

export function viewerRecordIdText(query: unknown): string | undefined {
  return typeof query === 'string' ? /^#(\d+)$/u.exec(query.trim())?.[1] : undefined;
}

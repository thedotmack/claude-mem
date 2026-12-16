// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

/** Local correlation only. A fingerprint identifies a source candidate, never permission to send. */
export function expiryFingerprint(sessionDbId: number, toolUseId: string): string {
  return createHash('sha256').update(JSON.stringify([sessionDbId, toolUseId])).digest('hex');
}

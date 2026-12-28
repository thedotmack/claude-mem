import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { TeamBrainConnection } from '../../../../shared/teambrain.js';

/** Optional local account binding, independent of worker auth and hosted permissions.
 * No account ID, stable token fingerprint or local proof leaves the worker.
 * The other end in the native client pins an acknowledgement to each read. */
export const TEAM_VIEWER_HEADER = 'X-CMEM-Team-Viewer';

export function teamViewerProof(connection: TeamBrainConnection, nonce: string, direction: 'req' | 'ack'): string {
  const field = (value: string) => Buffer.byteLength(value, 'utf8') + ':' + value;
  // teamBrainConnection has already normalized the settings.
  const viewer = field(connection.teambrainUrl) + field(connection.syncUserId);
  const key = createHash('sha256').update(connection.syncToken).digest();
  return createHmac('sha256', key).update('cmem-team/v1\n' + direction + '\n' + nonce + '\n' + viewer).digest('hex');
}

export function acknowledgeTeamViewer(value: string, connection: TeamBrainConnection): string | null {
  if (!connection.syncToken || !connection.syncUserId) return null;
  const match = /^v1\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(value);
  if (!match) return null;
  const expected = teamViewerProof(connection, match[1], 'req');
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(match[2], 'hex'))) return null;
  return 'v1.' + teamViewerProof(connection, match[1], 'ack');
}

export function sameTeamViewer(start: TeamBrainConnection, finish: TeamBrainConnection | null): boolean {
  return !!finish && start.teambrainUrl === finish.teambrainUrl &&
    start.syncUserId === finish.syncUserId && start.syncToken === finish.syncToken;
}

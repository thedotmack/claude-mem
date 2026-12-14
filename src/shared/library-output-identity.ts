import { createHash } from 'node:crypto';
import { normalizePlatformSource } from './platform-source.js';
import { workFeedAssetId } from '../services/work-view/shared-records.mjs';
import type { LibraryOutput, LibraryOutputsPayload } from './library-outputs.js';

/** A remote producer's event ID is scoped to its installation and conversation.
 * The portable record belongs to the authenticated writer of its envelope. */
export function libraryOutputIdentity(
  payload: Pick<LibraryOutputsPayload, 'originDeviceId' | 'platformSource' | 'contentSessionId'>,
  file: Pick<LibraryOutput, 'sourceEventId' | 'outputSlot' | 'version'>,
  originDeviceId = payload.originDeviceId,
) {
  const sourceEventId = createHash('sha256').update(JSON.stringify([payload.originDeviceId,
    normalizePlatformSource(payload.platformSource),payload.contentSessionId,file.sourceEventId])).digest('hex');
  const { outputSlot, version } = file;
  return {id: workFeedAssetId(originDeviceId,sourceEventId,outputSlot,version), originDeviceId, sourceEventId, outputSlot, version};
}

/** The HTTP response acknowledges exactly the JSON metadata sent to this project.
 * Both participants hash the wire object before any schema reordering. */
export function serverLibraryReceipt(projectId: string, payload: LibraryOutputsPayload): string {
  return createHash('sha256').update(JSON.stringify([projectId,payload])).digest('hex');
}

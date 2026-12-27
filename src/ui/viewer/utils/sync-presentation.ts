/**
 * Credential-free view of src/shared/viewer-sync-status.ts used by both browser bundles. It imports only
 * that module (which imports nothing). My Work's tests compile it under nodenext resolution, and the
 * viewer under bundler resolution, so the import keeps the `.ts` extension both settings resolve.
 */
import {
  VIEWER_SYNC_MODES, VIEWER_SYNC_SCOPES, VIEWER_SYNC_STATES,
  type ViewerSyncMode, type ViewerSyncScope, type ViewerSyncState,
} from '../../../shared/viewer-sync-status.ts';

export interface SyncStatusForDisplay {
  configured: boolean;
  state: ViewerSyncState;
  mode: ViewerSyncMode;
  checkedAt: number | null;
  observedAt: number;
  message: string;
  download: { lastSuccessAt: number | null } | null;
  /** Records on this device still waiting to upload: the worker's status carries it (src/shared/viewer-sync-status.ts); a status built elsewhere may leave it out. */
  upload?: { pending: number } | null;
  projection: { remaining: string | null; epoch?: string | null; headSeq?: string | null; projectedSeq?: string | null };
  completeness: { pushQuarantine: number; pullQuarantine: number; excludedNative: number | null; scope: ViewerSyncScope };
}

export interface SyncPresentation {
  state: SyncStatusForDisplay['state'];
  label: string;
  detail: string;
  /**
   * The sentences `detail` is made of, so a screen can say each one in the reader's
   * language: the state sentence (the worker's own, or one of SYNC_VIEWER_SENTENCES),
   * the delivery mode, and the changes still to sync. presentSync always sets it;
   * it is optional only for presentations built elsewhere (My Work's tests).
   */
  detailParts?: SyncDetailParts;
  tone: 'neutral' | 'positive' | 'warning';
  isCurrent: boolean;
  /**
   * How many records on this device are waiting to upload, as the worker counted them; null when it did not say (sync
   * off, or an older worker). My Work's Machine and sync shows it.
   */
  pendingUpload?: number | null;
}

export type SyncDeliveryMode = Exclude<SyncStatusForDisplay['mode'], 'disabled'>;
type SyncDetailParts = { sentence: string; mode: SyncDeliveryMode | null; remaining: string | null };

/** The sentence after the state sentence that says how updates arrive. */
export const SYNC_MODE_SENTENCES: Record<SyncDeliveryMode, string> = {
  realtime: 'Mode: realtime with HTTP recovery.',
  polling: 'Mode: HTTP polling.',
};

/** The last sentence while sync catches up: how many changes are still to come ({count} is the worker's decimal string). */
export const SYNC_REMAINING_SENTENCE = 'Changes remaining: {count}.';

/** The state sentences this file writes itself (the worker writes the others, src/shared/viewer-sync-status.ts). */
export const SYNC_VIEWER_SENTENCES = {
  notReported: 'This worker has not reported synchronization freshness.',
  stale: 'The last confirmed cloud check is old; the live connection does not prove the replica is current.',
  unconfirmed: 'Cloud freshness has not been confirmed.',
} as const;

/** The short label for each sync state (My Work's Machine and sync page words it by t(); Memory's bar shows no sync state). */
export const SYNC_STATE_LABELS: Record<SyncStatusForDisplay['state'], string> = {
  unconfigured: 'Cloud sync off', unknown: 'Cloud freshness unknown', current: 'Cloud data current',
  'catching-up': 'Cloud catching up', paused: 'Cloud sync paused', offline: 'Cloud sync unavailable',
  partial: 'Cloud sync incomplete', stale: 'Cloud freshness stale',
};
/** The label for a partial sync whose only gap is local history left out of the chosen scope. */
export const SYNC_LIMITED_SCOPE_LABEL = 'Limited sync scope';

/** The detail's sentences joined, each said by `t`: the state sentence, the delivery mode, the changes still to sync. */
function joinSyncDetail(parts: SyncDetailParts, t: (english: string) => string): string {
  const remaining = parts.remaining;
  return [
    t(parts.sentence),
    parts.mode ? t(SYNC_MODE_SENTENCES[parts.mode]) : '',
    remaining !== null ? t(SYNC_REMAINING_SENTENCE).replace(/\{count\}/g, () => remaining) : '',
  ].filter(Boolean).join(' ');
}

/**
 * The sync state's full words in the reader's language (`t`): the one rule for them, which My Work's Machine and sync
 * page takes, as presentSync takes it for the English `detail`. A presentation
 * built without its parts (detailParts) keeps its English detail as it is.
 */
export function syncDetailWords(sync: Pick<SyncPresentation, 'detail' | 'detailParts'>, t: (english: string) => string): string {
  return sync.detailParts ? joinSyncDetail(sync.detailParts, t) : sync.detail;
}

export const SYNC_EVIDENCE_STALE_MS = 60_000;

export function isSyncStatus(value: unknown): value is SyncStatusForDisplay {
  const status = value as SyncStatusForDisplay | null;
  return !!status && typeof status.configured === 'boolean'
    && VIEWER_SYNC_STATES.includes(status.state)
    && VIEWER_SYNC_MODES.includes(status.mode)
    && Number.isFinite(status.observedAt) && typeof status.message === 'string'
    && (status.checkedAt === null || Number.isFinite(status.checkedAt))
    && !!status.projection && (status.projection.remaining === null || /^(0|[1-9]\d*)$/.test(status.projection.remaining))
    && !!status.completeness && Number.isSafeInteger(status.completeness.pushQuarantine) && status.completeness.pushQuarantine >= 0
    && Number.isSafeInteger(status.completeness.pullQuarantine) && status.completeness.pullQuarantine >= 0
    && VIEWER_SYNC_SCOPES.includes(status.completeness.scope)
    && (status.download === null || (typeof status.download === 'object'
      && (status.download.lastSuccessAt === null || Number.isFinite(status.download.lastSuccessAt))));
}

/** The hosted reader checks publication against the shared head; it has no device download lane.
 * Require coherent cursor evidence rather than treating a connected feed or a missing download as proof.
 */
function hostedPublicationConfirmed(status: SyncStatusForDisplay): boolean {
  const { epoch, headSeq, projectedSeq, remaining } = status.projection;
  const decimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value);
  if (typeof epoch !== 'string' || !epoch || !decimal(headSeq) || !decimal(remaining)
    || (projectedSeq !== null && !decimal(projectedSeq))) return false;
  const head = BigInt(headSeq);
  const applied = projectedSeq === null ? 0n : BigInt(projectedSeq);
  if (applied > head || head - applied !== BigInt(remaining)) return false;
  // The source cursor can be at head while the hosted board is still being rebuilt.
  if (status.state === 'catching-up' && applied < head) return true;
  return projectedSeq !== null && head > 0n && applied === head;
}

/** Age uses server-relative evidence at receipt plus a browser monotonic clock, never browser wall time. */
export function presentSync(status: SyncStatusForDisplay | null, receivedAt: number | null, now: number, where: 'local' | 'cloud' = 'local'): SyncPresentation {
  if (!status) {
    const sentence = SYNC_VIEWER_SENTENCES.notReported;
    return { state: 'unknown', label: SYNC_STATE_LABELS.unknown, detail: sentence, detailParts: { sentence, mode: null, remaining: null }, tone: 'neutral', isCurrent: false };
  }
  if (!status.configured) {
    return { state: 'unconfigured', label: SYNC_STATE_LABELS.unconfigured, detail: status.message,
      detailParts: { sentence: status.message, mode: null, remaining: null }, tone: 'neutral', isCurrent: false, pendingUpload: null };
  }
  const pending = status.upload?.pending;
  const pendingUpload = !(where === 'cloud' && status.download === null) && typeof pending === 'number' && Number.isSafeInteger(pending) && pending >= 0 ? pending : null;
  const checked = status.checkedAt;
  const pulled = status.download?.lastSuccessAt ?? null;
  // A fresh authoritative head equal to the applied cursor proves quiet data is current;
  // the previous HTTP pull may be old when realtime is connected and no writes arrived.
  const confirmed = where === 'cloud' && status.download === null
    ? hostedPublicationConfirmed(status)
    : pulled !== null && pulled <= status.observedAt;
  const at = checked === null || !confirmed ? null : checked;
  const ageAtReceipt = at === null ? null : status.observedAt - at;
  const elapsed = receivedAt === null ? null : now - receivedAt;
  let state = status.state;
  if (['current', 'partial', 'catching-up'].includes(state)) {
    if (ageAtReceipt === null || elapsed === null || ageAtReceipt < 0 || elapsed < 0 || !Number.isFinite(ageAtReceipt + elapsed)) state = 'unknown';
    else if (ageAtReceipt + elapsed > SYNC_EVIDENCE_STALE_MS) state = 'stale';
  }
  const limitedHistory = state === 'partial' && status.completeness.scope === 'local-history-excluded'
    && status.completeness.pushQuarantine === 0 && status.completeness.pullQuarantine === 0;
  const sentence = state !== status.state
    ? state === 'stale' ? SYNC_VIEWER_SENTENCES.stale : SYNC_VIEWER_SENTENCES.unconfirmed
    : status.message;
  const mode = status.mode === 'disabled' ? null : status.mode;
  // Zero source changes does not describe unfinished hosted publication work.
  const hostedSameHead = where === 'cloud' && status.download === null && status.projection.remaining === '0';
  const remaining = state === 'catching-up' && !hostedSameHead ? status.projection.remaining : null;
  const detailParts = { sentence, mode, remaining };
  const detail = joinSyncDetail(detailParts, (english) => english);
  return { state, label: limitedHistory ? SYNC_LIMITED_SCOPE_LABEL : SYNC_STATE_LABELS[state], detail, detailParts,
    tone: state === 'current' ? 'positive' : limitedHistory || state === 'unknown' ? 'neutral' : 'warning', isCurrent: state === 'current', pendingUpload };
}

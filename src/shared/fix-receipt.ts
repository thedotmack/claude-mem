import { z } from 'zod';

export interface FixReceipt {
  id?: string;
  project?: string;
  scenarioId?: string;
  beforeStatus: string;
  afterStatus: string;
  callPath: string[];
  diffSummary: string;
  filesChanged: string[];
  redactedCount: number;
  createdAtEpoch?: number;
}

export const fixReceiptSchema = z.object({
  id: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  scenarioId: z.string().min(1).optional(),
  beforeStatus: z.string().trim().min(1),
  afterStatus: z.string().trim().min(1),
  callPath: z.array(z.string()),
  diffSummary: z.string(),
  filesChanged: z.array(z.string()),
  redactedCount: z.number().int().nonnegative(),
  createdAtEpoch: z.number().int().nonnegative().optional(),
});

export interface BuildFixReceiptInput {
  beforeStatus: string;
  afterStatus: string;
  callPath: readonly string[];
  diffSummary: string;
  filesChanged: readonly string[];
  redactedCount: number;
  id?: string;
  project?: string;
  scenarioId?: string;
  createdAtEpoch?: number;
}

export interface BuildFixReceiptMeta {
  id?: string;
  project?: string;
  scenarioId?: string;
  createdAtEpoch?: number;
}

function trimNonEmpty(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

function dedupeTrimmed(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function isFixReceiptPassStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === 'pass' || normalized === 'ok' || /^2\d\d$/.test(normalized);
}

export function buildFixReceiptFromBridge(
  source: BuildFixReceiptInput,
  meta: BuildFixReceiptMeta = {},
): FixReceipt {
  const id = meta.id ?? source.id;
  const project = meta.project ?? source.project;
  const scenarioId = meta.scenarioId ?? source.scenarioId;
  const createdAtEpoch = meta.createdAtEpoch ?? source.createdAtEpoch;

  const candidate: FixReceipt = {
    ...(id ? { id } : {}),
    ...(project ? { project } : {}),
    ...(scenarioId ? { scenarioId } : {}),
    beforeStatus: source.beforeStatus.trim() || 'unknown',
    afterStatus: source.afterStatus.trim() || 'unknown',
    // Preserve repeated hops (e.g. attempt -> refreshToken -> attempt -> dispatch).
    callPath: trimNonEmpty(source.callPath),
    diffSummary: source.diffSummary.trim(),
    filesChanged: dedupeTrimmed(source.filesChanged),
    redactedCount: Math.max(0, Math.trunc(source.redactedCount)),
    ...(createdAtEpoch !== undefined ? { createdAtEpoch: Math.trunc(createdAtEpoch) } : {}),
  };

  return fixReceiptSchema.parse(candidate);
}

export interface ObservationReceiptRow {
  id: number;
  project?: string | null;
  title?: string | null;
  narrative?: string | null;
  metadata?: string | null;
  created_at_epoch?: number | null;
}

/**
 * Extracts a validated `FixReceipt` from a stored `observations` row written by
 * the Pinpoint bridge. Returns `null` unless `metadata.source === 'pinpoint-bridge'`
 * and `verified === true`.
 */
export function parseFixReceiptFromObservationRow(row: ObservationReceiptRow): FixReceipt | null {
  if (!row.metadata) return null;
  let metadata: Record<string, unknown>;
  try {
    const parsed = JSON.parse(row.metadata) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    metadata = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (metadata.source !== 'pinpoint-bridge') return null;

  const bridgePayload = (
    metadata.pinpointBridge &&
    typeof metadata.pinpointBridge === 'object' &&
    !Array.isArray(metadata.pinpointBridge)
  )
    ? metadata.pinpointBridge as Record<string, unknown>
    : metadata;

  const verifiedFlag = bridgePayload.verified !== undefined ? bridgePayload.verified : metadata.verified;
  if (verifiedFlag !== true) return null;

  const strArray = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

  const beforeStatus = typeof bridgePayload.beforeStatus === 'string' && bridgePayload.beforeStatus.trim()
    ? bridgePayload.beforeStatus.trim()
    : 'fail';
  const afterStatus = typeof bridgePayload.afterStatus === 'string' && bridgePayload.afterStatus.trim()
    ? bridgePayload.afterStatus.trim()
    : 'pass';
  const callPath = strArray(bridgePayload.callPath ?? bridgePayload.hops);
  const filesChanged = strArray(bridgePayload.filesChanged ?? bridgePayload.files);
  const diffSummary = typeof bridgePayload.diffSummary === 'string' && bridgePayload.diffSummary.trim()
    ? bridgePayload.diffSummary.trim()
    : (row.narrative?.trim() || row.title?.trim() || '');
  const redactedCount = typeof bridgePayload.redactedCount === 'number' && Number.isFinite(bridgePayload.redactedCount)
    ? bridgePayload.redactedCount
    : 0;
  const scenarioId = typeof bridgePayload.scenarioId === 'string' && bridgePayload.scenarioId.trim()
    ? bridgePayload.scenarioId.trim()
    : undefined;
  const project = typeof row.project === 'string' && row.project.trim()
    ? row.project.trim()
    : undefined;
  const createdAtEpoch = typeof row.created_at_epoch === 'number' && Number.isFinite(row.created_at_epoch) && row.created_at_epoch >= 0
    ? row.created_at_epoch
    : undefined;

  try {
    return buildFixReceiptFromBridge(
      {
        beforeStatus,
        afterStatus,
        callPath,
        diffSummary,
        filesChanged,
        redactedCount,
      },
      {
        id: `obs-${row.id}`,
        ...(project ? { project } : {}),
        ...(scenarioId ? { scenarioId } : {}),
        ...(createdAtEpoch !== undefined ? { createdAtEpoch } : {}),
      },
    );
  } catch {
    return null;
  }
}

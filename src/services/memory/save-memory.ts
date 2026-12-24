import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { notifyGrokBotIndex } from '../integrations/GrokBotIndexWriter.js';
import { notifyNotion } from '../integrations/NotionExporter.js';
import { notifyHindsight } from '../integrations/HindsightExporter.js';
import { notifyGbrain } from '../integrations/GbrainExporter.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { manualMemoryTitle } from '../../shared/text-truncation.js';
import { LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY } from '../../shared/memory-save-replay.js';
import { getRedactionConfig, redactJsonStrings, redactSensitive } from '../../utils/redaction.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { isPinpointBridgeEnabled, redactSensitiveContent } from '../integrations/pinpoint-bridge.js';
import { readGitHead } from '../../utils/git-head.js';
import {
  collectSourceHashes,
  readGitHeadSha,
  type RuntimeCallEdge,
  type RuntimeCallPathInput,
} from '../architecture/living-architecture-map.js';

export interface SaveMemoryInput {
  text: string;
  title?: string;
  project?: string;
  metadata?: Record<string, unknown>;
  /** Optional active session to attach this observation to instead of the synthetic manual session. */
  memorySessionId?: string;
  /** Optional prompt number within `memorySessionId`. */
  promptNumber?: number;
  /** Optional checkout branch at capture (null when detached). */
  branch?: string | null;
  /** Optional checkout HEAD commit SHA at capture (for branch-scoped memory). */
  commitSha?: string | null;
  cwd?: string;
}

// Metadata keys that carry replay identity or routing, not content: their
// string values must survive redaction untouched or a replayed save stops
// deduplicating (and `project`, read back as the routing key, would reroute
// the note to a marker-named project) — the same assumed limitation as the
// caller-chosen `input.project`. Only string scalars are identity; a
// non-scalar value under one of these keys is content and is redacted.
const REDACTION_IDENTITY_METADATA_KEYS = new Set(['sourceFingerprint', 'platformSource', 'project', LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY]);

/** Shared by explicit MCP notes and the opt-in file bridge; no LLM call. */
export function saveMemory(dbManager: DatabaseManager, defaultProject: string, input: SaveMemoryInput) {
  // Redaction runs here, before the transaction and before storage, so every
  // channel that consumes the stored row or the in-memory observation (cloud
  // sync, GrokBot index, search index, Notion, gbrain) only ever sees the cleaned copy.
  // While redaction is off, redactSensitive/redactJsonStrings return their
  // input untouched.
  const config = getRedactionConfig();
  const text = redactSensitive(input.text, config);
  // An oversize note is refused below, after the replay lookup: a note that
  // was already saved while redaction was off must stay replayable (returning
  // its id stores nothing new), while a new oversize note is refused before
  // storage.
  const refuseOversize = text.oversize;
  const cleanTitle = input.title === undefined ? undefined : redactSensitive(input.title, config).redacted;
  const cleanMetadata = (() => {
    if (!config.enabled || !input.metadata) return input.metadata;
    const isKeptIdentity = ([k, v]: [string, unknown]) => REDACTION_IDENTITY_METADATA_KEYS.has(k) && typeof v === 'string';
    const kept = Object.fromEntries(Object.entries(input.metadata).filter(isKeptIdentity));
    const rest = Object.fromEntries(Object.entries(input.metadata).filter(entry => !isKeptIdentity(entry)));
    // Metadata keys are stored and synced along with their values, so a
    // secret used as a key must not bypass redaction either. Two keys
    // redacting to the same marker collapse to the last value.
    const walkKeys = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(walkKeys);
      if (node !== null && typeof node === 'object') {
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [redactSensitive(k, config).redacted, walkKeys(v)]));
      }
      return node;
    };
    return { ...(walkKeys(redactJsonStrings(rest, config)) as Record<string, unknown>), ...kept };
  })();
  const cleaned: SaveMemoryInput = { ...input, text: text.redacted, title: cleanTitle, metadata: cleanMetadata };
  const persist = () => persistMemory(dbManager, defaultProject, cleaned, refuseOversize);
  // Take the write lock BEFORE the replay lookup, including across processes.
  const hasSourceFingerprint = typeof cleaned.metadata?.sourceFingerprint === 'string';
  const result = hasSourceFingerprint
    ? dbManager.getConnection().transaction(persist).immediate()
    : persist();
  if (!result.duplicate) {
    if (hasSourceFingerprint) dbManager.getSessionStore().notifySearchDocumentsSaved([result.id]);
    // The next session must see an explicit save, so drop the cached block now
    // instead of serving it until the debounced re-render. The hook takes the
    // live path until then; the save does not wait for any render.
    emitContextInvalidation({ projects: [result.project] }, 'saveMemory', 'removal', { kinds: ['observation'] });
  }
  return result;
}

function persistMemory(dbManager: DatabaseManager, defaultProject: string, input: SaveMemoryInput, refuseOversize = false) {
  const text = input.text.trim();
  if (!text) throw new Error('Memory text must not be empty');
  const { title, metadata } = input;
  const metadataProject = typeof metadata?.project === 'string' && metadata.project.trim() ? metadata.project : '';
  const project = (input.project?.trim() ? input.project : '') || metadataProject || defaultProject;
  const platformSource = typeof metadata?.platformSource === 'string' ? metadata.platformSource : undefined;
  const sourceFingerprint = typeof metadata?.sourceFingerprint === 'string' ? metadata.sourceFingerprint : undefined;
  if (sourceFingerprint) {
    // Exact replay dedupe includes the project and source. It survives process crashes
    // between committing a note and saving the watcher's local checkpoint.
    const replayLookup = dbManager.getConnection().query(`SELECT o.id, o.title FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.project = ? AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?
        AND CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = ?
      ORDER BY o.id DESC LIMIT 1`);
    const platform = normalizePlatformSource(platformSource);
    // A client whose fingerprint for a source record changed between versions also names
    // the one an earlier version saved (src/shared/memory-save-replay.ts), so a record that
    // version saved is not saved again. Same query, so the same project and platform scoping.
    const alternativeValue = metadata?.[LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY];
    const alternative = typeof alternativeValue === 'string' ? alternativeValue : undefined;
    const existing = (replayLookup.get(project, platform, sourceFingerprint)
      ?? (alternative ? replayLookup.get(project, platform, alternative) : null)) as { id: number; title: string } | null;
    if (existing) return { success: true, id: existing.id, title: existing.title, project, duplicate: true, message: `Memory already saved as observation #${existing.id}` };
  }
  if (refuseOversize) {
    throw new Error('Memory text exceeds the 1M-character redaction limit; shorten the text or disable redaction');
  }
  // The alternative fingerprint is for the lookup above only; it is not saved with the note.
  const storedMetadata = metadata && Object.hasOwn(metadata, LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY)
    ? Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY))
    : metadata;
  const store = dbManager.getSessionStore();
  const explicitSessionId = input.memorySessionId?.trim();
  const sessionId = explicitSessionId || store.getOrCreateManualSession(project, platformSource);
  const observation = {
    type: 'discovery', title: title?.trim() || manualMemoryTitle(text),
    subtitle: explicitSessionId ? 'Runtime trace memory' : 'Manual memory',
    facts: [] as string[], narrative: text, concepts: [] as string[],
    files_read: [] as string[], files_modified: [] as string[], metadata: storedMetadata ? JSON.stringify(storedMetadata) : null,
    ...(input.branch !== undefined ? { branch: input.branch } : {}),
    ...(input.commitSha !== undefined ? { commit_sha: input.commitSha } : {}),
  };
  // A person can reuse a note title while changing its facts. Keep exact
  // content replay detection, but never discard an explicit save by title.
  const promptNum = typeof input.promptNumber === 'number' && Number.isFinite(input.promptNumber)
    ? Math.trunc(input.promptNumber)
    : 0;
  const result = store.storeObservation(sessionId, project, observation, promptNum, 0, undefined, undefined, { skipTitleDedup: true });
  logger.info('HTTP', 'Manual observation saved', { id: result.id, project, title: observation.title });
  dbManager.getCloudSync()?.notify();
  notifyGrokBotIndex();
  if (!result.mergedIntoExisting) notifyNotion({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  if (!result.mergedIntoExisting) notifyHindsight({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  if (result.inserted) notifyGbrain({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  try {
    maybeUpdateLivingArchitectureMap(store, result.id, project, input);
  } catch (error) {
    logger.warn(
      'HTTP',
      'Living Architecture Map update failed; saved observation kept',
      { id: result.id, project },
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  return { success: true, id: result.id, title: observation.title, project,
    message: result.mergedIntoExisting ? `Memory matches existing observation #${result.id} (counted as a repeat)` : `Memory saved as observation #${result.id}` };
}

function scrubString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return redactSensitiveContent(value).redacted.trim();
}

function scrubStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => redactSensitiveContent(item).redacted.trim())
    .filter(Boolean);
}

function maybeUpdateLivingArchitectureMap(
  store: ReturnType<DatabaseManager['getSessionStore']>,
  observationId: number,
  project: string,
  input: SaveMemoryInput,
): void {
  let settings: Partial<Record<string, string>> | undefined;
  try {
    settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH) as unknown as Partial<Record<string, string>>;
  } catch {
    settings = undefined;
  }
  // Off means off: do not record living map contributions when Pinpoint bridge is disabled.
  if (!isPinpointBridgeEnabled(process.env, settings)) return;

  const metadata = input.metadata;
  if (!metadata || metadata.source !== 'pinpoint-bridge') return;

  const bridgePayload = (
    metadata.pinpointBridge &&
    typeof metadata.pinpointBridge === 'object' &&
    !Array.isArray(metadata.pinpointBridge)
  )
    ? metadata.pinpointBridge as Record<string, unknown>
    : metadata;

  // Require explicit verified === true; omitted/undefined/non-boolean values are rejected.
  const verifiedFlag = bridgePayload.verified !== undefined ? bridgePayload.verified : metadata.verified;
  if (verifiedFlag !== true) return;

  if (typeof store.recordLivingArchitectureMapObservation !== 'function') {
    return;
  }

  const hops = scrubStringArray(bridgePayload.callPath ?? bridgePayload.hops);
  const files = scrubStringArray(bridgePayload.filesChanged ?? bridgePayload.files);
  const endpoint = scrubString(bridgePayload.endpoint) || undefined;
  const entryPoint =
    scrubString(bridgePayload.entryPoint) ||
    hops[0] ||
    endpoint ||
    scrubString(bridgePayload.scenarioId) ||
    scrubString(input.title);
  if (!entryPoint && !endpoint) return;

  const rawEdges = Array.isArray(bridgePayload.edges) ? bridgePayload.edges : [];
  const edges: RuntimeCallEdge[] = [];
  for (const rawEdge of rawEdges) {
    if (!rawEdge || typeof rawEdge !== 'object' || Array.isArray(rawEdge)) continue;
    const edgeObj = rawEdge as Record<string, unknown>;
    const from = scrubString(edgeObj.from);
    const to = scrubString(edgeObj.to);
    if (!from || !to) continue;
    const file = scrubString(edgeObj.file) || undefined;
    const line = typeof edgeObj.line === 'number' && Number.isFinite(edgeObj.line)
      ? Math.trunc(edgeObj.line)
      : undefined;
    const count = typeof edgeObj.count === 'number' && edgeObj.count > 0
      ? Math.trunc(edgeObj.count)
      : undefined;
    edges.push({
      from,
      to,
      ...(file ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(count !== undefined ? { count } : {}),
    });
  }

  const invariant = scrubString(bridgePayload.invariant) || undefined;
  const rawCwd = input.cwd?.trim() ? input.cwd.trim() : undefined;
  // Resolve the Git repository root so subdirectory saves hash repo-relative files accurately.
  const gitHead = rawCwd ? readGitHead(rawCwd) : null;
  const repoDir = gitHead?.repoRoot ?? rawCwd;
  const explicitCommitSha = scrubString(bridgePayload.commitSha) || undefined;
  const commitSha = explicitCommitSha ?? gitHead?.commitSha ?? (repoDir ? readGitHeadSha(repoDir) : undefined);

  const entryFiles = [
    ...files,
    ...edges.map(e => e.file).filter((f): f is string => Boolean(f)),
  ];
  const sourceHashes = repoDir ? collectSourceHashes(repoDir, entryFiles) : undefined;

  const contribution: RuntimeCallPathInput = {
    project,
    entryPoint: entryPoint || endpoint!,
    ...(endpoint ? { endpoint } : {}),
    hops,
    ...(edges.length > 0 ? { edges } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(invariant ? { invariant } : {}),
    ...(sourceHashes && Object.keys(sourceHashes).length > 0 ? { sourceHashes } : {}),
    ...(commitSha ? { commitSha } : {}),
    updatedAt: new Date().toISOString(),
  };

  store.recordLivingArchitectureMapObservation(observationId, project, contribution, repoDir);
}

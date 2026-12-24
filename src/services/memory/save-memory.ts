import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { notifyGrokBotIndex } from '../integrations/GrokBotIndexWriter.js';
import { notifyNotion } from '../integrations/NotionExporter.js';
import { notifyHindsight } from '../integrations/HindsightExporter.js';
import { notifyGbrain } from '../integrations/GbrainExporter.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { observationLabel, observationModelLabel, withObservationProvenance, type ObservationProvenance } from '../../shared/observation-provenance.js';
import { manualMemoryTitle } from '../../shared/text-truncation.js';
import { LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY } from '../../shared/memory-save-replay.js';
import { getRedactionConfig, redactJsonStrings, redactSensitive } from '../../utils/redaction.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { syncRootAgentsMd } from './agents-md-sync.js';

export interface SaveMemoryInput extends ObservationProvenance {
  text: string;
  title?: string;
  project?: string;
  source?: string;
  metadata?: Record<string, unknown>;
  /** Optional active session to attach this observation to instead of the synthetic manual session. */
  memorySessionId?: string;
  /** Optional prompt number within `memorySessionId`. */
  promptNumber?: number;
  /** Optional checkout branch at capture (null when detached). */
  branch?: string | null;
  /** Optional checkout HEAD commit SHA at capture (for branch-scoped memory). */
  commitSha?: string | null;
}

// Metadata keys that carry replay identity or routing, not content: their
// string values must survive redaction untouched or a replayed save stops
// deduplicating (and `project`, read back as the routing key, would reroute
// the note to a marker-named project) — the same assumed limitation as the
// caller-chosen `input.project`. Only string scalars are identity; a
// non-scalar value under one of these keys is content and is redacted.
const REDACTION_IDENTITY_METADATA_KEYS = new Set(['sourceFingerprint', 'platformSource', 'project', LOOKUP_ONLY_ALTERNATIVE_FINGERPRINT_KEY]);

/** Shared by explicit MCP notes and the opt-in file bridge; no LLM call. */
export function saveMemory(
  dbManager: DatabaseManager,
  defaultProject: string,
  input: SaveMemoryInput,
  options?: { projectRoot?: string; settingsPath?: string },
) {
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
  // Only promote labels after redaction. metadata.source is a bridge/import kind,
  // distinct from the top-level source alias and metadata.platformSource.
  const label = (key: keyof ObservationProvenance) => {
    const value = input[key] ?? (key === 'platformSource' ? input.source : undefined);
    // Both agent columns together change deduplication and SessionStart scope.
    // Only an explicit agent designation can opt a note into that behavior.
    if (value === undefined && (key === 'agentType' || key === 'agentId')) return;
    const clean = value === undefined ? cleanMetadata?.[key] : redactSensitive(value, config).redacted;
    return key === 'model' || key === 'observedModel' ? observationModelLabel(clean) : observationLabel(clean);
  };
  const hasExplicitSource = input.platformSource !== undefined || input.source !== undefined;
  const cleaned: SaveMemoryInput = {
    project: input.project, text: text.redacted, title: cleanTitle, metadata: cleanMetadata,
    // Keep an existing metadata.platformSource verbatim, including legacy aliases.
    platformSource: hasExplicitSource ? label('platformSource') : undefined,
    model: label('model'), provider: label('provider'), producer: label('producer'), transport: label('transport'),
    observedModel: label('observedModel'), agentType: label('agentType'), agentId: label('agentId'),
    memorySessionId: input.memorySessionId,
    promptNumber: input.promptNumber,
    branch: input.branch,
    commitSha: input.commitSha,
  };
  // A rejected top-level label still overrides its legacy metadata equivalent.
  // Mark the note as versioned so reading it cannot revive the lower-priority label.
  if (cleanMetadata) {
    const suppressed = (['producer', 'transport', 'model'] as const)
      .filter(key => input[key] !== undefined && cleaned[key] === undefined);
    if (suppressed.length) {
      const prior = cleanMetadata.cmem_provenance_v1;
      const fields: Record<string, unknown> = prior && typeof prior === 'object' ? { ...prior } : {};
      for (const key of suppressed) delete fields[key];
      cleaned.metadata = { ...cleanMetadata, cmem_provenance_v1: fields };
    }
  }
  // A suppressed explicit source must also mask the nested routing key before
  // fingerprint lookup, session selection and storage. Preserve caller metadata.
  if (hasExplicitSource && cleaned.platformSource === undefined && cleaned.metadata) {
    const { platformSource: _, ...metadata } = cleaned.metadata;
    cleaned.metadata = metadata;
  }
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
    void syncRootAgentsMd({
      dbManager,
      project: result.project,
      projectRoot: options?.projectRoot,
      settingsPath: options?.settingsPath,
    });
  }
  return result;
}

function persistMemory(dbManager: DatabaseManager, defaultProject: string, input: SaveMemoryInput, refuseOversize = false) {
  const text = input.text.trim();
  if (!text) throw new Error('Memory text must not be empty');
  const { title, metadata } = input;
  const metadataProject = typeof metadata?.project === 'string' && metadata.project.trim() ? metadata.project : '';
  const project = (input.project?.trim() ? input.project : '') || metadataProject || defaultProject;
  const platformSource = input.platformSource ?? (typeof metadata?.platformSource === 'string' ? metadata.platformSource : undefined);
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
    if (existing) return { success: true, id: existing.id, title: existing.title, project, duplicate: true, inserted: false, message: `Memory already saved as observation #${existing.id}` };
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
    files_read: [] as string[], files_modified: [] as string[],
    agent_type: input.agentType, agent_id: input.agentId,
    metadata: withObservationProvenance(storedMetadata ? JSON.stringify(storedMetadata) : null, input),
    ...(input.branch !== undefined ? { branch: input.branch } : {}),
    ...(input.commitSha !== undefined ? { commit_sha: input.commitSha } : {}),
  };
  // A person can reuse a note title while changing its facts. Keep exact
  // content replay detection, but never discard an explicit save by title.
  const promptNum = typeof input.promptNumber === 'number' && Number.isFinite(input.promptNumber)
    ? Math.trunc(input.promptNumber)
    : 0;
  const result = store.storeObservation(sessionId, project, observation, promptNum, 0, undefined, input.model, { skipTitleDedup: true });
  logger.info('HTTP', 'Manual observation saved', { id: result.id, project, title: observation.title });
  dbManager.getCloudSync()?.notify();
  notifyGrokBotIndex();
  if (!result.mergedIntoExisting) notifyNotion({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  if (!result.mergedIntoExisting) notifyHindsight({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  if (result.inserted) notifyGbrain({ observations: [observation], observationIds: [result.id], project, memorySessionId: sessionId, createdAtEpoch: result.createdAtEpoch });
  return { success: true, id: result.id, title: observation.title, project, inserted: result.inserted,
    message: result.mergedIntoExisting ? `Memory matches existing observation #${result.id} (counted as a repeat)` : `Memory saved as observation #${result.id}` };
}

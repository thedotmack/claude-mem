import type { ParsedObservation } from '../../sdk/parser.js';
import { observationModelLabel, withObservationProvenance } from '../../shared/observation-provenance.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { hasStorableTitle } from '../sqlite/observations/store.js';
import type { HistoricalChat } from './chat-shape.js';
import { historyContentId } from './content-id.js';
import { ChatImportError, type ReplayReceipt, type ReplayUnit } from './replay.js';

type DatedSource = Pick<ReplayUnit, 'key' | 'source' | 'conversationId' | 'messageId' | 'project' | 'projectId' | 'projectOrigin' | 'at' | 'sourceDigest'>;
type ReceiptRow = { source_digest: string; observation_ids: string };

/** Completed turns, including genuine observer skips. Contains no transcript or model output. */
export class HistoryReplayStore {
  // The history_replay_receipts table is SessionStore migration v76.
  constructor(private readonly store: SessionStore) {}

  /** Resolve once per export group. Competing imports must agree on its first local destination. */
  exportProject(chat: HistoricalChat, verifyUnboundReceipts: () => void): string {
    if (!chat.projectId || (chat.source !== 'claude' && chat.source !== 'chatgpt')) return chat.project;
    const key = [chat.source, chat.id, chat.projectId] as const;
    const read = () => this.store.db.query<{ project: string }, [string, string, string]>(
      'SELECT project FROM history_replay_projects WHERE provider = ? AND conversation_id = ? AND project_id = ?'
    ).get(...key)?.project;
    const existing = read();
    if (existing !== undefined) return existing;
    // An old receipt can outlive all its observations. Before claiming a name for
    // that group, verify it against any overlapping receipts. Use a read snapshot
    // for the preflight so hashing a long export never holds the SQLite writer lock.
    const verified = this.store.db.transaction(() => {
      const bound = read();
      if (bound === undefined && this.store.db.query('SELECT 1 FROM history_replay_receipts LIMIT 1').get()) {
        verifyUnboundReceipts();
      }
      return bound;
    })();
    if (verified !== undefined) return verified;
    return this.store.db.transaction(() => {
      this.store.db.query('INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)').run(...key, chat.project);
      return read()!;
    }).immediate();
  }

  lookup(key: string, sourceDigest?: string): ReplayReceipt | undefined {
    const row = this.store.db.query<ReceiptRow, [string]>(
      'SELECT source_digest, observation_ids FROM history_replay_receipts WHERE source_key = ?'
    ).get(key);
    if (!row) return undefined;
    if (sourceDigest !== undefined && row.source_digest !== sourceDigest) {
      throw new ChatImportError('This transcript turn changed since its previous import. The saved observations were preserved.');
    }

    // Rehydrate from the real rows so a removed observation stays removed, including its title.
    const observations = this.store.db.query<{ id: number; title: string }, [string, string]>(
      `SELECT o.id, o.title FROM json_each(?) r JOIN observations o ON o.id = r.value
       WHERE CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = ?
       ORDER BY r.key`
    ).all(row.observation_ids, 'history:' + key);
    return { ids: observations.map(o => o.id), titles: observations.map(o => o.title) };
  }

  /**
   * The session an imported turn is saved under, opened before its observer
   * request so the request has a real session to be billed and recorded under
   * (the same row commit saves into). Null when the conversation was deleted
   * after this turn: nothing would be saved, so nothing is sent.
   */
  anchor(unit: DatedSource): number | null {
    return this.store.db.transaction(() => {
      const { platform, contentId } = this.identity(unit);
      if (this.store.isBeforeSessionDeletion(platform, contentId, unit.at)) return null;
      return this.openSession(unit, platform, contentId);
    }).immediate();
  }

  private identity(unit: DatedSource) {
    return {
      platform: normalizePlatformSource(unit.source),
      contentId: historyContentId(unit.source, unit.conversationId, unit.projectId ?? null, unit.project),
    };
  }

  /** Create or widen the imported conversation's session to include this turn's date. */
  private openSession(unit: DatedSource, platform: string, contentId: string): number {
    const session = this.store.createSDKSession(contentId, unit.project, '', undefined, platform, unit.at);
    const iso = new Date(unit.at).toISOString();
    this.store.db.query(`UPDATE sdk_sessions SET status = 'completed',
      started_at = CASE WHEN started_at_epoch >= ? THEN ? ELSE started_at END,
      started_at_epoch = MIN(started_at_epoch, ?),
      completed_at = CASE WHEN completed_at_epoch IS NULL OR completed_at_epoch <= ? THEN ? ELSE completed_at END,
      completed_at_epoch = MAX(COALESCE(completed_at_epoch, ?), ?) WHERE id = ?`
    ).run(unit.at, iso, unit.at, unit.at, iso, unit.at, unit.at, session);
    return session;
  }

  commit(unit: DatedSource, observations: ParsedObservation[], model: string, provider?: string): ReplayReceipt & { existing?: boolean } {
    const receipt = this.store.db.transaction((): ReplayReceipt & { existing?: boolean } => {
      const previous = this.lookup(unit.key, unit.sourceDigest);
      if (previous) return { ...previous, existing: true };
      if (observations.some(observation => !hasStorableTitle(observation.title))) {
        throw new ChatImportError('A historical observation has no title. The source turn was not marked complete.');
      }

      const { platform, contentId } = this.identity(unit);
      const deletedAt = this.store.getSessionDeletedAtEpochMs(platform, contentId);
      let ids: number[] = [];
      if (observations.length && (deletedAt === null || unit.at > deletedAt)) {
        // A resumed chat after deletion gets a fresh memory identity. Its former rows remain tombstoned.
        const memoryId = deletedAt === null ? contentId : contentId + '-' + deletedAt;
        const session = this.openSession(unit, platform, contentId);
        this.store.updateMemorySessionId(session, memoryId);
        const iso = new Date(unit.at).toISOString();

        const metadata = withObservationProvenance(JSON.stringify({
          sourceFingerprint: 'history:' + unit.key,
          importSource: {
            kind: 'historical_chat', provider: unit.source, conversationId: unit.conversationId,
            messageId: unit.messageId, projectId: unit.projectId, projectOrigin: unit.projectOrigin,
            occurredAt: iso, importedAt: new Date().toISOString(),
          },
        }), { platformSource: platform, producer: 'history-import', provider });
        const stored = this.store.storeObservations(memoryId, unit.project,
          observations.map(obs => ({ ...obs, metadata })), null, undefined, 0, unit.at, observationModelLabel(model),
          { skipTitleDedup: true, sourceEventKey: unit.key });
        ids = [...new Set(stored.observationIds)];
      }

      this.store.db.query('INSERT INTO history_replay_receipts(source_key, source_digest, observation_ids) VALUES (?, ?, ?)')
        .run(unit.key, unit.sourceDigest, JSON.stringify(ids));
      return this.lookup(unit.key)!;
    }).immediate();
    if (!receipt.existing) this.store.notifySearchDocumentsSaved(receipt.ids);
    return receipt;
  }
}

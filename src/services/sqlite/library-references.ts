import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { workFeedAssetId } from '../work-view/shared-records.mjs';

// A reference and its portable lookup key. Titles, paths, prompts and attachment
// bytes stay in their original stores. No reference keeps its owner alive.
export function createLibraryReferenceIndex(db: Database): void {
  db.transaction(() => {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get()) db.exec(`
      CREATE TABLE library_source_refs (
        deliverable_id INTEGER UNIQUE REFERENCES deliverables(id) ON DELETE CASCADE,
        attachment_id TEXT UNIQUE REFERENCES media_attachments(id) ON DELETE CASCADE,
        asset_id TEXT UNIQUE, origin TEXT, source_event TEXT, output_slot TEXT, version TEXT, event_at INTEGER,
        CHECK ((deliverable_id IS NULL) <> (attachment_id IS NULL))
      );
      CREATE INDEX library_source_order ON library_source_refs(event_at DESC, asset_id DESC);
      CREATE INDEX library_source_unindexed ON library_source_refs(asset_id) WHERE asset_id IS NULL;
      INSERT INTO library_source_refs(deliverable_id) SELECT id FROM deliverables;
      INSERT INTO library_source_refs(attachment_id) SELECT DISTINCT attachment_id FROM observation_media_links;

      CREATE TRIGGER library_deliverable_insert AFTER INSERT ON deliverables BEGIN
        INSERT INTO library_source_refs(deliverable_id) VALUES(NEW.id);
      END;
      CREATE TRIGGER library_deliverable_update AFTER UPDATE OF occurred_at_epoch ON deliverables BEGIN
        UPDATE library_source_refs SET event_at=NEW.occurred_at_epoch WHERE deliverable_id=NEW.id;
      END;
      CREATE TRIGGER library_deliverable_delete AFTER DELETE ON deliverables BEGIN
        DELETE FROM library_source_refs WHERE deliverable_id=OLD.id;
      END;
      CREATE TRIGGER library_media_link_insert AFTER INSERT ON observation_media_links BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id)
          ON CONFLICT(attachment_id) DO UPDATE SET asset_id=NULL;
      END;
      CREATE TRIGGER library_media_link_delete AFTER DELETE ON observation_media_links BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
        UPDATE library_source_refs SET asset_id=NULL WHERE attachment_id=OLD.attachment_id;
      END;
    `);
    // A retained event can own the same attachment independently of a saved observation.
    // Its prompt identity was pinned at original capture. Older events are never inferred.
    const hasEventSource = `EXISTS(SELECT 1 FROM media_event_refs m JOIN media_events e ON e.event_key=m.event_key
      WHERE m.attachment_id=OLD.attachment_id AND e.state='retained' AND e.library_prompt_id IS NOT NULL)`;
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='library_media_event_insert'").get()) db.exec(`
      DROP TRIGGER IF EXISTS library_media_link_delete;
      CREATE TRIGGER library_media_link_delete AFTER DELETE ON observation_media_links BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${hasEventSource}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
        UPDATE library_source_refs SET asset_id=NULL WHERE attachment_id=OLD.attachment_id;
      END;
      CREATE TRIGGER library_media_event_insert AFTER INSERT ON media_event_refs
      WHEN EXISTS(SELECT 1 FROM media_events WHERE event_key=NEW.event_key AND state='retained' AND library_prompt_id IS NOT NULL)
      BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id) ON CONFLICT DO NOTHING;
      END;
      CREATE TRIGGER library_media_event_delete AFTER DELETE ON media_event_refs BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${hasEventSource}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
      END;
    `);
  }).immediate();
}

interface PendingReference {
  refId: number; deliverable_id: number | null; attachment_id: string | null;
  source_event_id: string | null; platform_source: string | null; content_session_id: string | null;
  output_slot: string | null; asset_version: string | null; sha256: string | null; occurred_at_epoch: number | null;
}
const opaque = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** Hash the origin identity after the worker has learned its device ID. New
 * links from older clients need no connection-local SQLite function. Only
 * previously unkeyed references are visited on subsequent reads. */
export function indexLibraryReferences(db: Database, deviceId: string): void {
  if (!deviceId || !db.query('SELECT 1 FROM library_source_refs WHERE asset_id IS NULL LIMIT 1').get()) return;
  db.transaction(() => {
    const next = db.query<PendingReference, [number]>(`
      SELECT r.rowid AS refId,r.deliverable_id,r.attachment_id,
        d.source_event_id,d.platform_source,d.content_session_id,d.output_slot,d.asset_version,d.sha256,d.occurred_at_epoch
      FROM library_source_refs r LEFT JOIN deliverables d ON d.id=r.deliverable_id
      WHERE r.asset_id IS NULL AND r.rowid>? ORDER BY r.rowid LIMIT 256`);
    const firstSource = db.query<{ at: number }, [string]>(`
      SELECT o.created_at_epoch AS at FROM observation_media_links l
      JOIN observations o ON o.id=l.observation_id WHERE l.attachment_id=?
      ORDER BY o.created_at_epoch, o.id LIMIT 1`);
    const captured = db.query<{at:number},[string]>(`SELECT e.created_at AS at FROM media_event_refs r
      JOIN media_events e ON e.event_key=r.event_key WHERE r.attachment_id=? AND e.state='retained'
      AND e.library_prompt_id IS NOT NULL ORDER BY e.created_at LIMIT 1`);
    const set = db.query(`UPDATE library_source_refs SET
      asset_id=?, origin=?, source_event=?, output_slot=?, version=?, event_at=? WHERE rowid=?`);
    let after = 0;
    for (;;) {
      const rows = next.all(after);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.refId;
        let origin = deviceId, event: string, slot: string, version: string, at: number;
        if (row.attachment_id !== null) {
          const source = firstSource.get(row.attachment_id) ?? captured.get(row.attachment_id);
          if (!source) continue;
          // The v1 manifest carries the immutable producer-assigned UUID, but no
          // producing device. Observation links can change order, even across replicas.
          origin = 'media-v1';
          event = row.attachment_id;
          slot = 'image';
          version = '1';
          at = source.at;
        } else {
          // Earlier hooks stored no event/slot. The preserved immutable origin
          // row identifies this occurrence, even after a declaration promotes it.
          event = row.source_event_id === null ? opaque('deliverable',row.deliverable_id)
            : opaque(row.platform_source,row.content_session_id,row.source_event_id);
          slot = row.output_slot === null ? 'file' : opaque(row.output_slot);
          version = row.asset_version === null ? row.sha256 ?? '1' : opaque(row.asset_version);
          at = row.occurred_at_epoch!;
        }
        set.run(workFeedAssetId(origin,event,slot,version),origin,event,slot,version,at,row.refId);
      }
    }
  })();
}

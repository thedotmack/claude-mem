import { CONTENT_BODY_MAX_BYTES } from './cloud-sync-limits.ts';

// indexRows in the portable progressive-search contract drops longer project identities.
export const PROJECT_MAX_UTF8_BYTES = 256;

/**
 * The bytes a kept note's synced record takes besides the note's text, title and project: every other field of the
 * observation's canonical body at its longest (the longest ids, revisions and timestamp, the manual session id with its
 * UUID suffix, and a device id of 128 control characters). Measured 2026-11-16 from the sync's own worst case,
 * `observationSyncBodyBound` in src/npx-cli/commands/import-memory.ts, for a note with empty text, title and project and
 * no metadata (a kept note sends none): 1,719 bytes. tests/worker/sync/kept-note-sync-limit.test.ts measures it again
 * and builds real synced records, so a sync change that makes the record bigger fails there.
 */
export const KEPT_NOTE_RECORD_REST_BYTES = 1719;

const UTF8 = new TextEncoder();
/** The UTF-8 bytes `text` takes inside a JSON string, as the synced record writes it: escapes counted, quotes not. */
export const jsonTextBytes = (text: string) => UTF8.encode(JSON.stringify(text)).length - 2;

/**
 * The most text a kept note can hold, in jsonTextBytes, so the memory it becomes is still one record cloud sync accepts.
 * The sync refuses a record whose canonical body passes CONTENT_BODY_MAX_BYTES (src/shared/cloud-sync-limits.ts) and
 * keeps it on this computer for good. What the text leaves room for: the rest of the record (KEPT_NOTE_RECORD_REST_BYTES),
 * this note's title, and its project, which the record holds twice (as the project and in the manual session's id).
 */
export function noteTextMaxBytes({ title, project }: { title: string; project: string }): number {
  return CONTENT_BODY_MAX_BYTES - KEPT_NOTE_RECORD_REST_BYTES - jsonTextBytes(title) - 2 * jsonTextBytes(project);
}

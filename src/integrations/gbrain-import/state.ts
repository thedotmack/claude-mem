/**
 * Which GBrain pages the worker already queued, so a rerun sends only new or
 * changed pages. `<data dir>/gbrain-import/state.json`:
 *
 *   { "version": 1, "pages": { "<source_id>:<slug>": { "updated": "<iso>", "revision": 12 } } }
 *
 * A page is recorded only after the worker answered `queued`. A skipped or
 * failed page is not recorded, so a later run the user starts may send it.
 * Nothing here is replayed on its own: this is a source position for an
 * explicit, user-started import, not an inference backlog.
 */
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR } from '../../shared/paths.js';
import { parseJsonWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { pageKey, type GbrainImportState, type GbrainListedPage, type ImportLog, type ImportedPageEntry } from './types.js';

export function gbrainImportDir(dataDir: string = DATA_DIR): string {
  return join(dataDir, 'gbrain-import');
}

export function gbrainImportStatePath(dataDir: string = DATA_DIR): string {
  return join(gbrainImportDir(dataDir), 'state.json');
}

export function emptyImportState(): GbrainImportState {
  return { version: 1, pages: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseEntry(value: unknown): ImportedPageEntry | null {
  if (!isRecord(value) || typeof value.updated !== 'string' || !value.updated) return null;
  const revision = value.revision;
  return {
    updated: value.updated,
    ...((typeof revision === 'number' && Number.isFinite(revision)) || (typeof revision === 'string' && revision)
      ? { revision: revision as number | string } : {}),
  };
}

/** The state document, or null when it is not one. Bad entries are dropped; a bad shape is null. */
export function parseImportState(value: unknown): GbrainImportState | null {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.pages)) return null;
  const pages: Record<string, ImportedPageEntry> = {};
  for (const [slug, raw] of Object.entries(value.pages)) {
    const entry = parseEntry(raw);
    if (slug && entry) pages[slug] = entry;
  }
  return { version: 1, pages };
}

/**
 * Read the state. A missing file is empty. A file that cannot be read is set
 * aside as `state.json.corrupt-<time>` and treated as empty, so its contents
 * are kept for the user instead of being overwritten. With `quarantine: false`
 * (a preview) it is left where it is and still treated as empty.
 */
export function readImportState(path: string, log: ImportLog, options: { quarantine?: boolean } = {}): GbrainImportState {
  if (!existsSync(path)) return emptyImportState();
  try {
    const parsed = parseImportState(parseJsonWithBom(readFileSync(path, 'utf8')));
    if (parsed) return parsed;
  } catch {
    // Unreadable or not JSON: set aside below, the same as a wrong shape.
  }
  if (options.quarantine === false) {
    log.warn(`GBrain import state at ${path} is unreadable; treating every page as new for this preview.`);
    return emptyImportState();
  }
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, backup);
    log.warn(`GBrain import state was unreadable; moved it to ${backup} and started with no pages recorded.`);
  } catch (error) {
    log.warn(`GBrain import state was unreadable and could not be moved to ${backup} (${error instanceof Error ? error.message : String(error)}); started with no pages recorded.`);
  }
  return emptyImportState();
}

/** Write the state atomically through the shared helper: a random exclusive temp file, then a rename. */
export function writeImportState(path: string, state: GbrainImportState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeJsonFileAtomic(path, state, { mode: 0o600 });
}

/** True when a listed page is not in the state, or its update time or revision changed since it was queued. */
export function isNewOrChanged(
  state: GbrainImportState,
  page: Pick<GbrainListedPage, 'slug' | 'sourceId' | 'updated'> & { revision?: number | string },
): boolean {
  const entry = state.pages[pageKey(page)];
  if (!entry) return true;
  if (entry.updated !== page.updated) return true;
  return page.revision !== undefined && entry.revision !== undefined && String(entry.revision) !== String(page.revision);
}

/** Record a page the worker queued under its `pageKey`. Returns the new state; the caller writes it. */
export function recordQueuedPage(state: GbrainImportState, key: string, entry: ImportedPageEntry): GbrainImportState {
  return { version: 1, pages: { ...state.pages, [key]: entry } };
}

/**
 * Which GBrain pages the worker already queued, so a rerun sends only new or
 * changed pages. One file per destination project,
 * `<data dir>/gbrain-import/state-<project>-<hash>.json`:
 *
 *   { "version": 1, "pages": { "<source_id>:<slug>": { "updated": "<iso>", "revision": 12 } } }
 *
 * A page is recorded only after the worker answered `queued`. A skipped or
 * failed page is not recorded, so a later run the user starts may send it.
 * Nothing here is replayed on its own: this is a source position for an
 * explicit, user-started import, not an inference backlog.
 */
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DATA_DIR } from '../../shared/paths.js';
import { parseJsonWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { withFileLedgerLock } from '../../shared/ledger-lock.js';
import { pageKey, type GbrainImportState, type GbrainListedPage, type ImportLog, type ImportedPageEntry } from './types.js';

export function gbrainImportDir(dataDir: string = DATA_DIR): string {
  return join(dataDir, 'gbrain-import');
}

/**
 * One state file per destination project, so importing into a second
 * project with --project sends every page there too.
 */
export function gbrainImportStatePath(project: string, dataDir: string = DATA_DIR): string {
  const readable = project.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
  const hash = createHash('sha256').update(project).digest('hex').slice(0, 8);
  return join(gbrainImportDir(dataDir), `state-${readable}-${hash}.json`);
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
 * aside with a `.corrupt-<time>` suffix and treated as empty, so its contents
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
  // Two imports into one project can overlap. Merge with what is on disk now,
  // under a lock, so one run's write never drops pages the other recorded.
  withFileLedgerLock(path, () => {
    const onDisk = readImportState(path, QUIET, { quarantine: false });
    writeJsonFileAtomic(path, { version: 1, pages: { ...onDisk.pages, ...state.pages } }, { mode: 0o600 });
  });
}

const QUIET: ImportLog = { info: () => {}, warn: () => {} };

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

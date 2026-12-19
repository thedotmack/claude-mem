/**
 * Reads the user's GBrain pages through the `gbrain` command they already use:
 *
 *   gbrain list --json --sort updated_asc --limit N [--updated-after ISO --updated-after-slug SLUG] [--type T] [--slug-prefix P]
 *   gbrain get <slug> --json [--source-id S]
 *
 * Only documented flags and top-level `--json` fields (gbrain's stable
 * public surface). gbrain is started without a shell through the exporter's
 * helpers. A page that cannot be read is skipped and logged; a listing that
 * cannot be read stops the run, because the importer cannot tell what is new.
 */
import {
  normalizeGbrainSlugPrefix,
  runGbrainCommand,
  type GbrainRunResult,
  type GbrainRunner,
} from '../../services/integrations/GbrainExporter.js';
import { pageKey, type GbrainListFilters, type GbrainListedPage, type GbrainPage, type ImportLog } from './types.js';

/**
 * Rows per `gbrain list` call. Paging continues from the last row until a
 * short page. 100 is gbrain's cap for a remote brain (a thin client); a larger
 * page would come back clamped to 100 and look like the last page.
 */
export const GBRAIN_LIST_PAGE_SIZE = 100;
/** gbrain's own source id rule (lowercase letters, digits, hyphens; at most 32). */
const GBRAIN_SOURCE_ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** One `list` or `get` call. A local brain answers in well under this. */
export const GBRAIN_READ_TIMEOUT_MS = 60_000;
/** stdout kept from one `list` or `get`; past this the answer is treated as unreadable. */
export const GBRAIN_READ_OUTPUT_BYTES = 8 * 1024 * 1024;
export const GBRAIN_INSTALL_URL = 'https://github.com/garrytan/gbrain';

const NOT_INSTALLED_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES']);

/** `gbrain` could not be started. */
type ListCursor = { updated: string; slug: string };

function cursorOf(row: GbrainListedPage): ListCursor {
  return { updated: row.updatedAtIso ?? row.updated, slug: row.slug };
}

/**
 * The cursor for the next page: the last key before the final row's key, so
 * rows that tie with the final row in another source are not skipped. A page
 * whose rows all share one key falls back to that key.
 */
export function continueAfter(rows: GbrainListedPage[]): ListCursor {
  const final = cursorOf(rows[rows.length - 1]!);
  for (let index = rows.length - 2; index >= 0; index -= 1) {
    const key = cursorOf(rows[index]!);
    if (key.updated !== final.updated || key.slug !== final.slug) return key;
  }
  return final;
}

export class GbrainNotInstalledError extends Error {
  constructor(bin: string, code: string) {
    super(`gbrain is not installed or cannot be started (${code}: ${bin}). Install it from ${GBRAIN_INSTALL_URL}, `
      + 'or set CLAUDE_MEM_GBRAIN_BIN to the absolute path that `which gbrain` prints.');
    this.name = 'GbrainNotInstalledError';
  }
}

/** A gbrain command failed or printed something that is not the documented JSON. */
export class GbrainCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GbrainCommandError';
  }
}

/**
 * Pages under the exporter's prefix are Claude-Mem's own observations,
 * written into GBrain by the export. Importing them would pay to observe our
 * own notes, and the export would write those observations back: a loop.
 */
export function isOwnExportSlug(slug: string, exportPrefix: string | null): boolean {
  if (!exportPrefix) return false;
  // gbrain stores slugs lowercased and NFC-composed, so a prefix set as
  // "Claude-Mem" comes back listed as "claude-mem/...". Compare in that form.
  const normalize = (value: string) => value.toLowerCase().normalize('NFC');
  const page = normalize(slug);
  const prefix = normalize(exportPrefix);
  return page === prefix || page.startsWith(prefix + '/');
}

/** The exporter's slug prefix from settings, as the exporter normalizes it. Invalid falls back to the default. */
export function exportPrefixFromSetting(value: string | undefined): string {
  return normalizeGbrainSlugPrefix(value ?? '') ?? 'claude-mem';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A short reason from a failed gbrain run, never the page body. */
function failureReason(result: GbrainRunResult): string {
  if (result.timedOut) return 'timed out';
  try {
    const doc = JSON.parse(result.stdout) as unknown;
    if (isRecord(doc)) {
      const code = stringField(doc.code) ?? stringField(doc.error);
      const message = stringField(doc.message);
      if (code || message) return [code, message].filter(Boolean).join(': ').slice(0, 300);
    }
  } catch {
    // Not JSON: fall through to stderr.
  }
  const line = result.stderr.split(/\r?\n/).map(part => part.trim()).find(Boolean);
  return (line ?? `exit code ${result.exitCode ?? 'none'}`).slice(0, 300);
}

/** Parse one `gbrain list --json` answer. Rows without a slug or update time are dropped and counted. */
export function parseListRows(json: unknown): { rows: GbrainListedPage[]; returned: number; dropped: number } {
  if (!Array.isArray(json)) throw new GbrainCommandError('gbrain list --json did not print a list of pages.');
  const rows: GbrainListedPage[] = [];
  let dropped = 0;
  for (const raw of json) {
    if (!isRecord(raw)) {
      dropped += 1;
      continue;
    }
    const slug = stringField(raw.slug)?.trim();
    const updatedAtIso = stringField(raw.updated_at_iso)?.trim() || undefined;
    const updated = updatedAtIso ?? (stringField(raw.updated_at)?.trim() || undefined);
    if (!slug || !updated) {
      dropped += 1;
      continue;
    }
    const sourceId = stringField(raw.source_id)?.trim();
    rows.push({
      slug,
      ...(sourceId && GBRAIN_SOURCE_ID.test(sourceId) ? { sourceId } : {}),
      type: stringField(raw.type) ?? '',
      title: stringField(raw.title) ?? '',
      updated,
      ...(updatedAtIso ? { updatedAtIso } : {}),
    });
  }
  return { rows, returned: json.length, dropped };
}

/**
 * Parse one `gbrain get <slug> --json` answer. Null when the answer carries no
 * whole body (gbrain returns an outline instead of the body for a very large page).
 */
export function parsePage(json: unknown, requestedSlug: string): GbrainPage | null {
  if (!isRecord(json)) throw new GbrainCommandError('gbrain get --json did not print a page.');
  const compiledTruth = stringField(json.compiled_truth);
  const timeline = stringField(json.timeline);
  if (compiledTruth === undefined && timeline === undefined) return null;
  const revision = json.revision;
  const tags = Array.isArray(json.tags) ? json.tags.filter((tag): tag is string => typeof tag === 'string') : [];
  return {
    slug: stringField(json.slug)?.trim() || requestedSlug,
    type: stringField(json.type) ?? '',
    title: stringField(json.title) ?? '',
    compiledTruth: compiledTruth ?? '',
    timeline: timeline ?? '',
    frontmatter: isRecord(json.frontmatter) ? json.frontmatter : {},
    tags,
    ...((typeof revision === 'number' && Number.isFinite(revision)) || (typeof revision === 'string' && revision)
      ? { revision: revision as number | string } : {}),
    ...(stringField(json.updated_at) ? { updatedAt: stringField(json.updated_at) } : {}),
  };
}

export interface GbrainSourceOptions {
  bin: string;
  run?: GbrainRunner;
  pageSize?: number;
  log?: ImportLog;
}

export class GbrainSource {
  readonly bin: string;
  private readonly run: GbrainRunner;
  private readonly pageSize: number;
  private readonly log?: ImportLog;

  constructor(options: GbrainSourceOptions) {
    this.bin = options.bin;
    this.run = options.run ?? (request => runGbrainCommand(request, GBRAIN_READ_TIMEOUT_MS, GBRAIN_READ_OUTPUT_BYTES));
    this.pageSize = options.pageSize ?? GBRAIN_LIST_PAGE_SIZE;
    this.log = options.log;
  }

  private async json(args: string[]): Promise<unknown> {
    const result = await this.run({ bin: this.bin, args, stdin: '' });
    if (result.spawnCode) {
      if (NOT_INSTALLED_CODES.has(result.spawnCode)) throw new GbrainNotInstalledError(this.bin, result.spawnCode);
      throw new GbrainCommandError(`gbrain ${args[0]} could not start (${result.spawnCode}).`);
    }
    if (result.exitCode !== 0) throw new GbrainCommandError(`gbrain ${args[0]} failed: ${failureReason(result)}`);
    if (result.stdoutTruncated) throw new GbrainCommandError(`gbrain ${args[0]} printed more than ${GBRAIN_READ_OUTPUT_BYTES} bytes.`);
    try {
      return JSON.parse(result.stdout.replace(/^﻿/, ''));
    } catch {
      throw new GbrainCommandError(`gbrain ${args[0]} --json did not print JSON.`);
    }
  }

  /** The `gbrain list` arguments for one page of rows. */
  listArgs(filters: GbrainListFilters, after?: { updated: string; slug: string }): string[] {
    const args = ['list', '--json', '--sort', 'updated_asc', '--limit', String(this.pageSize)];
    if (after) args.push('--updated-after', after.updated, '--updated-after-slug', after.slug);
    if (filters.type) args.push('--type', filters.type);
    if (filters.slugPrefix) args.push('--slug-prefix', filters.slugPrefix);
    return args;
  }

  /**
   * Every page, oldest update first, paged by keyset until a short page.
   * gbrain's cursor is (update time, slug) with no source, so rows from two
   * sources can share one key. The next page starts after the last key that
   * differs from the final row's, so every row tied with the final row is
   * listed again and none is lost; rows already listed are dropped by pageKey.
   */
  async listAll(filters: GbrainListFilters = {}): Promise<GbrainListedPage[]> {
    const pages: GbrainListedPage[] = [];
    const seen = new Set<string>();
    let after: { updated: string; slug: string } | undefined;
    let dropped = 0;
    for (;;) {
      const { rows, returned, dropped: droppedHere } = parseListRows(await this.json(this.listArgs(filters, after)));
      dropped += droppedHere;
      let added = 0;
      for (const row of rows) {
        const key = pageKey(row);
        if (seen.has(key)) continue;
        seen.add(key);
        pages.push(row);
        added += 1;
      }
      if (returned < this.pageSize) break;
      const last = rows[rows.length - 1];
      if (!last) throw new GbrainCommandError('gbrain list returned a full page with no readable row to continue from.');
      const next = continueAfter(rows);
      if (after && next.updated === after.updated && next.slug === after.slug) {
        throw new GbrainCommandError('gbrain list did not move past the last page; stopping instead of listing forever.');
      }
      if (added === 0) {
        throw new GbrainCommandError('gbrain list returned a full page of rows already listed; stopping instead of listing forever.');
      }
      after = next;
    }
    if (dropped > 0) this.log?.warn(`Skipped ${dropped} listed GBrain rows without a slug or update time.`);
    return pages;
  }

  /** One page, or null when gbrain returned no whole body for it. Pinned to its listed source when known. */
  async get(slug: string, sourceId?: string): Promise<GbrainPage | null> {
    const args = ['get', slug, '--json'];
    if (sourceId) args.push('--source-id', sourceId);
    return parsePage(await this.json(args), slug);
  }
}

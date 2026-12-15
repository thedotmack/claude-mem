/**
 * Shapes shared by the GBrain importer: what `gbrain list --json` and
 * `gbrain get <slug> --json` give us (only the documented top-level fields we
 * read), the import state file, and the worker client the sink calls.
 */

/** One row of `gbrain list --json`. */
export interface GbrainListedPage {
  slug: string;
  /** The row's `source_id`. A multi-source brain can hold the same slug in two sources. */
  sourceId?: string;
  type: string;
  title: string;
  /**
   * The row's update time as the keyset cursor: `updated_at_iso`
   * (microsecond precision) when gbrain gives it, else `updated_at`.
   */
  updated: string;
  /** `updated_at_iso` exactly as listed, when present. Paging resumes from it. */
  updatedAtIso?: string;
}

/** The parts of `gbrain get <slug> --json` the importer reads. */
export interface GbrainPage {
  slug: string;
  type: string;
  title: string;
  compiledTruth: string;
  timeline: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  revision?: number | string;
  /** `updated_at` as gbrain printed it (ISO), when present. */
  updatedAt?: string;
}

/** Filters the user can pass through to `gbrain list`. */
export interface GbrainListFilters {
  type?: string;
  slugPrefix?: string;
}

/** One recorded page in the import state. */
export interface ImportedPageEntry {
  /** The listed update time when the worker queued the page. */
  updated: string;
  revision?: number | string;
}

/** `<data dir>/gbrain-import/state-<project>-<hash>.json`, keyed by `pageKey` (`<source_id>:<slug>`, or the slug when no source is listed). */
export interface GbrainImportState {
  version: 1;
  pages: Record<string, ImportedPageEntry>;
}

/**
 * The key one listed page has in the state file and in de-duplication. A
 * GBrain source id is lowercase letters, digits and hyphens, so the first
 * colon always ends it.
 */
export function pageKey(page: Pick<GbrainListedPage, 'slug' | 'sourceId'>): string {
  return page.sourceId ? `${page.sourceId}:${page.slug}` : page.slug;
}

/** POST a JSON body to the worker; resolves with the parsed reply or throws. */
export type WorkerPost = (route: string, body: unknown) => Promise<unknown>;
/** GET a worker route; resolves with the parsed reply or throws. */
export type WorkerGet = (route: string) => Promise<unknown>;

export interface ImportLog {
  info(message: string): void;
  warn(message: string): void;
}

/**
 * The worker could not be reached, or a request to it ended without an
 * answer (timeout, dropped connection). The run stops: nothing is retried.
 */
export class WorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerUnavailableError';
  }
}

/** The worker stayed busy past the pacing limit. The run stops so nothing waits long enough to expire. */
export class WorkerBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerBusyError';
  }
}

/** The worker turned the import session away (excluded project, private, deleted). Nothing was sent. */
export class WorkerRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerRefusedError';
  }
}

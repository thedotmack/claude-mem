/**
 * `claude-mem gbrain import`: list the user's GBrain pages, pick the new or
 * changed ones, and (with --apply) hand each to the worker as one observation
 * in the gbrain project.
 *
 * The plan is read-only: it lists pages and compares them with the state
 * file. The run reads each selected page with `gbrain get`, sends it, and
 * records it only when the worker answered `queued`. It stops at the first
 * sign the worker is down, refused the session or stayed busy; whatever was
 * not sent waits for the next run the user starts. Nothing retries itself.
 */
import { GbrainNotInstalledError, isOwnExportSlug, type GbrainSource } from './gbrain-source.js';
import { isEmptyPage } from './page-text.js';
import { isNewOrChanged, recordQueuedPage, writeImportState } from './state.js';
import { WorkerBusyError, WorkerRefusedError, WorkerUnavailableError, pageKey, type GbrainImportState, type GbrainListedPage, type GbrainPage, type ImportLog } from './types.js';
import type { GbrainWorkerSink, PageOutcome } from './worker-sink.js';

export interface ImportPlan {
  /** Every listed page, the exporter's own pages included. */
  listed: number;
  /** Pages under the exporter's prefix: Claude-Mem's own exported observations, never imported. */
  ownExport: number;
  /** New or changed pages, oldest update first. */
  candidates: GbrainListedPage[];
  newPages: number;
  changedPages: number;
  unchanged: number;
}

export function planImport(listed: GbrainListedPage[], state: GbrainImportState, exportPrefix: string | null): ImportPlan {
  const candidates: GbrainListedPage[] = [];
  let ownExport = 0;
  let newPages = 0;
  let changedPages = 0;
  let unchanged = 0;
  for (const page of listed) {
    if (isOwnExportSlug(page.slug, exportPrefix)) {
      ownExport += 1;
      continue;
    }
    if (!isNewOrChanged(state, page)) {
      unchanged += 1;
      continue;
    }
    if (state.pages[pageKey(page)]) changedPages += 1;
    else newPages += 1;
    candidates.push(page);
  }
  return { listed: listed.length, ownExport, candidates, newPages, changedPages, unchanged };
}

export interface ImportRunOptions {
  source: Pick<GbrainSource, 'get'>;
  sink: Pick<GbrainWorkerSink, 'send' | 'end'>;
  state: GbrainImportState;
  statePath: string;
  exportPrefix: string | null;
  /** Most pages handed to the worker in this run (each is one observer call). */
  limit: number;
  log: ImportLog;
  /** Defaults to the atomic state writer; injectable for tests. */
  writeState?: (path: string, state: GbrainImportState) => void;
}

export interface ImportRunResult {
  queued: number;
  skipped: number;
  errors: number;
  /** Pages with no body, or that gbrain returned without a whole body. Not sent. */
  empty: number;
  /** Pages `gbrain get` could not read. Not sent. */
  unreadable: number;
  /** Candidates this run did not reach (the limit, or a stop). */
  remaining: number;
  /** Why the run stopped early, when it did. */
  stopped?: string;
  state: GbrainImportState;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runImport(candidates: GbrainListedPage[], options: ImportRunOptions): Promise<ImportRunResult> {
  const writeState = options.writeState ?? writeImportState;
  let state = options.state;
  const result: Omit<ImportRunResult, 'state' | 'remaining'> = { queued: 0, skipped: 0, errors: 0, empty: 0, unreadable: 0 };
  let handed = 0;
  let reached = 0;
  try {
    for (const listed of candidates) {
      if (handed >= options.limit) break;
      reached += 1;
      let page: GbrainPage | null;
      try {
        page = await options.source.get(listed.slug, listed.sourceId);
      } catch (error) {
        if (error instanceof GbrainNotInstalledError) {
          result.stopped = error.message;
          reached -= 1;
          break;
        }
        result.unreadable += 1;
        options.log.warn(`Skipped ${listed.slug}: ${describe(error)}`);
        continue;
      }
      if (!page || isEmptyPage(page)) {
        result.empty += 1;
        options.log.info(`Skipped ${listed.slug}: ${page ? 'the page has no body' : 'gbrain returned no whole body for it'}.`);
        continue;
      }
      if (isOwnExportSlug(page.slug, options.exportPrefix)) {
        result.empty += 1;
        options.log.info(`Skipped ${listed.slug}: it resolves to ${page.slug}, a page Claude-Mem exported.`);
        continue;
      }
      let outcome: PageOutcome;
      try {
        handed += 1;
        outcome = await options.sink.send(page, listed);
      } catch (error) {
        if (error instanceof WorkerUnavailableError || error instanceof WorkerBusyError || error instanceof WorkerRefusedError) {
          result.stopped = error.message;
          reached -= 1;
          break;
        }
        throw error;
      }
      if (outcome.kind === 'queued') {
        result.queued += 1;
        state = recordQueuedPage(state, pageKey(listed), {
          updated: listed.updated,
          ...(page.revision !== undefined ? { revision: page.revision } : {}),
        });
        writeState(options.statePath, state);
      } else if (outcome.kind === 'skipped') {
        // Final: not recorded, so a later run the user starts may send it.
        result.skipped += 1;
        options.log.warn(`The worker skipped ${listed.slug} (${outcome.reason}).`);
      } else {
        result.errors += 1;
        options.log.warn(`Could not send ${listed.slug}: ${outcome.reason}`);
      }
    }
  } finally {
    await options.sink.end();
  }
  return { ...result, remaining: candidates.length - reached, state };
}

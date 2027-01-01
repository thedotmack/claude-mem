/**
 * `claude-mem gbrain import` — bring GBrain pages into Claude-Mem.
 *
 * Preview by default: lists the pages through the `gbrain` command and says
 * which are new or changed, with no worker calls and no inference spend.
 * `--apply` sends up to 50 of them (or `--limit N`, or `--all`) to the local
 * worker, one observation per page in the `gbrain` project, observed in the
 * gbrain mode. Search them with mem-search and project="gbrain".
 *
 * See docs/public/gbrain-import.mdx.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { normalizeGbrainBin, type GbrainRunner } from '../../services/integrations/GbrainExporter.js';
import {
  GbrainCommandError,
  GbrainNotInstalledError,
  GbrainSource,
  exportPrefixFromSetting,
} from '../../integrations/gbrain-import/gbrain-source.js';
import { planImport, runImport } from '../../integrations/gbrain-import/importer.js';
import { gbrainImportStatePath, readImportState } from '../../integrations/gbrain-import/state.js';
import { DEFAULT_PROJECT, GbrainWorkerSink, shortHash } from '../../integrations/gbrain-import/worker-sink.js';
import { WorkerUnavailableError, type GbrainListedPage, type ImportLog, type WorkerGet, type WorkerPost } from '../../integrations/gbrain-import/types.js';

/** Pages one `--apply` run sends unless --limit or --all says otherwise. */
export const DEFAULT_APPLY_LIMIT = 50;
const SAMPLE_SLUGS = 10;

export const GBRAIN_USAGE = `Usage:
  claude-mem gbrain import [--apply] [--limit N | --all] [--project NAME] [--type T] [--slug-prefix P]

  Reads your GBrain pages through the gbrain command and turns each new or
  changed page into a Claude-Mem observation in the "gbrain" project.

  (no --apply)      Preview: list pages and count what is new, changed and
                    unchanged. Sends nothing and makes no model calls.
  --apply           Send pages to the local worker. Each page is one observer call.
  --limit N         Send at most N pages in this run (default ${DEFAULT_APPLY_LIMIT}).
  --all             Send every new or changed page.
  --project NAME    Project to file the observations under (default "gbrain").
  --type T          Only pages of this GBrain type (gbrain list --type).
  --slug-prefix P   Only pages whose slug starts with P (gbrain list --slug-prefix).

  Pages under CLAUDE_MEM_GBRAIN_SLUG_PREFIX (default "claude-mem") are
  Claude-Mem's own exported observations and are never imported.
  Rerun to continue: pages already sent are skipped unless they changed.
  Then search with mem-search and project="gbrain".`;

export interface GbrainImportArgs {
  help: boolean;
  apply: boolean;
  /** Most pages to send in an --apply run; Infinity for --all. */
  limit: number;
  project: string;
  type?: string;
  slugPrefix?: string;
}

/** Parse `gbrain import` arguments. Throws an Error whose message is meant for the user. */
export function parseGbrainImportArgs(args: string[]): GbrainImportArgs {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      apply: { type: 'boolean' },
      all: { type: 'boolean' },
      limit: { type: 'string' },
      project: { type: 'string' },
      type: { type: 'string' },
      'slug-prefix': { type: 'string' },
    },
  });
  if (positionals.length > 0) throw new Error(`Unexpected argument: ${positionals[0]}`);
  if (values.limit !== undefined && values.all) throw new Error('Use --limit or --all, not both.');
  let limit = DEFAULT_APPLY_LIMIT;
  if (values.all) limit = Infinity;
  if (values.limit !== undefined) {
    const raw = values.limit.trim();
    limit = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer.');
  }
  const project = values.project === undefined ? DEFAULT_PROJECT : values.project.trim();
  if (!project) throw new Error('--project needs a name.');
  const type = values.type?.trim();
  if (values.type !== undefined && !type) throw new Error('--type needs a value.');
  const slugPrefix = values['slug-prefix']?.trim();
  if (values['slug-prefix'] !== undefined && !slugPrefix) throw new Error('--slug-prefix needs a value.');
  return {
    help: values.help === true,
    apply: values.apply === true,
    limit,
    project,
    ...(type ? { type } : {}),
    ...(slugPrefix ? { slugPrefix } : {}),
  };
}

export interface GbrainWorkerClient {
  post: WorkerPost;
  get: WorkerGet;
}

/** Test seams. Each defaults to the real thing. */
export interface GbrainCommandDeps {
  settings?: SettingsDefaults;
  run?: GbrainRunner;
  /** Called only for --apply with pages to send. */
  connectWorker?: () => Promise<GbrainWorkerClient>;
  statePath?: string;
  runId?: string;
  log?: ImportLog;
  out?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** A worker answered with an HTTP error status (harness-worker's message); anything else means it did not answer. */
function isHttpStatusError(error: unknown): boolean {
  return error instanceof Error && /^claude-mem \S+ returned \d+$/.test(error.message);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function connectLocalWorker(): Promise<GbrainWorkerClient> {
  const { createHarnessWorkerClient } = await import('../../integrations/harness-worker.js');
  const worker = createHarnessWorkerClient({ startIfNeeded: true });
  try {
    await worker.ready();
  } catch (error) {
    throw new WorkerUnavailableError(`The Claude-Mem worker is not reachable (${describe(error)}). Start it with: npx claude-mem start`);
  }
  // One attempt per call. A reply with an error status is that request's
  // answer; a transport failure or timeout means the worker did not answer.
  const call = async (send: () => Promise<Response>, route: string): Promise<unknown> => {
    let response: Response;
    try {
      response = await send();
    } catch (error) {
      if (isHttpStatusError(error)) throw error;
      throw new WorkerUnavailableError(`The Claude-Mem worker did not answer ${route} (${describe(error)}).`);
    }
    return response.json();
  };
  return {
    post: (route, body) => call(() => worker.post(route, body), route),
    get: route => call(() => worker.request(route), route),
  };
}

export async function runGbrainImport(args: string[], deps: GbrainCommandDeps = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const log: ImportLog = deps.log ?? { info: line => console.log(line), warn: line => console.warn(line) };
  let parsed: GbrainImportArgs;
  try {
    parsed = parseGbrainImportArgs(args);
  } catch (error) {
    console.error(describe(error));
    console.error(GBRAIN_USAGE);
    return 1;
  }
  if (parsed.help) {
    out(GBRAIN_USAGE);
    return 0;
  }

  const settings = deps.settings ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (isProjectExcluded(parsed.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    console.error(`Project "${parsed.project}" is excluded by CLAUDE_MEM_EXCLUDED_PROJECTS. Nothing was imported.`);
    return 1;
  }
  const bin = normalizeGbrainBin(settings.CLAUDE_MEM_GBRAIN_BIN);
  if (!bin) {
    console.error('CLAUDE_MEM_GBRAIN_BIN must be a command name like "gbrain" or an absolute path.');
    return 1;
  }
  const exportPrefix = exportPrefixFromSetting(settings.CLAUDE_MEM_GBRAIN_SLUG_PREFIX);
  const source = new GbrainSource({ bin, run: deps.run, log });

  let listed: GbrainListedPage[];
  try {
    listed = await source.listAll({ type: parsed.type, slugPrefix: parsed.slugPrefix });
  } catch (error) {
    if (error instanceof GbrainNotInstalledError || error instanceof GbrainCommandError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }

  const statePath = deps.statePath ?? gbrainImportStatePath(parsed.project);
  // A preview changes nothing on disk, not even a set-aside state file.
  const state = readImportState(statePath, log, { quarantine: parsed.apply });
  const plan = planImport(listed, state, exportPrefix);
  out(`${plan.listed} GBrain pages listed: ${plan.newPages} new, ${plan.changedPages} changed, ${plan.unchanged} unchanged, `
    + `${plan.ownExport} skipped as Claude-Mem's own export (${exportPrefix}/).`);
  if (plan.candidates.length > 0) {
    const sample = plan.candidates.slice(0, SAMPLE_SLUGS).map(page => `  ${page.slug}`);
    out(`Next pages to import${plan.candidates.length > SAMPLE_SLUGS ? ` (first ${SAMPLE_SLUGS} of ${plan.candidates.length})` : ''}:`);
    for (const line of sample) out(line);
  }

  const toSend = Math.min(plan.candidates.length, parsed.limit);
  if (!parsed.apply) {
    out(plan.candidates.length === 0
      ? 'Preview only. Nothing new to import.'
      : `Preview only: nothing was sent. --apply would send ${toSend} page${toSend === 1 ? '' : 's'} `
        + `(${Number.isFinite(parsed.limit) ? `at most ${parsed.limit} per run` : 'all of them'}); each page is one observer call.`);
    return 0;
  }
  if (plan.candidates.length === 0) {
    out('Nothing new to import.');
    return 0;
  }

  let worker: GbrainWorkerClient;
  try {
    worker = await (deps.connectWorker ?? connectLocalWorker)();
  } catch (error) {
    console.error(describe(error));
    return 1;
  }
  const sink = new GbrainWorkerSink({
    post: worker.post,
    get: worker.get,
    project: parsed.project,
    runId: deps.runId ?? shortHash(randomUUID(), 12),
    log,
    sleep: deps.sleep,
    now: deps.now,
  });
  out(`Sending ${toSend} page${toSend === 1 ? '' : 's'} to project "${parsed.project}"...`);
  const result = await runImport(plan.candidates, {
    source,
    sink,
    state,
    statePath,
    exportPrefix,
    limit: parsed.limit,
    log,
  });
  out(`${result.queued} queued for the observer, ${result.skipped} skipped by the worker, ${result.errors} failed, `
    + `${result.empty} empty, ${result.unreadable} unreadable.`);
  if (result.stopped) {
    console.error(`Stopped: ${result.stopped}`);
    if (result.remaining > 0) out(`${result.remaining} pages were not sent. Run the import again to continue.`);
    return 1;
  }
  if (result.remaining > 0) out(`${result.remaining} more pages to import. Run the import again to continue.`);
  if (result.queued > 0) out(`Search them with mem-search and project="${parsed.project}" once the observer has written them.`);
  const failed = result.errors + result.unreadable;
  if (failed > 0) {
    console.error(`${failed} page${failed === 1 ? ' was' : 's were'} not imported. Run the import again to send ${failed === 1 ? 'it' : 'them'}.`);
    return 1;
  }
  return 0;
}

export async function runGbrainCliCommand(action: string | undefined, args: string[], deps: GbrainCommandDeps = {}): Promise<number> {
  if (action === 'help' || action === '--help' || action === '-h') {
    (deps.out ?? console.log)(GBRAIN_USAGE);
    return 0;
  }
  if (action === 'import') return runGbrainImport(args, deps);
  console.error(action ? `Unknown gbrain subcommand: ${action}` : 'Missing gbrain subcommand.');
  console.error(GBRAIN_USAGE);
  return 1;
}

import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { relative, resolve } from 'node:path';
import { getProjectContextWithRoot } from '../../utils/project-name.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { previewCodexSessionStartNoticeReserve, resolveSessionStartProjects } from '../../cli/handlers/context.js';
import { hasDeprecatedCodexHooksFlag } from '../../services/integrations/CodexCliInstaller.js';
import { resolveRuntimeContext } from '../../services/hooks/runtime-selector.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { MAX_LISTING_OFFSET } from '../../shared/listing-offset-cap.js';
import { projectsQueryString } from '../../shared/project-list.js';
import type { readHarnessCaptureReceipt } from '../../services/sqlite/harness-capture-receipt.js';

// Limit the default receipt to a recent attempt without requiring its session ID.
const DEFAULT_LOOKBACK_MS = 15 * 60 * 1000;
// Keep a local worker receipt responsive when the worker is unavailable.
const RECEIPT_REQUEST_TIMEOUT_MS = 2500;

// Written by checkRecallReadiness on each read: capture pending → context pending → ready.
const RECALL_READINESS = {
  capturePending: 'capture-pending',
  contextPending: 'context-pending',
  ready: 'ready',
} as const;
type RecallReadiness = typeof RECALL_READINESS[keyof typeof RECALL_READINESS];

const RECALL_LABELS: Record<RecallReadiness, string> = {
  [RECALL_READINESS.capturePending]: 'Waiting for an observation containing the file and detail.',
  [RECALL_READINESS.contextPending]: 'Captured. Waiting for the file and detail to appear in startup context.',
  [RECALL_READINESS.ready]: 'Ready. Open a fresh Codex chat in this checkout to verify automatic recall.',
};

type Receipt = Omit<ReturnType<typeof readHarnessCaptureReceipt>, 'session'> & {
  session: { id: number | null; contentSessionId: string; startedAtEpoch: number | null } | null;
  pendingMessages: number | null;
  fileObservation?: {
    id: number;
    title: string | null;
    narrative: string | null;
    facts: string[];
  } | null;
  startupPreview?: typeof RECALL_READINESS.ready | 'detail-missing';
  recallReadiness?: RecallReadiness;
};
type ListingRow = {
  id: number;
  project: string;
  platform_source: string;
  content_session_id: string;
  created_at_epoch: number;
  files_modified?: string | string[] | null;
  title?: string | null;
  narrative?: string | null;
  facts?: string | string[] | null;
};

function stringList(value: string | string[] | null | undefined): string[] {
  try {
    const list: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

async function readCodexPage(route: string, key: 'items' | 'toolUses', scope: URLSearchParams): Promise<{ rows: ListingRow[]; hasMore: boolean }> {
  const response = await workerHttpRequest(`/api/${route}?${scope}`, { timeoutMs: RECEIPT_REQUEST_TIMEOUT_MS });
  if (!response.ok) throw new Error('The running worker does not support scoped Codex capture checks. Update the worker.');
  const body = await response.json() as Partial<Record<typeof key, ListingRow[]>> & { hasMore?: boolean };
  if (!Array.isArray(body[key])) throw new Error('The running worker returned an unexpected capture listing.');
  // Listings keep the stored unit, but both --since and capture receipts use milliseconds.
  for (const row of body[key]) {
    if (Number.isSafeInteger(row.created_at_epoch)) row.created_at_epoch = epochMs(row.created_at_epoch);
  }
  return { rows: body[key], hasMore: body.hasMore === true };
}

async function readCodexListing(route: string, key: 'items' | 'toolUses', scope: URLSearchParams): Promise<ListingRow[]> {
  return (await readCodexPage(route, key, scope)).rows;
}

async function readCodexFileObservation(project: string, since: number, session: string, file: string, fact: string, root: string): Promise<Receipt['fileObservation']> {
  // Batch evidence reads without fetching a full history while the observer is still writing.
  const pageSize = 50;
  const scope = new URLSearchParams({ project, platformSource: 'codex', contentSessionId: session, limit: String(pageSize) });
  const target = resolve(file);
  for (let offset = 0; offset <= MAX_LISTING_OFFSET; offset += pageSize) {
    scope.set('offset', String(offset));
    const { rows, hasMore } = await readCodexPage('observations', 'items', scope);
    const row = rows.find(row => row.project === project && row.platform_source === 'codex'
      && row.content_session_id === session && Number.isSafeInteger(row.id)
      && Number.isSafeInteger(row.created_at_epoch) && row.created_at_epoch >= since
      && stringList(row.files_modified).some(path => resolve(root, path) === target)
      && [row.title, row.narrative, ...stringList(row.facts)].some(text => text?.includes(fact)));
    if (row) return { id: row.id, title: row.title ?? null, narrative: row.narrative ?? null, facts: stringList(row.facts) };
    if (!hasMore || rows.length === 0 || rows.some(row => row.created_at_epoch < since)) break;
  }
  return null;
}

async function readCodexStartupPreview(checkoutProjects: string[], file: string, fact: string, root: string): Promise<Receipt['startupPreview']> {
  const settings = loadFromFileOnce();
  const cwd = process.cwd();
  const runtime = resolveRuntimeContext();
  if (runtime.runtime !== 'worker' || !shouldTrackProject(cwd)) return 'detail-missing';
  const { projects } = await resolveSessionStartProjects(settings, checkoutProjects, runtime.runtime);
  if (!projects.length) return 'detail-missing';
  const reserveChars = previewCodexSessionStartNoticeReserve(cwd, settings);
  const scope = new URLSearchParams({ cwd, reserveChars: String(reserveChars) });
  if (settings.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES !== 'true') scope.set('platformSource', 'codex');
  const response = await workerHttpRequest(`/api/context/inject?${projectsQueryString(projects)}&${scope}`, { timeoutMs: RECEIPT_REQUEST_TIMEOUT_MS });
  if (!response.ok) throw new Error(`The worker could not render the Codex startup preview (HTTP ${response.status}).`);
  const preview = await response.text();
  const target = resolve(cwd, file);
  const paths = [target, relative(root, target), relative(cwd, target)]
    .filter(Boolean).flatMap(path => [path, './' + path]).map(path => path.replaceAll('\\', '/'));
  const normalized = preview.replaceAll('\\', '/');
  const hasFile = paths.some(path => {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![\\w./-])' + escaped + '(?![\\w/-]|\\.[\\w])').test(normalized);
  });
  return hasFile && preview.includes(fact) ? RECALL_READINESS.ready : 'detail-missing';
}

/** During worker/CLI version skew, require explicit matching attribution from every listing. */
async function readCodexLegacyReceipt(project: string, since: number, contentSessionId?: string): Promise<Receipt> {
  const scope = new URLSearchParams({ project, platformSource: 'codex' });
  if (contentSessionId) scope.set('contentSessionId', contentSessionId);
  const matches = (row: ListingRow) => row.project === project && row.platform_source === 'codex'
    && typeof row.content_session_id === 'string' && row.content_session_id.length > 0
    && (!contentSessionId || row.content_session_id === contentSessionId)
    && Number.isSafeInteger(row.id) && Number.isSafeInteger(row.created_at_epoch) && row.created_at_epoch >= since;
  const prompt = (await readCodexListing('prompts', 'items', scope)).find(matches);
  if (!prompt) return { session: null, prompt: null, tool: null, observation: null, pendingMessages: null };

  contentSessionId = prompt.content_session_id;
  scope.set('contentSessionId', contentSessionId);
  const [tools, observations] = await Promise.all([
    readCodexListing('tool-uses', 'toolUses', scope),
    readCodexListing('observations', 'items', scope),
  ]);
  const evidence = (row?: ListingRow) => row ? { id: row.id, createdAtEpoch: row.created_at_epoch } : null;
  return {
    session: { id: null, contentSessionId, startedAtEpoch: null },
    prompt: evidence(prompt),
    tool: evidence(tools.find(matches)),
    observation: evidence(observations.find(matches)),
    pendingMessages: null,
  };
}

async function readCaptureReceipt(platformSource: string, project: string, query: URLSearchParams, session?: string): Promise<Receipt> {
  const response = await workerHttpRequest(`/api/connections/capture?${query}`, { timeoutMs: RECEIPT_REQUEST_TIMEOUT_MS });
  let receipt: Receipt;
  if (response.status === 404 && platformSource === 'codex') {
    receipt = await readCodexLegacyReceipt(project, Number(query.get('since')), session);
  } else {
    if (response.status === 404) throw new Error('The running worker does not support connection receipts. Update the worker.');
    if (!response.ok) throw new Error(`The worker could not read connection evidence (HTTP ${response.status}).`);
    receipt = await response.json() as Receipt;
  }
  return receipt;
}

async function checkRecallReadiness(observation: Receipt['fileObservation'], checkoutProjects: string[], file: string, fact: string, root: string): Promise<RecallReadiness> {
  if (!observation) return RECALL_READINESS.capturePending;
  const preview = await readCodexStartupPreview(checkoutProjects, file, fact, root);
  return preview === RECALL_READINESS.ready ? RECALL_READINESS.ready : RECALL_READINESS.contextPending;
}

export async function runConnectionCommand(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      since: { type: 'string' },
      session: { type: 'string' },
      file: { type: 'string' },
      fact: { type: 'string' },
      startup: { type: 'boolean' },
      wait: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const [platformSource] = positionals;
  const since = values.since ?? String(Date.now() - DEFAULT_LOOKBACK_MS);
  if (positionals.length !== 1 || !platformSource || !/^\d+$/.test(since) || !Number.isFinite(new Date(Number(since)).getTime())) {
    throw new Error('Usage: claude-mem connection <platform> [--project <name>] [--since <epoch-ms>] [--session <id>] [--json]');
  }
  if ((values.file !== undefined || values.fact !== undefined || values.startup)
    && (platformSource !== 'codex' || !values.session || !values.file || !values.fact || (!values.json && !values.startup))) {
    throw new Error('Use --file and --fact with codex and --session. Add --startup for recall readiness or --json for a capture receipt.');
  }
  // Bound interactive polling and leave longer validation to a later check.
  const waitSeconds = Number(values.wait ?? 0);
  if (values.wait !== undefined && (!values.startup || !/^[1-9]\d*$/.test(values.wait) || waitSeconds > 120)) {
    throw new Error('Use --wait <1–120 seconds> with --startup to wait for recall readiness.');
  }
  const { context, repoRoot } = getProjectContextWithRoot(process.cwd());
  const root = repoRoot ?? process.cwd();
  const project = values.project ?? context.primary;
  const query = new URLSearchParams({ platformSource, project, since });
  if (values.session) query.set('contentSessionId', values.session);
  let fileObservation: Receipt['fileObservation'];
  let recallReadiness: RecallReadiness | undefined;
  if (values.file && values.fact && values.session) {
    const deadline = performance.now() + waitSeconds * 1000;
    let previous: RecallReadiness | undefined;
    for (;;) {
      fileObservation = await readCodexFileObservation(project, Number(since), values.session, values.file, values.fact, root);
      if (!values.startup) break;

      recallReadiness = await checkRecallReadiness(fileObservation, context.allProjects, values.file, values.fact, root);
      if (!values.json && recallReadiness !== previous) {
        console.log(`Claude-Mem recall readiness — ${RECALL_LABELS[recallReadiness]}`);
        previous = recallReadiness;
      }
      if (recallReadiness === RECALL_READINESS.ready || waitSeconds === 0) break;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        if (!values.json) console.log('Claude-Mem recall readiness check timed out. You can run it again after the capture turn ends.');
        process.exitCode = 2;
        break;
      }
      // Avoid hammering the worker while the observer commits its next observation.
      await delay(Math.min(1000, remaining));
    }
  }
  const receipt = await readCaptureReceipt(platformSource, project, query, values.session);
  if (fileObservation !== undefined) receipt.fileObservation = fileObservation;
  if (recallReadiness) {
    receipt.recallReadiness = recallReadiness;
    receipt.startupPreview = recallReadiness === RECALL_READINESS.ready ? RECALL_READINESS.ready : 'detail-missing';
  }
  if (values.json) {
    console.log(JSON.stringify(receipt));
    return;
  }
  console.log(`Local capture for ${platformSource} in ${project} since ${new Date(Number(since)).toISOString()}`);
  console.log(receipt.session ? `Session: ${receipt.session.contentSessionId}` : 'Session: no matching session');
  for (const [label, evidence] of [
    ['Prompt', receipt.prompt], ['Tool event', receipt.tool], ['Stored observation', receipt.observation],
  ] as const) {
    console.log(`${label}: ${evidence ? `#${evidence.id} at ${new Date(evidence.createdAtEpoch).toISOString()}` : 'no record'}`);
  }
  if (receipt.pendingMessages != null) console.log(`Pending observer messages: ${receipt.pendingMessages}`);
  if (!values.startup) console.log('Verify automatic recall in a fresh host session with no search or file reads.');
  if (platformSource === 'codex' && hasDeprecatedCodexHooksFlag()) {
    console.log('Codex config uses the deprecated features.codex_hooks key. Migrate it to features.hooks.');
  }
}

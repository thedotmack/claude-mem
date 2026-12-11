import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { getProjectContext } from '../../utils/project-name.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { projectsQueryString } from '../../shared/project-list.js';
import type { readHarnessCaptureReceipt } from '../../services/sqlite/harness-capture-receipt.js';

const DEFAULT_LOOKBACK_MS = 15 * 60 * 1000;

type Receipt = Omit<ReturnType<typeof readHarnessCaptureReceipt>, 'session'> & {
  session: { id: number | null; contentSessionId: string; startedAtEpoch: number | null } | null;
  pendingMessages: number | null;
  fileObservation?: {
    id: number;
    title: string | null;
    narrative: string | null;
    facts: string[];
  } | null;
  startupPreview?: 'ready' | 'detail-missing';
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

async function readCodexListing(route: string, key: 'items' | 'toolUses', scope: URLSearchParams): Promise<ListingRow[]> {
  const response = await workerHttpRequest(`/api/${route}?${scope}`, { timeoutMs: 2500 });
  if (!response.ok) throw new Error('The running worker does not support scoped Codex capture checks. Update the worker.');
  const body = await response.json() as Partial<Record<typeof key, ListingRow[]>>;
  if (!Array.isArray(body[key])) throw new Error('The running worker returned an unexpected capture listing.');
  return body[key];
}

async function readCodexFileObservation(project: string, since: number, session: string, file: string, fact: string): Promise<Receipt['fileObservation']> {
  const scope = new URLSearchParams({ project, platformSource: 'codex', contentSessionId: session, limit: '50' });
  const target = resolve(file);
  const rows = await readCodexListing('observations', 'items', scope);
  const row = rows.find(row => row.project === project && row.platform_source === 'codex'
    && row.content_session_id === session && Number.isSafeInteger(row.id)
    && Number.isSafeInteger(row.created_at_epoch) && row.created_at_epoch >= since
    && stringList(row.files_modified).some(path => resolve(path) === target)
    && [row.title, row.narrative, ...stringList(row.facts)].some(text => text?.includes(fact)));
  return row ? { id: row.id, title: row.title ?? null, narrative: row.narrative ?? null, facts: stringList(row.facts) } : null;
}

async function readCodexStartupPreview(project: string, file: string, fact: string): Promise<Receipt['startupPreview']> {
  const scope = new URLSearchParams({ platformSource: 'codex', cwd: process.cwd() });
  const response = await workerHttpRequest(`/api/context/inject?${projectsQueryString([project])}&${scope}`, { timeoutMs: 2500 });
  if (!response.ok) throw new Error(`The worker could not render the Codex startup preview (HTTP ${response.status}).`);
  const preview = await response.text();
  return preview.includes(file) && preview.includes(fact) ? 'ready' : 'detail-missing';
}

/** During worker/CLI version skew, require explicit matching attribution from every listing. */
async function readCodexLegacyReceipt(project: string, since: number, contentSessionId?: string): Promise<Receipt> {
  const scope = new URLSearchParams({ project, platformSource: 'codex', limit: '10' });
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
      json: { type: 'boolean' },
    },
  });
  const [platformSource] = positionals;
  const since = values.since ?? String(Date.now() - DEFAULT_LOOKBACK_MS);
  if (positionals.length !== 1 || !platformSource || !/^\d+$/.test(since) || !Number.isFinite(new Date(Number(since)).getTime())) {
    throw new Error('Usage: claude-mem connection <platform> [--project <name>] [--since <epoch-ms>] [--session <id>] [--json]');
  }
  if ((values.file !== undefined || values.fact !== undefined || values.startup)
    && (platformSource !== 'codex' || !values.session || !values.file || !values.fact || !values.json)) {
    throw new Error('Use --file and --fact with codex, --session and --json to verify a specific edit and its observed detail.');
  }
  const project = values.project ?? getProjectContext(process.cwd()).primary;
  const query = new URLSearchParams({ platformSource, project, since });
  if (values.session) query.set('contentSessionId', values.session);
  const response = await workerHttpRequest(`/api/connections/capture?${query}`, { timeoutMs: 2500 });
  let receipt: Receipt;
  if (response.status === 404 && platformSource === 'codex') {
    receipt = await readCodexLegacyReceipt(project, Number(since), values.session);
  } else {
    if (response.status === 404) throw new Error('The running worker does not support connection receipts. Update the worker.');
    if (!response.ok) throw new Error(`The worker could not read connection evidence (HTTP ${response.status}).`);
    receipt = await response.json() as Receipt;
  }
  if (values.file && values.fact && values.session) {
    receipt.fileObservation = await readCodexFileObservation(project, Number(since), values.session, values.file, values.fact);
    if (values.startup) {
      receipt.startupPreview = receipt.fileObservation
        ? await readCodexStartupPreview(project, values.file, values.fact)
        : 'detail-missing';
    }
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
  console.log('Verify automatic recall in a fresh host session with no search or file reads.');
}

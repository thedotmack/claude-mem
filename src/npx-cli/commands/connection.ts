import { parseArgs } from 'node:util';
import { getProjectContext } from '../../utils/project-name.js';
import { hasDeprecatedCodexHooksFlag } from '../../services/integrations/CodexCliInstaller.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import type { readHarnessCaptureReceipt } from '../../services/sqlite/harness-capture-receipt.js';

// Limit the default receipt to a recent attempt without requiring its session ID.
const DEFAULT_LOOKBACK_MS = 15 * 60 * 1000;
// Keep a local worker receipt responsive when the worker is unavailable.
const RECEIPT_REQUEST_TIMEOUT_MS = 2500;

export async function runConnectionCommand(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      since: { type: 'string' },
      session: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const [platformSource] = positionals;
  const since = values.since ?? String(Date.now() - DEFAULT_LOOKBACK_MS);
  if (positionals.length !== 1 || !platformSource || !/^\d+$/.test(since) || !Number.isFinite(new Date(Number(since)).getTime())) {
    throw new Error('Usage: claude-mem connection <platform> [--project <name>] [--since <epoch-ms>] [--session <id>] [--json]');
  }
  const project = values.project ?? getProjectContext(process.cwd()).primary;
  const query = new URLSearchParams({ platformSource, project, since });
  if (values.session) query.set('contentSessionId', values.session);
  const response = await workerHttpRequest(`/api/connections/capture?${query}`, { timeoutMs: RECEIPT_REQUEST_TIMEOUT_MS });
  if (response.status === 404) throw new Error('The running worker does not support connection receipts. Update the worker.');
  if (!response.ok) throw new Error(`The worker could not read connection evidence (HTTP ${response.status}).`);

  const receipt = await response.json() as ReturnType<typeof readHarnessCaptureReceipt> & { pendingMessages: number | null };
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
  if (platformSource === 'codex' && !values.json && hasDeprecatedCodexHooksFlag()) {
    console.log('Codex config uses the deprecated features.codex_hooks key. Migrate it to features.hooks.');
  }
}

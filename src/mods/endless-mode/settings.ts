/**
 * Settings for the Endless Mode mod (settings-file.ts says how a mod reads
 * them), and where it finds claude-mem's worker.
 */
import type { ClaudeCodeVersion } from '../claude-code-version.js';
import { documentValue, settingValue, type SettingsSources } from '../settings-file.js';

/**
 * The first Claude Code that keeps a fold through `--resume`: before it, the
 * messages a compaction hook had removed came back (its changelog, 2.1.347).
 */
export const ENDLESS_MODE_MINIMUM_VERSION: ClaudeCodeVersion = [2, 1, 347];

/** The header the worker reads its local API token from: LOCAL_API_TOKEN_HEADER in shared/local-api-token.ts, which imports Node. */
export const WORKER_TOKEN_HEADER = 'x-claude-mem-token';

/** Worker hosts that 127.0.0.1 reaches; '' is the default. */
const HOSTS_ON_THIS_COMPUTER = new Set(['', '127.0.0.1', 'localhost', '0.0.0.0']);

/** A base URL of the Wire Gateway: `/r/<route>`, or `/k/<key>/r/<route>` on a shared one. */
const WIRE_GATEWAY_BASE_URL = /^https?:\/\/[^/]+(?:\/k\/[^/]+)?\/r\//i;

export type EndlessModeSettingsSources = SettingsSources<
  | 'CLAUDE_MEM_ENDLESS_MODE_ENABLED'
  | 'CLAUDE_MEM_WORKER_URL'
  | 'CLAUDE_MEM_WORKER_HOST'
  | 'CLAUDE_MEM_WORKER_PORT'
  | 'ANTHROPIC_BASE_URL'
> & {
  /** `<data dir>/worker.pid` as text: the running worker's own record of its port. Null when there is none. */
  workerPidFile: string | null;
};

/** How to reach the worker on this computer. */
export interface LocalWorker {
  port: number;
  headers: Record<string, string>;
}

/**
 * CLAUDE_MEM_ENDLESS_MODE_ENABLED: opt-in, so only an explicit 'true' turns it
 * on. Claude Code connected to the Wire Gateway has the gateway's own Endless
 * Mode, and only one of the two may fold a conversation, so there it is off.
 */
export function isEndlessModeEnabled({ env, document }: Pick<EndlessModeSettingsSources, 'env' | 'document'>): boolean {
  return String(settingValue({ env, document }, 'CLAUDE_MEM_ENDLESS_MODE_ENABLED') ?? 'false').trim().toLowerCase() === 'true'
    && !WIRE_GATEWAY_BASE_URL.test(env.ANTHROPIC_BASE_URL ?? '');
}

/** The port the running worker recorded; undefined when the file does not say. */
function recordedWorkerPort(workerPidFile: string | null): string | undefined {
  if (!workerPidFile) return undefined;
  try {
    const port = (JSON.parse(workerPidFile) as { port?: unknown } | null)?.port;
    return typeof port === 'number' ? String(port) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This computer's worker, or null when settings name one elsewhere or no port
 * is known. A worker elsewhere is left alone: Endless Mode asks after every
 * turn, and the local API token must not leave this computer.
 */
export function localWorker(sources: EndlessModeSettingsSources): LocalWorker | null {
  if ((settingValue(sources, 'CLAUDE_MEM_WORKER_URL') ?? '').trim() !== '') return null;
  if (!HOSTS_ON_THIS_COMPUTER.has((settingValue(sources, 'CLAUDE_MEM_WORKER_HOST') ?? '').trim().toLowerCase())) return null;
  const port = Number(settingValue(sources, 'CLAUDE_MEM_WORKER_PORT') ?? recordedWorkerPort(sources.workerPidFile) ?? '');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  // The token comes from settings.json alone, the way the worker reads it.
  const token = sources.document ? (documentValue(sources.document, 'CLAUDE_MEM_LOCAL_API_TOKEN') ?? '').trim() : '';
  return { port, headers: token ? { [WORKER_TOKEN_HEADER]: token } : {} };
}

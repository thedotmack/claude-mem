import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { writeTextFileAtomic } from '../shared/atomic-json.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { isPrivatePrompt } from '../shared/deliverables-transcript.js';
import { resolveRuntimeContext } from '../services/hooks/runtime-selector.js';
import { serverScope, workerLibraryScope } from './spool-hook-event.js';
import type { NormalizedHookInput } from './types.js';

const identified = new Set(['devin', 'muse-code', 'mcode', 'zcode', 'cursor']);
export const hasIdentifiedLibraryTurn = (platform?: string) => identified.has(platform ?? '');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const turnScope = (input: NormalizedHookInput) => digest([input.cwd, input.agentId, input.turnId]);
export function libraryNativePromptId(input: NormalizedHookInput): string | undefined {
  return hasIdentifiedLibraryTurn(input.platform) && input.turnId ? 'hook-turn:' + turnScope(input) : undefined;
}
const childScope = (input: NormalizedHookInput) => digest([input.cwd, input.agentId]);
const marker = (input: NormalizedHookInput) => join(resolveDataDir(), 'state', 'library-requests',
  digest([input.platform, input.sessionId]));

export function libraryReceiverScope(): string {
  const runtime = resolveRuntimeContext();
  return runtime.runtime === 'server' ? 'server:' + serverScope(runtime) : 'worker:' + workerLibraryScope();
}

interface Receipt {
  token: string;
  scope: string;
  receiver: string;
  promptDigest?: string;
}
interface Event { at?: number; child?: string; closed?: boolean }

// The header is atomically replaced at EVERY submit. Reading and appending on
// the same descriptor keeps late acknowledgements and stops on the old inode.
// A request holds only opaque identities and times, never prompts or outputs.
function withReceipt<T>(input: NormalizedHookInput, action: (header: Receipt, events: Event[], append: (event: Event) => void) => T): T | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(marker(input), constants.O_RDWR | constants.O_APPEND);
    if (fstatSync(fd).size > 256 * 1024) return;
    const rows = readFileSync(fd, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    const [header, ...events] = rows;
    if (!header?.token || header.receiver !== libraryReceiverScope()) return;
    return action(header, events, event => writeSync(fd!, JSON.stringify(event) + '\n'));
  } catch { /* A missing, torn, or unreadable grant authorizes nothing. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function beginLibraryTurn(input: NormalizedHookInput): ((at: number) => void) | undefined {
  const claudeParent = input.platform === 'claude-code' && !input.agentId;
  const transcriptHost = input.platform === 'kimi' || input.platform === 'gemini';
  if ((!hasIdentifiedLibraryTurn(input.platform) && !claudeParent && !transcriptHost) || !input.sessionId) return;
  try {
    const token = randomUUID();
    const header: Receipt = {token, scope:turnScope(input), receiver:libraryReceiverScope(),
      ...(transcriptHost && input.prompt?.trim() && !isPrivatePrompt(input.prompt) ? {promptDigest:digest(input.prompt.trim())} : {})};
    writeTextFileAtomic(marker(input), JSON.stringify(header) + '\n', {mode:0o600});
    if (!input.turnId && !claudeParent && !transcriptHost) return;
    return at => {
      withReceipt(input, (current, events, append) => {
        if (current.token === token && events.length === 0 && Number.isSafeInteger(at) && at > 0) append({at});
      });
    };
  } catch { /* Starting a Library grant cannot interrupt a prompt. */ }
}

export function currentLibraryRequest(input: NormalizedHookInput): number | undefined {
  if (!hasIdentifiedLibraryTurn(input.platform) || !input.turnId) return;
  return withReceipt(input, (header, events) =>
    header.scope === turnScope(input) && !events.some(event => event.closed) ? events[0]?.at : undefined);
}

/** These hosts put call ids and the user message in the original transcript.
 * The message must match the acknowledged submit and the call must follow it. */
export function transcriptLibraryRequest(input: NormalizedHookInput, prompt: string): number | undefined {
  if (!prompt.trim() || isPrivatePrompt(prompt)) return;
  return withReceipt(input, (header, events) => header.promptDigest === digest(prompt.trim()) &&
    header.scope === turnScope(input) ? events[0]?.at : undefined);
}

export function closeLibraryTurn(input: NormalizedHookInput): void {
  if (!hasIdentifiedLibraryTurn(input.platform) || !input.turnId) return;
  withReceipt(input, (header, events, append) => {
    if (header.scope === turnScope(input) && !events.some(event => event.closed)) append({closed:true});
  });
}

/** Record an already acknowledged host submit. */
export function noteLibraryTurn(input: NormalizedHookInput, prompt: string, at = Date.now()) {
  const confirm = beginLibraryTurn({...input, prompt});
  if (prompt.trim() && !isPrivatePrompt(prompt)) confirm?.(at);
}

/** Claude's synchronous SubagentStart binds a child to the live parent's
 * acknowledged request. A resumed agent gets a new interval inside that turn. */
export function noteSubagentStart(input: NormalizedHookInput) {
  if (input.platform !== 'claude-code' || !input.agentId || input.hookEventName !== 'SubagentStart') return;
  withReceipt(input, (header, events, append) => {
    if (header.scope === turnScope({...input, agentId:undefined}) && events[0]?.at) {
      append({child:childScope(input), at:Date.now()});
    }
  });
}

export function subagentRequest(input: NormalizedHookInput) {
  if (input.platform !== 'claude-code' || !input.agentId) return;
  return withReceipt(input, (header, events) => {
    if (header.scope !== turnScope({...input, agentId:undefined})) return;
    const at = events[0]?.at;
    const child = childScope(input);
    const launchedAt = events.reverse().find(event => event.child === child)?.at;
    if (at && launchedAt && launchedAt >= at) return {at, launchedAt};
  });
}

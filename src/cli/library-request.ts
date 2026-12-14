import { nativeSubmitBoundary } from './native-stop-log.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { writeTextFileAtomic } from '../shared/atomic-json.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { isPrivatePrompt } from '../shared/deliverables-transcript.js';
import { privateInspectionText } from '../services/work-view/inspection-privacy.js';
import { resolveRuntimeContext } from '../services/hooks/runtime-selector.js';
import { serverScope, workerLibraryScope } from './spool-hook-event.js';
import type { NormalizedHookInput, ServerLibraryGrant } from './types.js';

const identified = new Set(['devin', 'muse-code', 'mcode', 'zcode', 'cursor', 'windsurf']);
export const hasIdentifiedLibraryTurn = (platform?: string) => identified.has(platform ?? '');
export function isInspectionSubmit(input: NormalizedHookInput): boolean {
  if (!input.sessionId || !input.cwd || input.agentId || input.agentType || !input.prompt?.trim()
      || privateInspectionText([input.prompt])) return false;
  if (input.platform === 'windsurf') return input.hookEventName === 'pre_user_prompt' && !!input.turnId && !!input.eventOccurredAtEpochMs;
  return (input.platform === 'kiro' || input.platform === 'atomcode') && input.hookEventName === 'UserPromptSubmit';
}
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
  originalLength?: number;
  originalDigest?: string;
}
interface Event { at?: number; child?: string; closed?: boolean; nativeId?: string; boundary?: string; serverGrant?:ServerLibraryGrant }
export type ConfirmLibraryTurn = (at:number,nativeId?:string,serverGrant?:ServerLibraryGrant) => void;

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

export function beginLibraryTurn(input: NormalizedHookInput): ConfirmLibraryTurn | undefined {
  const claudeParent = input.platform === 'claude-code' && !input.agentId;
  const transcriptHost = ['kimi', 'gemini', 'kiro', 'atomcode'].includes(input.platform ?? '');
  if ((!hasIdentifiedLibraryTurn(input.platform) && !claudeParent && !transcriptHost) || !input.sessionId) return;
  try {
    const token = randomUUID();
    const publicPrompt = input.prompt?.trim() && !isPrivatePrompt(input.prompt) &&
      (!['kiro','atomcode'].includes(input.platform ?? '') || isInspectionSubmit(input));
    const stopHost = input.platform === 'kiro' || input.platform === 'atomcode';
    const previous = stopHost ? withReceipt(input,(receipt,events) => ({
      digest:receipt.originalDigest, boundary:events[0]?.boundary, closed:events.some(event => event.closed),
    })) : undefined;
    const header: Receipt = {token, scope:turnScope(input), receiver:libraryReceiverScope(),
      ...(stopHost && publicPrompt && {originalLength:input.prompt!.length,originalDigest:digest(input.prompt!)}),
      ...(transcriptHost && publicPrompt ? {promptDigest:digest(input.prompt!.trim())} : {})};
    writeTextFileAtomic(marker(input), JSON.stringify(header) + '\n', {mode:0o600});
    if ((!input.turnId && !claudeParent && !transcriptHost) || (['kiro','windsurf','atomcode'].includes(input.platform ?? '') && !isInspectionSubmit(input))) return;
    const boundary = stopHost ? nativeSubmitBoundary(input) : undefined;
    // Two submits cannot use the same native start. If the earlier equal ask
    // is still open without a bound start, a pre-existing user could belong
    // to either. Only a subsequently committed user can decide that case.
    if (boundary && previous && (previous.boundary === boundary || (!previous.closed &&
        !previous.boundary && previous.digest === header.originalDigest))) return;
    return (at, nativeId, serverGrant) => {
      withReceipt(input, (current, events, append) => {
        if (current.token === token && events.length === 0 && Number.isSafeInteger(at) && at > 0 &&
            (!serverGrant || (serverGrant.receiver === current.receiver && serverGrant.at === at))) append({at, nativeId, boundary, serverGrant});
      });
    };
  } catch { /* Starting a Library grant cannot interrupt a prompt. */ }
}

// Local inspection proves the registering producer held the acknowledged
// submit receipt. A guessed timestamp alone cannot create an inspection.
export function inspectionBinding(input: NormalizedHookInput, at?: number): string | undefined {
  if (!['kiro','atomcode','windsurf'].includes(input.platform ?? '')) return;
  return withReceipt(input,(header,events) => header.scope === turnScope(input)
    && (at === undefined ? events.length === 0 && isInspectionSubmit(input) : events[0]?.at === at)
    ? digest(header.token) : undefined);
}

/** A Claude final answer names its original native human turn. Only the
 * acknowledgement for that same submit can bind it to the server's turn. */
export function acknowledgedNativeServerGrant(input: NormalizedHookInput, nativeId: string): ServerLibraryGrant | undefined {
  if (input.platform !== 'claude-code' || input.agentId) return;
  return withReceipt(input, (header, events) => header.scope === turnScope(input) &&
    events[0]?.nativeId === nativeId && !events.some(event => event.closed) ? events[0].serverGrant : undefined);
}

function captureBinding(event?:Event) {
  return event?.at ? {requestStartedAtEpoch:event.at,serverLibraryGrant:event.serverGrant} : undefined;
}

export function currentLibraryRequest(input: NormalizedHookInput) {
  if (!hasIdentifiedLibraryTurn(input.platform) || !input.turnId) return;
  if (input.platform === 'windsurf' && (input.agentId || input.agentType)) return;
  return withReceipt(input, (header, events) =>
    header.scope === turnScope(input) && !events.some(event => event.closed) ? captureBinding(events[0]) : undefined);
}

/** Reading a host log is useful only after a public submit received a local or
 * server receipt. A private, unacknowledged, or already consumed submit skips IO. */
export interface NativeStopRequest {
  token: string;
  at: number;
  boundary?: string;
  originalLength: number;
  originalDigest: string;
}

export function openTranscriptRequest(input: NormalizedHookInput): NativeStopRequest | undefined {
  return withReceipt(input, (header, events) => {
    const at=events[0]?.at;
    if (at && header.originalDigest && header.originalLength && header.scope === turnScope(input)
        && !events.some(event => event.closed)) return {token:header.token,at,boundary:events[0]?.boundary,
          originalLength:header.originalLength,originalDigest:header.originalDigest};
  });
}

/** AtomCode appends additionalContext after the original, unmodified string.
 * Match only the exact length and digest from the synchronous submit. A prefix
 * match can authorize this host transformation only on its native TurnStart. */
export function matchesStopPrompt(request: NativeStopRequest, text: unknown, allowHookContext=false): boolean {
  if (typeof text !== 'string' || privateInspectionText([text])) return false;
  const original=text.slice(0,request.originalLength);
  const suffix=text.slice(request.originalLength);
  return digest(original)===request.originalDigest &&
    (!suffix || (allowHookContext && !!request.boundary && suffix.startsWith('\n\n') && suffix.length>2));
}

export function finishTranscriptRequest(input: NormalizedHookInput, request: NativeStopRequest, terminal: boolean): NormalizedHookInput['nativeStopReceipt'] {
  return withReceipt(input, (header, events, append) => {
    if (header.token !== request.token || header.scope !== turnScope(input) ||
        events[0]?.at !== request.at || events.some(event => event.closed)) return;
    if (terminal) append({closed:true});
    return { receiver:header.receiver, inspectionBinding:digest(header.token), serverGrant:events[0].serverGrant };
  });
}

/** These hosts put call ids and the user message in the original transcript.
 * The message must match the acknowledged submit and the call must follow it. */
export function transcriptLibraryRequest(input: NormalizedHookInput, prompt: string) {
  if (!prompt.trim() || isPrivatePrompt(prompt)) return;
  return withReceipt(input, (header, events) => header.promptDigest === digest(prompt.trim()) &&
    header.scope === turnScope(input) ? captureBinding(events[0]) : undefined);
}

export function closeLibraryTurn(input: NormalizedHookInput): void {
  if (!hasIdentifiedLibraryTurn(input.platform) || !input.turnId) return;
  if (input.platform === 'windsurf' && (input.agentId || input.agentType)) return;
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
    const serverGrant = events[0]?.serverGrant;
    const launchedAt = events.reverse().find(event => event.child === child)?.at;
    if (at && launchedAt && launchedAt >= at) return {at, launchedAt, ...(serverGrant && {serverGrant})};
  });
}

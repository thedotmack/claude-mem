import { workerHttpRequest, getWorkerHost } from '../shared/worker-utils.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { remoteHookSpoolReceipt, type HookSpoolEntry } from '../shared/hook-spool.js';
import { remoteHookSpoolToken, usesRemoteHookSpool, REMOTE_SPOOL_PROTOCOL_VERSION } from '../shared/hook-spool-remote.js';
import { logger } from '../utils/logger.js';
import { HOOK_TIMEOUTS } from '../shared/hook-constants.js';
import { deliverLiveObserverHandoff, LIVE_OBSERVER_HANDOFF_TIMEOUT_MS, LiveObserverHandoffRejectedError } from '../shared/live-observer-handoff.js';
import { deferLiveToOutbox, queueRemoteLiveObserverRetry } from './remote-live-observer-outbox.js';

/**
 * One live handoff attempt. A local worker keeps no disk outbox, background
 * child, or delivery retry. A remote client's failed attempt is queued in the
 * retry outbox for `upload-spool` to replay while the event is still fresh.
 */
export { LIVE_OBSERVER_HANDOFF_TIMEOUT_MS };
const handoffs = new Set<Promise<void>>();

/**
 * CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS as a whole number of milliseconds, else the 250 ms default. The hook waits for
 * the handoff before it exits. Codex PostToolUse additionally clamps it to the remaining host budget.
 * The ceiling is HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX (14000), the same one CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS
 * has: it keeps a process-exit margin under Claude Code's 15 s hook timeout.
 * A larger value is cut to it, with a warning, instead of holding the hook past that timeout.
 */
export function parseHandoffTimeoutMs(raw: string | undefined): number {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text) || Number(text) <= 0) return LIVE_OBSERVER_HANDOFF_TIMEOUT_MS;
  const parsed = Number(text);
  if (parsed > HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX) {
    logger.warn('HOOK', 'CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS is above its maximum; using the maximum', {
      value: parsed, maximum: HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX,
    });
    return HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX;
  }
  return parsed;
}

export function sendLiveObserverEvent(entry: HookSpoolEntry, deadlineAt?: number): string {
  const receipt = remoteHookSpoolReceipt(entry);
  // If earlier live events are already waiting in the retry outbox, this event
  // must go behind them so the worker sees observations before their summary.
  if (deferLiveToOutbox(entry)) return receipt;
  const handoff = deliver(entry, deadlineAt).catch((error: unknown) => {
    // A remote client retries a failed handoff from its spool: the worker's
    // ingest route dedupes the receipt, so an ambiguous attempt is safe to
    // resend. A refusal (4xx/5xx) is the worker's answer, not an outage, and is
    // never queued. A local worker keeps the single-attempt contract: an
    // ambiguous handoff is never resent, the worker may already have it.
    if (!(error instanceof LiveObserverHandoffRejectedError) && queueRemoteLiveObserverRetry(entry)) {
      logger.warn('HOOK', 'Live observer handoff unavailable; queued event for remote retry', { kind: entry.kind });
      return;
    }
    logger.warn('HOOK', 'Live observer handoff unavailable; skipped event', { kind: entry.kind });
  });
  handoffs.add(handoff);
  void handoff.finally(() => handoffs.delete(handoff));
  return receipt;
}

export async function settleLiveObserverEvents(): Promise<void> {
  await Promise.all([...handoffs]);
}

async function deliver(entry: HookSpoolEntry, deadlineAt?: number): Promise<void> {
  const settings = loadFromFileOnce();
  const handoffTimeoutMs = parseHandoffTimeoutMs(
    process.env.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS ?? settings.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS,
  );
  let path: string;
  let body: unknown;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL)) {
    const token = remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN);
    if (!token) return;
    path = '/api/spool/ingest';
    headers.Authorization = `Bearer ${token}`;
    body = { protocolVersion: REMOTE_SPOOL_PROTOCOL_VERSION, entry };
  } else if (entry.kind === 'observation' || entry.kind === 'file_edit') {
    path = '/api/sessions/observations';
    // The route reads only the snake_case tool fields. Sending the camelCase
    // copies too would double a large result past the worker's 5mb JSON cap.
    const { toolName, nativeToolName, toolInput, toolResponse, ...rest } = entry.payload;
    body = { ...rest, tool_name: toolName, native_tool_name: nativeToolName, tool_input: toolInput, tool_response: toolResponse,
      enqueuedAtEpochMs: entry.enqueuedAtEpochMs };
  } else if (entry.kind === 'summarize') {
    path = '/api/sessions/summarize';
    const { lastAssistantMessage, ...rest } = entry.payload;
    body = { ...rest, last_assistant_message: lastAssistantMessage,
      enqueuedAtEpochMs: entry.enqueuedAtEpochMs };
  } else {
    throw new Error(`Not a live observer event: ${entry.kind}`);
  }
  const serialized = JSON.stringify(body);
  const budget = deadlineAt === undefined ? handoffTimeoutMs : Math.min(handoffTimeoutMs, deadlineAt - Date.now());
  // Never pass zero (unlimited) to the transport or send a late fallback.
  if (budget <= 0) throw new Error('Hook deadline expired before live handoff');
  await deliverLiveObserverHandoff(timeoutMs => workerHttpRequest(path, { method: 'POST', headers,
    body: serialized, timeoutMs, idleTimeoutMs: timeoutMs }), budget);
}

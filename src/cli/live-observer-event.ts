import { workerHttpRequest, getWorkerHost } from '../shared/worker-utils.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { remoteHookSpoolReceipt, type HookSpoolEntry } from '../shared/hook-spool.js';
import { remoteHookSpoolToken, usesRemoteHookSpool, REMOTE_SPOOL_PROTOCOL_VERSION } from '../shared/hook-spool-remote.js';
import { logger } from '../utils/logger.js';
import { HOOK_TIMEOUTS } from '../shared/hook-constants.js';
import { deliverLiveObserverHandoff, LIVE_OBSERVER_HANDOFF_TIMEOUT_MS } from '../shared/live-observer-handoff.js';
import { recordSkippedHandoffLoss } from '../shared/observer-loss.js';

/** One live handoff, no disk outbox, background child, or delivery retry. */
export { LIVE_OBSERVER_HANDOFF_TIMEOUT_MS };
const handoffs = new Set<Promise<void>>();

/**
 * CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS as a whole number of milliseconds, else the platform
 * default (250 ms on POSIX, 1000 ms on Windows). The hook waits for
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

// Only bounded categories reach logs. Transport messages may contain private
// URLs, tokens or request text, so never attach the error or arbitrary fields.
function handoffFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const status = /^Live observer handoff returned ([1-5]\d{2})$/.exec(error.message);
  if (status) return 'http_' + status[1];
  if (error.message === 'Hook deadline expired before live handoff') return 'before_dispatch';
  if (/timeout|timed out|abort|deadline/i.test(error.name + ' ' + error.message)) return 'timeout';
  if (/ECONNREFUSED|connection refused/i.test(error.message)) return 'refused';
  if (/ECONNRESET|socket|connection (?:closed|reset)/i.test(error.message)) return 'connection';
  return 'unknown';
}

export function sendLiveObserverEvent(entry: HookSpoolEntry, deadlineAt?: number): string {
  const receipt = remoteHookSpoolReceipt(entry);
  // Counting a skip must fit inside the time the hook already gave the
  // handoff: the host deadline when there is one, else the default window.
  const countBy = deadlineAt ?? Date.now() + LIVE_OBSERVER_HANDOFF_TIMEOUT_MS;
  const startedAt = Date.now();
  const handoff = deliver(entry, deadlineAt).catch((error: unknown) => {
    // An ambiguous handoff is never resent: the worker may already have it.
    // Count the skip where observer-loss.json records the worker-side losses
    // so an outage is visible without reading hook logs.
    logger.warn('HOOK', 'Live observer handoff unavailable; skipped event', {
      kind: entry.kind, failure: handoffFailure(error), elapsedMs: Math.max(0, Date.now() - startedAt),
    });
    recordSkippedHandoffLoss(Date.now(), undefined, Math.max(0, countBy - Date.now()));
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
  if (usesRemoteHookSpool(getWorkerHost(), settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT, settings.CLAUDE_MEM_WORKER_URL, settings.CLAUDE_MEM_WORKER_INGEST_TOKEN)) {
    const token = remoteHookSpoolToken(settings.CLAUDE_MEM_WORKER_INGEST_TOKEN);
    if (!token) throw new Error('Remote hook handoff has no ingest token');
    path = '/api/spool/ingest';
    headers.Authorization = `Bearer ${token}`;
    body = { protocolVersion: REMOTE_SPOOL_PROTOCOL_VERSION, entry };
  } else if (entry.kind === 'observation' || entry.kind === 'file_edit') {
    path = '/api/sessions/observations';
    // The route reads only the snake_case tool fields. Sending the camelCase
    // copies too would double a large result past the worker's 5mb JSON cap.
    const { toolName, nativeToolName, mcpToolName, toolInput, toolResponse, ...rest } = entry.payload;
    body = { ...rest, tool_name: toolName, native_tool_name: nativeToolName, mcp_tool_name: mcpToolName, tool_input: toolInput, tool_response: toolResponse,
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

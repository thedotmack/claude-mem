// Per-thread "timeline pending" marker for Codex compactions.
//
// A Codex compaction replaces the thread's history, and the memory timeline
// claude-mem injected leaves with it. The PostCompact hook cannot emit
// additionalContext, so it only marks the thread here, and the timeline comes
// back through whichever context-capable hook reaches the thread first:
//   - SessionStart (source "compact"): Codex dispatches it to the root thread
//     after a compaction. The context hook re-injects the timeline and clears
//     the marker.
//   - PostToolUse: Codex never sends SessionStart to a subagent thread, so the
//     thread's next successful read takes the marker and returns the timeline as
//     additionalContext. A root thread whose SessionStart never reached
//     claude-mem gets it back the same way.
//
// Codex sends the root's session_id on every thread of an agent tree and names
// a subagent thread by agent_id (its own thread id), so a thread is the pair.
//
// Fail-open: a marker that cannot be read or removed means no re-injection, so a
// stuck marker can never repeat the timeline on every tool call.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionMarkerPath } from './session-marker-files.js';
import { CODEX_POST_TOOL_USE_HOOK_TIMEOUT_MS } from '../cli/hook-deadline.js';

// Only a fresh compaction can cause another read. Failed reads never refresh
// this timestamp, schedule retries or store any observer input.
// Why 2 minutes: Codex sends SessionStart(compact) in the same turn as
// PostCompact, and a compacted subagent's next tool call follows in that turn
// too. A marker older than that belongs to a thread that ended or was
// interrupted, and re-injecting a whole timeline into some later turn would
// spend context tokens nobody asked for. Not measured; it is a freshness bound.
export const PENDING_TIMELINE_TTL_MS = 2 * 60_000;

// A hook holds a claim only from "context ready" to stdout delivery, inside
// one process. PostToolUse is killed at its hook timeout, so a claim older
// than that belongs to a hook that died before releasing it.
const STALE_TIMELINE_CLAIM_MS = CODEX_POST_TOOL_USE_HOOK_TIMEOUT_MS;

function reserve(claim: string): boolean {
  try {
    writeFileSync(claim, '', { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  // Without this, a dead hook's claim would block every later delivery until
  // the generation expired undelivered.
  try {
    if (Date.now() - statSync(claim).mtimeMs <= STALE_TIMELINE_CLAIM_MS) return false;
    unlinkSync(claim);
    writeFileSync(claim, '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

function threadDirectory(sessionId: string, agentId: string | undefined): string {
  const key = agentId ? JSON.stringify([sessionId, agentId]) : sessionId;
  return sessionMarkerPath('codex-compaction-pending', key) + '.d';
}

// Each PostCompact owns a unique filename. Even if another process publishes
// between the read and unlink, an old acknowledgement cannot name its file.
function generations(directory: string): string[] {
  try {
    return readdirSync(directory).filter(name => /^\d+-[a-f0-9-]{36}$/.test(name)).sort().map(name => join(directory, name));
  } catch { return []; }
}

function unlink(path: string): boolean {
  try { unlinkSync(path); return true; } catch { return false; }
}

function removeGeneration(path: string): boolean {
  if (!unlink(path)) return false;
  // A superseded or expired generation can no longer be delivered.
  unlink(`${path}.claim`);
  return true;
}

function removeEmptyDirectory(directory: string): void {
  // Non-recursive: a concurrent publication makes this a harmless ENOTEMPTY.
  try { rmdirSync(directory); } catch { /* absent or still pending */ }
}

export function markTimelinePending(sessionId: string, agentId: string | undefined): void {
  const directory = threadDirectory(sessionId, agentId);
  const previous = generations(directory);
  const marker = join(directory, `${Date.now()}-${randomUUID()}`);
  // An acknowledgement can remove an empty directory between mkdir and open.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(marker, '', { flag: 'wx' });
      previous.forEach(removeGeneration);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
  }
}

export function clearTimelinePending(sessionId: string, agentId: string | undefined): void {
  const directory = threadDirectory(sessionId, agentId);
  generations(directory).forEach(removeGeneration);
  removeEmptyDirectory(directory);
}

export type TimelineClaim = (finish: (delivered: boolean) => void) => void;

/** Snapshot before fetching, then reserve the generation only when context is
 * ready. Hook processes hold that reservation until the stdout callback. */
export function pendingTimeline(sessionId: string, agentId: string | undefined): ((defer?: TimelineClaim) => boolean) | undefined {
  const directory = threadDirectory(sessionId, agentId);
  const pending = generations(directory);
  const marker = pending.pop();
  if (!marker) return undefined;
  let age: number;
  try { age = Date.now() - statSync(marker).mtimeMs; } catch { return undefined; }
  if (age > PENDING_TIMELINE_TTL_MS || age < -1_000) {
    removeGeneration(marker);
    removeEmptyDirectory(directory);
    return undefined;
  }
  return defer => {
    const claim = `${marker}.claim`;
    if (!reserve(claim)) return false;
    // Another hook may have finished or superseded the marker during fetch.
    if (!existsSync(marker)) {
      unlink(claim);
      removeEmptyDirectory(directory);
      return false;
    }
    let finished = false;
    const finish = (delivered: boolean) => {
      if (finished) return false;
      finished = true;
      // A failed write releases only the reservation. Never recreate a marker:
      // a newer PostCompact may have superseded it while stdout was pending.
      if (!delivered) return unlink(claim);
      if (!removeGeneration(marker)) return false;
      pending.forEach(removeGeneration);
      removeEmptyDirectory(directory);
      return true;
    };
    if (!defer) return finish(true);
    defer(finish);
    return true;
  };
}

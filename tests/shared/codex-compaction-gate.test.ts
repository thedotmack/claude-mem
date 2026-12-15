import { describe, it, expect, spyOn, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, readdirSync, existsSync, writeFileSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  markTimelinePending,
  clearTimelinePending,
  pendingTimeline,
  PENDING_TIMELINE_TTL_MS,
} from '../../src/shared/codex-compaction-gate.js';

// Codex sends the root's session_id on every thread of an agent tree; a
// subagent thread is told apart by agent_id (its own thread id).
const ROOT_SESSION = '019a0000-0000-7000-8000-000000000001';
const SUBAGENT_A = '019a0000-0000-7000-8000-000000000002';
const SUBAGENT_B = '019a0000-0000-7000-8000-000000000003';

const takeTimelinePending = (sessionId: string, agentId?: string) => pendingTimeline(sessionId, agentId)?.() ?? false;

describe('codex-compaction-gate', () => {
  let dataDir: string;
  const origEnv = process.env.CLAUDE_MEM_DATA_DIR;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'codex-compaction-gate-test-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (origEnv === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = origEnv;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('treats clearing a thread with nothing pending as a no-op', () => {
    expect(() => clearTimelinePending(ROOT_SESSION, SUBAGENT_A)).not.toThrow();
  });

  it('keeps the root thread and its subagents independent despite the shared session id', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    markTimelinePending(ROOT_SESSION, SUBAGENT_A);
    markTimelinePending(ROOT_SESSION, SUBAGENT_B);

    // The root's SessionStart(compact) answers only the root thread.
    clearTimelinePending(ROOT_SESSION, undefined);
    expect(takeTimelinePending(ROOT_SESSION, undefined)).toBe(false);

    expect(takeTimelinePending(ROOT_SESSION, SUBAGENT_A)).toBe(true);
    // Subagent A's take leaves subagent B's compaction pending.
    expect(takeTimelinePending(ROOT_SESSION, SUBAGENT_B)).toBe(true);
  });

  it('expires an unanswered marker without waiting on a worker', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    const directory = join(dataDir, 'state', 'codex-compaction-pending', `${ROOT_SESSION}.d`);
    const marker = join(directory, readdirSync(directory)[0]);
    const old = new Date(Date.now() - PENDING_TIMELINE_TTL_MS - 1000);
    utimesSync(marker, old, old);
    expect(pendingTimeline(ROOT_SESSION, undefined)).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });

  it('allows only one successful acknowledgement and protects a newer compaction', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    const directory = join(dataDir, 'state', 'codex-compaction-pending', `${ROOT_SESSION}.d`);
    const marker = join(directory, readdirSync(directory)[0]);
    const old = new Date(Date.now() - 5000);
    utimesSync(marker, old, old);
    const stale = pendingTimeline(ROOT_SESSION, undefined)!;
    markTimelinePending(ROOT_SESSION, undefined);
    expect(stale()).toBe(false);
    const first = pendingTimeline(ROOT_SESSION, undefined)!;
    const second = pendingTimeline(ROOT_SESSION, undefined)!;
    expect(first()).toBe(true);
    expect(second()).toBe(false);
  });

  it('keeps a new publication interleaved at the old reader’s unlink', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    const acknowledge = pendingTimeline(ROOT_SESSION, undefined)!;
    const unlink = fs.unlinkSync;
    const race = spyOn(fs, 'unlinkSync').mockImplementationOnce(path => {
      markTimelinePending(ROOT_SESSION, undefined);
      unlink(path);
    });
    try {
      expect(acknowledge()).toBe(false);
      expect(race).toHaveBeenCalled();
    } finally {
      race.mockRestore();
    }
    expect(takeTimelinePending(ROOT_SESSION)).toBe(true);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(false);
  });

  it('reserves one delivery and releases the same generation on a failed write', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    const first = pendingTimeline(ROOT_SESSION, undefined)!;
    const other = pendingTimeline(ROOT_SESSION, undefined)!;
    let finish!: (delivered: boolean) => void;
    expect(first(settle => { finish = settle; })).toBe(true);
    expect(other()).toBe(false);
    finish(false);
    finish(true); // late callback after the deadline
    expect(other()).toBe(true);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(false);
  });

  it('reclaims a claim left by a hook that died, and respects a live one', () => {
    markTimelinePending(ROOT_SESSION, undefined);
    const directory = join(dataDir, 'state', 'codex-compaction-pending', `${ROOT_SESSION}.d`);
    const claim = join(directory, `${readdirSync(directory)[0]}.claim`);
    // A hook reserved the delivery and is still writing stdout.
    writeFileSync(claim, '');
    expect(takeTimelinePending(ROOT_SESSION)).toBe(false);
    // The same claim, older than the PostToolUse hook timeout: its hook was killed.
    const old = new Date(Date.now() - 6_000);
    utimesSync(claim, old, old);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(true);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(false);
  });

  it.each([true, false])('does not restore or consume a replacement when the earlier write settles with %s', delivered => {
    markTimelinePending(ROOT_SESSION, undefined);
    const stale = pendingTimeline(ROOT_SESSION, undefined)!;
    let finish!: (delivered: boolean) => void;
    expect(stale(settle => { finish = settle; })).toBe(true);
    markTimelinePending(ROOT_SESSION, undefined);
    finish(delivered);
    expect(stale()).toBe(false);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(true);
    expect(takeTimelinePending(ROOT_SESSION)).toBe(false);
  });

  it('keeps hostile ids inside the gate directory', () => {
    markTimelinePending('../../outside', '../../agent');
    markTimelinePending('../../outside', undefined);

    const gateDir = join(dataDir, 'state', 'codex-compaction-pending');
    const entries = readdirSync(gateDir);
    expect(entries.length).toBe(2);
    for (const entry of entries) {
      expect(entry.includes('..')).toBe(false);
      expect(entry.includes('/')).toBe(false);
    }
    expect(existsSync(join(dataDir, 'state', 'outside'))).toBe(false);
    expect(takeTimelinePending('../../outside', '../../agent')).toBe(true);
    expect(takeTimelinePending('../../outside', undefined)).toBe(true);
  });

  it('fails open to "nothing pending" when the data dir is unusable', () => {
    // point DATA_DIR at a regular file: the gate dir can never be created
    const blocker = join(dataDir, 'blocked');
    writeFileSync(blocker, 'x');
    process.env.CLAUDE_MEM_DATA_DIR = blocker;

    expect(() => markTimelinePending(ROOT_SESSION, SUBAGENT_A)).not.toThrow();
    expect(takeTimelinePending(ROOT_SESSION, SUBAGENT_A)).toBe(false);
    expect(() => clearTimelinePending(ROOT_SESSION, SUBAGENT_A)).not.toThrow();
  });
});

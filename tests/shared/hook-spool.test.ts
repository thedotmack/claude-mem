import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'fs/promises';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import {
  HookSpool,
  HOOK_SPOOL_RETRY_WINDOW_MS,
  migrateLegacySessionEndReplay,
  resolveHookSpoolDirectory,
  resolveLegacySessionEndReplayDirectory,
  retainOldestEntries,
} from '../../src/shared/hook-spool.js';
import { logger } from '../../src/utils/logger.js';

let dataDir: string;
let savedDataDir: string | undefined;
let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

function spoolFiles(spool: HookSpool): string[] {
  return readdirSync(spool.directory).filter(name => name.endsWith('.json'));
}

beforeEach(() => {
  savedDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-hook-spool-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  loggerSpies = [
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  if (savedDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

describe('HookSpool', () => {
  it('resolves its directory from CLAUDE_MEM_DATA_DIR at use time', () => {
    const spool = new HookSpool();
    expect(spool.directory).toBe(join(dataDir, 'state', 'hook-spool'));
    expect(resolveHookSpoolDirectory()).toBe(spool.directory);
    spool.enqueue('session_end', { contentSessionId: 'session-1', platformSource: 'claude' });
    expect(spoolFiles(spool)).toHaveLength(1);
  });

  it('drains in enqueue order, across kinds', async () => {
    const spool = new HookSpool();
    spool.enqueue('session_end', { contentSessionId: 'session-b', platformSource: 'claude' }, 3000);
    spool.enqueue('session_end', { contentSessionId: 'session-a', platformSource: 'claude' }, 1000);
    spool.enqueue('subagent_stop', { contentSessionId: 'session-c', platformSource: 'claude', agentId: 'agent-1' }, 5000);
    spool.enqueue('session_end', { contentSessionId: 'session-d', platformSource: 'claude' }, 6000);

    const seen: string[] = [];
    const result = await spool.drain(entry => {
      seen.push(`${entry.kind}:${entry.payload.contentSessionId}`);
      return true;
    });

    expect(seen).toEqual(['session_end:session-a', 'session_end:session-b', 'subagent_stop:session-c', 'session_end:session-d']);
    expect(result).toEqual({ drained: 4, retained: 0, quarantined: 0, expired: 0 });
    expect(spoolFiles(spool)).toEqual([]);
  });

  it('retainOldestEntries keeps the oldest entries and counts the dropped ones', () => {
    const files = [
      { filename: 'b-2.json', path: '', entry: { enqueuedAtEpochMs: 20 } },
      { filename: 'a-1.json', path: '', entry: { enqueuedAtEpochMs: 10 } },
      { filename: 'c-3.json', path: '', entry: { enqueuedAtEpochMs: 30 } },
      { filename: 'd-3.json', path: '', entry: { enqueuedAtEpochMs: 30 } },
    ] as unknown as Parameters<typeof retainOldestEntries>[0];

    expect(retainOldestEntries(files, 3)).toBe(1);
    expect(files.map(file => file.filename)).toEqual(['a-1.json', 'b-2.json', 'c-3.json']);
  });

  it('drains only the oldest maxEntries and reports the rest as retained', async () => {
    const spool = new HookSpool();
    for (let index = 0; index < 40; index++) {
      spool.enqueue('session_end', { contentSessionId: `session-${index}`, platformSource: 'claude' }, 1000 + index);
    }

    const seen: string[] = [];
    const result = await spool.drain(entry => {
      seen.push(entry.payload.contentSessionId);
      return true;
    }, undefined, { maxEntries: 2 });

    expect(seen).toEqual(['session-0', 'session-1']);
    expect(result).toEqual({ drained: 2, retained: 38, quarantined: 0, expired: 0 });
  });

  it('reads a backlog in parallel batches of at most 64 files, and no more than maxEntries', async () => {
    const spool = new HookSpool();
    for (let index = 0; index < 200; index++) {
      spool.enqueue('session_end', { contentSessionId: `session-${index}`, platformSource: 'claude' }, 1000 + index);
    }
    const realReadFile = fs.readFile;
    let inFlight = 0;
    let peakInFlight = 0;
    const readSpy = spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof realReadFile>) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise(resolve => setTimeout(resolve, 1));
        return await realReadFile(...args);
      } finally {
        inFlight--;
      }
    }) as typeof realReadFile);

    try {
      const bounded = await spool.drain(() => true, undefined, { maxEntries: 16 });
      expect(bounded).toEqual({ drained: 16, retained: 184, quarantined: 0, expired: 0 });
      expect(peakInFlight).toBeGreaterThan(1);
      expect(peakInFlight).toBeLessThanOrEqual(16);

      peakInFlight = 0;
      const unbounded = await spool.drain(() => true);
      expect(unbounded).toEqual({ drained: 184, retained: 0, quarantined: 0, expired: 0 });
      expect(peakInFlight).toBeGreaterThan(16);
      expect(peakInFlight).toBeLessThanOrEqual(64);
    } finally {
      readSpy.mockRestore();
    }
  });

  it('keeps same-millisecond enqueues from one process in call order', async () => {
    const spool = new HookSpool();
    for (const contentSessionId of ['session-z', 'session-y', 'session-x']) {
      spool.enqueue('session_end', { contentSessionId, platformSource: 'claude' });
    }
    expect((await spool.entries()).map(entry => entry.payload.contentSessionId))
      .toEqual(['session-z', 'session-y', 'session-x']);
  });

  it('dedupes a re-enqueued event by overwriting its file and keeping its original position', async () => {
    const spool = new HookSpool();
    const first = { contentSessionId: 'session-first', platformSource: 'claude' };
    const path = spool.enqueue('session_end', first, 10_000);
    spool.enqueue('session_end', { ...first, contentSessionId: 'session-later' }, 20_000);
    expect(spool.enqueue('session_end', first, 30_000)).toBe(path);

    expect(spoolFiles(spool)).toHaveLength(2);
    expect((await spool.entries()).map(entry => [entry.payload.contentSessionId, entry.enqueuedAtEpochMs]))
      .toEqual([['session-first', 10_000], ['session-later', 20_000]]);
  });

  it('dedupes events by a hash of kind + session + canonical payload', () => {
    const spool = new HookSpool();
    const stopped = { contentSessionId: 's', platformSource: 'Claude Code', agentId: 'agent-1' };
    spool.enqueue('subagent_stop', stopped);
    // Same content, different key order and platform spelling → same file.
    spool.enqueue('subagent_stop', { agentId: 'agent-1', platformSource: 'claude', contentSessionId: 's' });
    expect(spoolFiles(spool)).toHaveLength(1);
    expect(spoolFiles(spool)[0]).toMatch(/^subagent_stop-[a-f0-9]{64}\.json$/);

    spool.enqueue('subagent_stop', { ...stopped, agentId: 'agent-2' });
    expect(spoolFiles(spool)).toHaveLength(2);

    // Different session, same agent → distinct entries.
    spool.enqueue('subagent_stop', { ...stopped, contentSessionId: 'other' });
    expect(spoolFiles(spool)).toHaveLength(3);
  });

  it('keeps an entry the accept callback declines or throws on, and removes accepted ones', async () => {
    const spool = new HookSpool();
    const recentEpochMs = Date.now() - 60_000;
    spool.enqueue('session_end', { contentSessionId: 'unknown', platformSource: 'claude' }, recentEpochMs + 1);
    spool.enqueue('session_end', { contentSessionId: 'throws', platformSource: 'claude' }, recentEpochMs + 2);
    spool.enqueue('session_end', { contentSessionId: 'known', platformSource: 'claude' }, recentEpochMs + 3);

    const result = await spool.drain(entry => {
      if (entry.payload.contentSessionId === 'throws') throw new Error('db busy');
      return entry.payload.contentSessionId === 'known';
    });

    expect(result).toEqual({ drained: 1, retained: 2, quarantined: 0, expired: 0 });
    expect((await spool.entries()).map(entry => entry.payload.contentSessionId)).toEqual(['unknown', 'throws']);
  });

  it('moves a declined or failing entry past the retry window to expired/ with an error log, never deleting it', async () => {
    const spool = new HookSpool();
    const pastWindowEpochMs = Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS - 60_000;
    const declinedPath = spool.enqueue('session_end', { contentSessionId: 'never-known', platformSource: 'claude' }, pastWindowEpochMs);
    const failingPath = spool.enqueue('subagent_stop', { contentSessionId: 'always-throws', platformSource: 'claude', agentId: 'agent-1' }, pastWindowEpochMs + 1);
    // Inside the window: still retried.
    spool.enqueue('session_end', { contentSessionId: 'recent-unknown', platformSource: 'claude' }, Date.now() - 60_000);

    const result = await spool.drain(entry => {
      if (entry.payload.contentSessionId === 'always-throws') throw new Error('db busy');
      return false;
    });

    expect(result).toEqual({ drained: 0, retained: 1, quarantined: 0, expired: 2 });
    expect((await spool.entries()).map(entry => entry.payload.contentSessionId)).toEqual(['recent-unknown']);
    expect(readdirSync(spool.expiredDirectory).sort()).toEqual([basename(declinedPath), basename(failingPath)].sort());

    const expiryLogs = loggerSpies[3].mock.calls.filter(call => String(call[1]).includes('retry window'));
    expect(expiryLogs).toHaveLength(2);
    expect(expiryLogs[0][2]).toMatchObject({ kind: 'session_end', contentSessionId: 'never-known' });
    expect(expiryLogs[0][2].ageHours).toBeGreaterThanOrEqual(7 * 24);
    expect(expiryLogs[1][2]).toMatchObject({ kind: 'subagent_stop', contentSessionId: 'always-throws' });
  });

  it('quarantines a corrupt file into corrupt/ with an error log instead of deleting it', async () => {
    const spool = new HookSpool();
    spool.enqueue('session_end', { contentSessionId: 'session-ok', platformSource: 'claude' });
    writeFileSync(join(spool.directory, 'observation-garbage.json'), '{not json');
    writeFileSync(join(spool.directory, 'mystery-kind.json'), JSON.stringify({ kind: 'mystery', payload: { contentSessionId: 's' }, enqueuedAtEpochMs: 1 }));
    // An interrupted atomic write's temp file is not an entry and is left alone.
    writeFileSync(join(spool.directory, '.observation-x.json.123.abc.tmp'), 'partial');

    const accepted: string[] = [];
    const result = await spool.drain(entry => {
      accepted.push(entry.kind);
      return true;
    });

    expect(accepted).toEqual(['session_end']);
    expect(result).toEqual({ drained: 1, retained: 0, quarantined: 2, expired: 0 });
    expect(readdirSync(spool.corruptDirectory).sort()).toEqual(['mystery-kind.json', 'observation-garbage.json']);
    expect(existsSync(join(spool.directory, '.observation-x.json.123.abc.tmp'))).toBe(true);
    const errorSpy = loggerSpies[3];
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy.mock.calls[0][1]).toBe('Quarantined corrupt hook spool entry');
  });

  it('drops a stale unknown-session session_end quietly but still moves a stale summarize to expired/', async () => {
    const spool = new HookSpool();
    const stale = Date.now() - 10 * 60_000;
    const endPath = spool.enqueue('session_end', { contentSessionId: 'never-started', platformSource: 'claude' }, stale);
    const summarizePath = spool.enqueue('summarize', { contentSessionId: 'never-started-2', platformSource: 'claude', lastAssistantMessage: 'done' }, stale + 1);
    const recentEndPath = spool.enqueue('session_end', { contentSessionId: 'just-ended', platformSource: 'claude' }, Date.now() - 1_000);

    const result = await spool.drain(() => 'expired');

    expect(result).toEqual({ drained: 0, retained: 1, quarantined: 0, expired: 2 });
    expect(existsSync(endPath)).toBe(false);
    expect(existsSync(recentEndPath)).toBe(true);
    expect(readdirSync(spool.expiredDirectory)).toEqual([basename(summarizePath)]);
    const errorCalls = loggerSpies[3].mock.calls;
    expect(errorCalls).toHaveLength(1);
    expect(errorCalls[0][2]).toMatchObject({ kind: 'summarize' });
  });

  it('skips a past-window entry a concurrent drain already moved, without an error log', async () => {
    const spool = new HookSpool();
    const entryPath = spool.enqueue('session_end', { contentSessionId: 'never-known', platformSource: 'claude' }, Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS - 60_000);

    const result = await spool.drain(() => {
      // Another worker process moves the file between the read and the expiry.
      unlinkSync(entryPath);
      return false;
    });

    expect(result).toEqual({ drained: 0, retained: 0, quarantined: 0, expired: 1 });
    expect(loggerSpies[3]).not.toHaveBeenCalled();
  });

  it('skips a corrupt file a concurrent drain already quarantined, without an error log', async () => {
    const spool = new HookSpool();
    mkdirSync(spool.directory, { recursive: true });
    writeFileSync(join(spool.directory, 'mystery-kind.json'), JSON.stringify({ kind: 'mystery', payload: { contentSessionId: 's' }, enqueuedAtEpochMs: 1 }));
    const renameSpy = spyOn(fs, 'rename').mockImplementation(() => {
      throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
    });

    try {
      const result = await spool.drain(() => true);
      expect(result).toEqual({ drained: 0, retained: 0, quarantined: 0, expired: 0 });
    } finally {
      renameSpy.mockRestore();
    }
    expect(loggerSpies[3]).not.toHaveBeenCalled();
  });

  it('warns once per file, without an error log, when a locked corrupt file cannot be quarantined', async () => {
    const spool = new HookSpool();
    mkdirSync(spool.directory, { recursive: true });
    const lockedPath = join(spool.directory, 'mystery-kind.json');
    writeFileSync(lockedPath, JSON.stringify({ kind: 'mystery', payload: { contentSessionId: 's' }, enqueuedAtEpochMs: 1 }));
    const realRename = fs.rename;
    let locked = true;
    const renameSpy = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (locked) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      return realRename(from, to);
    });

    try {
      for (let pass = 0; pass < 3; pass++) {
        expect(await spool.drain(() => true)).toEqual({ drained: 0, retained: 0, quarantined: 0, expired: 0 });
      }
      expect(existsSync(lockedPath)).toBe(true);
      expect(loggerSpies[3]).not.toHaveBeenCalled();
      const lockedWarnings = loggerSpies[2].mock.calls.filter(call => String(call[1]).includes('is locked'));
      expect(lockedWarnings).toHaveLength(1);
      expect(lockedWarnings[0][2]).toMatchObject({ file: 'mystery-kind.json', reason: 'unknown kind "mystery"' });

      locked = false;
      expect(await spool.drain(() => true)).toEqual({ drained: 0, retained: 0, quarantined: 1, expired: 0 });
      expect(readdirSync(spool.corruptDirectory)).toEqual(['mystery-kind.json']);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('warns again for a locked corrupt file that left the spool and came back', async () => {
    const spool = new HookSpool();
    mkdirSync(spool.directory, { recursive: true });
    const lockedPath = join(spool.directory, 'mystery-kind.json');
    const corruptEntry = JSON.stringify({ kind: 'mystery', payload: { contentSessionId: 's' }, enqueuedAtEpochMs: 1 });
    writeFileSync(lockedPath, corruptEntry);
    const renameSpy = spyOn(fs, 'rename').mockImplementation(async () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
    });
    const lockedWarnings = () => loggerSpies[2].mock.calls.filter(call => String(call[1]).includes('is locked'));

    try {
      await spool.drain(() => true);
      expect(lockedWarnings()).toHaveLength(1);

      unlinkSync(lockedPath);
      await spool.drain(() => true);

      writeFileSync(lockedPath, corruptEntry);
      await spool.drain(() => true);
      expect(lockedWarnings()).toHaveLength(2);
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('still reports a quarantine failure that is not a lock with an error log', async () => {
    const spool = new HookSpool();
    mkdirSync(spool.directory, { recursive: true });
    writeFileSync(join(spool.directory, 'mystery-kind.json'), JSON.stringify({ kind: 'mystery', payload: { contentSessionId: 's' }, enqueuedAtEpochMs: 1 }));
    const renameSpy = spyOn(fs, 'rename').mockImplementation(async () => {
      throw Object.assign(new Error('EROFS: read-only file system, rename'), { code: 'EROFS' });
    });

    try {
      await spool.drain(() => true);
    } finally {
      renameSpy.mockRestore();
    }
    expect(loggerSpies[3]).toHaveBeenCalledTimes(1);
    expect(loggerSpies[3].mock.calls[0][1]).toBe('Corrupt hook spool entry could not be quarantined; leaving it in place');
  });
});

describe('migrateLegacySessionEndReplay', () => {
  it('moves retired SessionEnd replay files into the spool and removes the legacy directory', async () => {
    const legacyDirectory = resolveLegacySessionEndReplayDirectory();
    mkdirSync(legacyDirectory, { recursive: true });
    writeFileSync(join(legacyDirectory, `${'a'.repeat(64)}.json`), JSON.stringify({
      contentSessionId: 'legacy-session',
      platformSource: 'Cursor',
      requestedAtEpoch: 1234,
    }));
    writeFileSync(join(legacyDirectory, `${'b'.repeat(64)}.json`), 'garbage');

    const spool = new HookSpool();
    expect(migrateLegacySessionEndReplay(spool)).toBe(1);

    expect(existsSync(legacyDirectory)).toBe(false);
    expect(await spool.entries()).toEqual([{
      kind: 'session_end',
      payload: { contentSessionId: 'legacy-session', platformSource: 'cursor' },
      enqueuedAtEpochMs: 1234,
    }]);
    expect(readdirSync(spool.corruptDirectory)).toEqual([`legacy-session-end-${'b'.repeat(64)}.json`]);
  });

  it('is a no-op when there is no legacy directory', () => {
    expect(migrateLegacySessionEndReplay(new HookSpool())).toBe(0);
  });
});

import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  findOrphanedChromaRoots,
  findOrphanedWindowsChromaRoots,
  parseProcessTable,
  readProcessTablePosix,
  sweepOrphanedChromaTrees,
  type ProcessRow,
} from '../../src/supervisor/orphan-chroma-sweep.js';
import type { WindowsProcessRow } from '../../src/shared/port-reclaim.js';
import { DATA_DIR } from '../../src/shared/paths.js';

const SELF = 4242;

// A realistic table: our own live pair, an orphaned pair reparented to launchd, a pair whose worker
// died but whose PID has not yet been recycled, an unrelated PID-1 daemon, and a bystander that
// merely mentions chroma in a path but is not a launch.
const UVX = 'uvx --with chromadb==1.0.0 chroma-mcp --client-type persistent --data-dir /Users/x/.claude-mem/chroma';
const UV = 'uv tool uvx --with chromadb==1.0.0 chroma-mcp --client-type persistent';
const PY = '/Users/x/.cache/uv/archive/abc/bin/python3.13 /Users/x/.cache/uv/archive/abc/bin/chroma-mcp --client-type persistent';

const TABLE: ProcessRow[] = [
  { pid: 1, ppid: 0, command: '/sbin/launchd' },
  { pid: SELF, ppid: 1, command: 'bun plugin/scripts/worker-service.cjs start' },
  // ours
  { pid: 5001, ppid: SELF, command: UVX },
  { pid: 5002, ppid: 5001, command: UV },
  { pid: 5003, ppid: 5002, command: PY },
  // orphan A: reparented to launchd
  { pid: 6001, ppid: 1, command: UVX },
  { pid: 6002, ppid: 6001, command: UV },
  { pid: 6003, ppid: 6002, command: PY },
  // orphan B: parent worker is dead (pid 7000 absent from the table)
  { pid: 7001, ppid: 7000, command: UVX },
  { pid: 7002, ppid: 7001, command: PY },
  // not ours to touch
  { pid: 8001, ppid: 1, command: '/usr/libexec/some-daemon' },
  { pid: 8002, ppid: 1, command: 'vim /Users/x/notes/chroma-mcp-incident.md' },
];

const alive = (pid: number): boolean => TABLE.some((r) => r.pid === pid);

describe('readProcessTablePosix', () => {
  it.skipIf(process.platform === 'win32')('reads this process with the platform ps', async () => {
    const rows = await readProcessTablePosix();
    const row = rows.find((row) => row.pid === process.pid);
    expect(row?.ppid).toBe(process.ppid);
    expect(row?.command).toContain('bun');
  });

  const busybox = process.platform === 'linux' ? Bun.which('busybox') : null;

  it.skipIf(!busybox)('reads PID, parent PID and arguments with BusyBox ps', () => {
    const binDir = mkdtempSync(join(tmpdir(), 'claude-mem-busybox-ps-'));
    try {
      symlinkSync(busybox!, join(binDir, 'ps'));
      const modulePath = new URL('../../src/supervisor/orphan-chroma-sweep.ts', import.meta.url).href;
      // Use a child so replacing ps on PATH cannot affect other tests. This only reads
      // the process table; it never invokes the orphan sweep or signals any process.
      const child = Bun.spawnSync([process.execPath, '-e', `
        import { readProcessTablePosix } from ${JSON.stringify(modulePath)};
        const rows = await readProcessTablePosix();
        console.log(JSON.stringify(rows.find(row => row.pid === process.pid) ?? null));
      `], {
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
        timeout: 15_000,
      });
      expect(child.exitCode).toBe(0);
      const row: ProcessRow = JSON.parse(child.stdout.toString());
      expect(row).not.toBeNull();
      expect(row.pid).toBeGreaterThan(0);
      expect(row.ppid).toBe(process.pid);
      expect(row.command).toContain(process.execPath);
      expect(row.command).toContain('readProcessTablePosix');
    } finally {
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});

describe('parseProcessTable', () => {
  it('parses PID, parent PID and argument rows and ignores garbage', () => {
    const rows = parseProcessTable([
      '  1     0 /sbin/launchd',
      ' 6001     1 ' + UVX,
      'not a row',
      '',
      '6003  6002 ' + PY,
    ].join('\n'));
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual({ pid: 6001, ppid: 1, command: UVX });
    expect(rows[2]!.command).toBe(PY);
  });
});

describe('findOrphanedChromaRoots', () => {
  it('groups signature rows into trees and reports only the roots', () => {
    const { matched, roots } = findOrphanedChromaRoots(TABLE, { isAlive: alive, selfPid: SELF });
    expect(matched.map((r) => r.pid).sort()).toEqual([5001, 5002, 5003, 6001, 6002, 6003, 7001, 7002]);
    expect(roots.map((r) => r.pid).sort()).toEqual([5001, 6001, 7001]);
  });

  it('flags roots whose parent is PID 1 or dead, and never our own children', () => {
    const { orphans } = findOrphanedChromaRoots(TABLE, { isAlive: alive, selfPid: SELF });
    const pids = orphans.map((r) => r.pid).sort();
    expect(pids).toContain(6001);   // reparented to launchd
    expect(pids).toContain(7001);   // parent 7000 is gone
    expect(pids).not.toContain(5001); // ours
    expect(pids).not.toContain(6002); // a child, not a root
  });

  it('a bystander whose command line merely mentions chroma-mcp is not a candidate', () => {
    // `vim chroma-mcp-incident.md` under PID 1 must never be swept: the executable is not uvx, uv
    // or python. The python grandchild, whose argv ends in `.../bin/chroma-mcp`, still matches.
    const { matched, orphans } = findOrphanedChromaRoots(TABLE, { isAlive: alive, selfPid: SELF });
    expect(matched.map((r) => r.pid)).not.toContain(8002);
    expect(orphans.map((r) => r.pid)).not.toContain(8002);
    expect(matched.map((r) => r.pid)).toContain(6003);
  });

  it('never treats the worker itself as a chroma row even if its command mentions chroma', () => {
    const rows: ProcessRow[] = [
      { pid: SELF, ppid: 1, command: 'bun worker-service.cjs start --chroma-mcp-debug' },
    ];
    const { matched } = findOrphanedChromaRoots(rows, { isAlive: alive, selfPid: SELF });
    expect(matched).toHaveLength(0);
  });
});

describe('sweepOrphanedChromaTrees', () => {
  it('kills each orphan root exactly once and leaves owned trees and children alone', async () => {
    const killed: number[] = [];
    const result = await sweepOrphanedChromaTrees({
      platform: 'darwin',
      selfPid: SELF,
      isAlive: alive,
      readTable: async () => TABLE,
      killTree: async (pid) => { killed.push(pid); },
    });
    expect(killed.sort()).toEqual([6001, 7001]);
    expect(result).toMatchObject({ matched: 8, trees: 3, orphans: 2, killed: 2, failed: 0, skipped: null });
  });

  it('counts a failed kill and continues with the rest', async () => {
    const killed: number[] = [];
    const result = await sweepOrphanedChromaTrees({
      platform: 'linux',
      selfPid: SELF,
      isAlive: alive,
      readTable: async () => TABLE,
      killTree: async (pid) => {
        if (pid === 6001) throw new Error('EPERM');
        killed.push(pid);
      },
    });
    expect(killed).toEqual([7001]);
    expect(result.killed).toBe(1);
    expect(result.failed).toBe(1);
  });

  it('drops a registry chroma row whose PID it just reaped, and only that one', async () => {
    const unregistered: string[] = [];
    const result = await sweepOrphanedChromaTrees({
      platform: 'darwin',
      selfPid: SELF,
      isAlive: alive,
      readTable: async () => TABLE,
      killTree: async () => {},
      registry: {
        getAll: () => [
          { id: 'chroma-mcp', pid: 6001, type: 'chroma', startedAt: '2026-09-01T00:00:00Z', pgid: 6001 },
          { id: 'worker', pid: SELF, type: 'worker', startedAt: '2026-09-08T00:00:00Z' },
          { id: 'sdk:1', pid: 9001, type: 'sdk', startedAt: '2026-09-08T00:00:00Z' },
        ],
        unregister: (id) => { unregistered.push(id); },
      },
    });
    expect(unregistered).toEqual(['chroma-mcp']);
    expect(result.unregistered).toBe(1);
  });

  it('is a no-op on Windows when the CIM read fails', async () => {
    let killed = false;
    const result = await sweepOrphanedChromaTrees({
      platform: 'win32',
      readWindowsTable: async () => null,
      killTree: async () => { killed = true; },
    });
    expect(killed).toBe(false);
    expect(result.skipped).toBe('unreadable');
    expect(result.killed).toBe(0);
  });

  it('skips cleanly when the process table cannot be read', async () => {
    const result = await sweepOrphanedChromaTrees({
      platform: 'darwin',
      readTable: async () => { throw new Error('ps: not found'); },
      killTree: async () => { throw new Error('must not be called'); },
    });
    expect(result.skipped).toBe('unreadable');
    expect(result.orphans).toBe(0);
  });
});

// A Windows CIM table shaped like the one behind #7276: a live worker with no chroma children, an
// orphaned `uvx -> uv -> python` chain on claude-mem's own store whose worker (pid 7000) is gone, a
// chroma-mcp whose parent is alive (not ours to judge), and two bystanders that must never match.
const OWN_STORE = `"${join(DATA_DIR, 'chroma')}"`;
const WIN_TABLE: WindowsProcessRow[] = [
  { pid: SELF, ppid: 4, name: 'bun.exe', startToken: '20260930120000.000000', cmdline: 'bun.exe worker-service.cjs --daemon' },
  { pid: 6101, ppid: 7000, name: 'uvx.exe', startToken: '20260930100000.000000',
    cmdline: `uvx --with chromadb==1.0.0 chroma-mcp --client-type persistent --data-dir ${OWN_STORE}` },
  { pid: 6102, ppid: 6101, name: 'uv.exe', startToken: '20260930100001.000000',
    cmdline: 'uv tool uvx --with chromadb==1.0.0 chroma-mcp --client-type persistent' },
  { pid: 6103, ppid: 6102, name: 'python.exe', startToken: '20260930100002.000000',
    cmdline: `C:\\Users\\x\\AppData\\Local\\Programs\\Python\\Python313\\python.exe -m chroma_mcp --client-type persistent --data-dir ${OWN_STORE}` },
  { pid: 6201, ppid: 9999, name: 'chroma-mcp.exe', startToken: '20260930110000.000000',
    cmdline: 'chroma-mcp --client-type persistent --data-dir C:\\other\\chroma' },
  { pid: 6301, ppid: 7000, name: 'Code.exe', startToken: '20260930090000.000000', cmdline: 'Code.exe chroma-mcp-incident.md' },
  { pid: 6401, ppid: 7000, name: 'python.exe', startToken: '20260930090001.000000', cmdline: 'python.exe -m http.server 8000' },
];

const winAlive = (pid: number): boolean => pid === SELF || pid === 9999 || pid === 4;

describe('findOrphanedWindowsChromaRoots', () => {
  it('flags the chain root whose parent is gone and skips live-parent and non-matching rows', () => {
    const { matched, roots, orphans } = findOrphanedWindowsChromaRoots(WIN_TABLE, { isAlive: winAlive, selfPid: SELF });
    expect(matched.map((r) => r.pid).sort()).toEqual([6101, 6102, 6103, 6201]);
    expect(roots.map((r) => r.pid).sort()).toEqual([6101, 6201]);
    expect(orphans.map((r) => r.pid)).toEqual([6101]);
  });

  it('leaves a dead-parent chroma-mcp tree alone when none of its processes names claude-mem\'s store', () => {
    const rows: WindowsProcessRow[] = [
      { pid: 6501, ppid: 7000, name: 'uvx.exe', startToken: '20260930100000.000000',
        cmdline: 'uvx chroma-mcp --client-type persistent --data-dir C:\\Users\\x\\my-own-chroma' },
      { pid: 6502, ppid: 6501, name: 'python.exe', startToken: '20260930100001.000000',
        cmdline: 'python.exe -m chroma_mcp --client-type persistent --data-dir C:\\Users\\x\\my-own-chroma' },
    ];
    const { roots, orphans } = findOrphanedWindowsChromaRoots(rows, { isAlive: winAlive, selfPid: SELF });
    expect(roots.map((r) => r.pid)).toEqual([6501]);
    expect(orphans).toHaveLength(0);
  });

  it('counts a root as orphaned when its parent PID was reused by a newer live process', () => {
    const reusedParent: WindowsProcessRow = { pid: 7000, ppid: 4, name: 'explorer.exe',
      startToken: '20260930130000.000000', cmdline: 'explorer.exe' };
    const rows = [...WIN_TABLE, reusedParent];
    const aliveIncludingReused = (pid: number): boolean => winAlive(pid) || pid === 7000;
    const { orphans } = findOrphanedWindowsChromaRoots(rows, { isAlive: aliveIncludingReused, selfPid: SELF });
    expect(orphans.map((r) => r.pid)).toEqual([6101]);
  });

  it('keeps a live parent that is older than its chroma root', () => {
    const realParent: WindowsProcessRow = { pid: 7000, ppid: 4, name: 'bun.exe',
      startToken: '20260930090000.000000', cmdline: 'bun.exe worker-service.cjs --daemon' };
    const rows = [...WIN_TABLE, realParent];
    const aliveIncludingParent = (pid: number): boolean => winAlive(pid) || pid === 7000;
    const { orphans } = findOrphanedWindowsChromaRoots(rows, { isAlive: aliveIncludingParent, selfPid: SELF });
    expect(orphans).toHaveLength(0);
  });

  it('never counts a root without a start token, since its kill could not be pinned to it', () => {
    const rows = WIN_TABLE.map((r) => (r.pid === 6101 ? { ...r, startToken: null } : r));
    const { orphans } = findOrphanedWindowsChromaRoots(rows, { isAlive: winAlive, selfPid: SELF });
    expect(orphans).toHaveLength(0);
  });

  it('never matches a bystander whose image is not uvx, uv, python or chroma-mcp', () => {
    const { matched } = findOrphanedWindowsChromaRoots(WIN_TABLE, { isAlive: winAlive, selfPid: SELF });
    expect(matched.map((r) => r.pid)).not.toContain(6301);
    expect(matched.map((r) => r.pid)).not.toContain(6401);
  });

  it('never treats the worker itself as a chroma row even if its command mentions chroma', () => {
    const rows: WindowsProcessRow[] = [
      { pid: SELF, ppid: 4, name: 'bun.exe', startToken: 't', cmdline: 'bun.exe worker-service.cjs --chroma-mcp-debug' },
    ];
    const { matched } = findOrphanedWindowsChromaRoots(rows, { isAlive: winAlive, selfPid: SELF });
    expect(matched).toHaveLength(0);
  });
});

describe('sweepOrphanedChromaTrees on Windows', () => {
  it('kills the orphaned chain root through the tree-kill and leaves live-parent trees alone', async () => {
    const killed: number[] = [];
    const tokens: Array<string | undefined> = [];
    const result = await sweepOrphanedChromaTrees({
      platform: 'win32',
      selfPid: SELF,
      isAlive: winAlive,
      readWindowsTable: async () => WIN_TABLE,
      killTree: async (pid, startToken) => { killed.push(pid); tokens.push(startToken); },
      registry: {
        getAll: () => [
          { id: 'chroma-mcp', pid: 6101, type: 'chroma', startedAt: '2026-09-01T00:00:00Z', pgid: 6101 },
        ],
        unregister: () => {},
      },
    });
    expect(killed).toEqual([6101]);
    // Pinned to the root's start token from the same table read, so a reused PID is refused.
    expect(tokens).toEqual(['20260930100000.000000']);
    expect(result).toMatchObject({ matched: 4, trees: 2, orphans: 1, killed: 1, failed: 0, skipped: null, unregistered: 1 });
  });
});

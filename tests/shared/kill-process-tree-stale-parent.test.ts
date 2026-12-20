import { describe, it, expect } from 'bun:test';
import { findDescendants, parseWindowsProcessTable } from '../../src/shared/kill-process-tree.js';

/** The CSV readProcessTableWindows() asks PowerShell for. Times are seconds on one made-up day. */
function windowsTable(rows: Array<{ pid: number; ppid: number; createdAtSecond: number | null }>): string {
  return ['"ProcessId","ParentProcessId","StartToken","CreatedAtUtcTicks"', ...rows.map(({ pid, ppid, createdAtSecond }) =>
    createdAtSecond === null
      ? `"${pid}","${ppid}","",""`
      : `"${pid}","${ppid}","202612191500${String(createdAtSecond).padStart(2, '0')}.000000","${134_100_000_000_000_000n + BigInt(createdAtSecond) * 10_000_000n}"`
  )].join('\r\n') + '\r\n';
}

const descendantPids = (csv: string, rootPid: number): number[] =>
  findDescendants(parseWindowsProcessTable(csv), rootPid).map(entry => entry.pid);

describe('Windows descendants after a PID is reused', () => {
  it("leaves out a dead parent's children when the root got its PID", () => {
    // 4100 was started by an earlier process 900, which exited. The root then got PID 900 and started 4200.
    const csv = windowsTable([
      { pid: 4100, ppid: 900, createdAtSecond: 1 },
      { pid: 4104, ppid: 4100, createdAtSecond: 2 },
      { pid: 900, ppid: 10, createdAtSecond: 30 },
      { pid: 4200, ppid: 900, createdAtSecond: 31 },
    ]);
    expect(descendantPids(csv, 900)).toEqual([4200]);
  });

  it('checks every link, not only the one to the root', () => {
    const csv = windowsTable([
      { pid: 900, ppid: 10, createdAtSecond: 5 },
      { pid: 4100, ppid: 4200, createdAtSecond: 8 },
      { pid: 4200, ppid: 900, createdAtSecond: 30 },
      { pid: 4300, ppid: 4200, createdAtSecond: 31 },
    ]);
    expect(descendantPids(csv, 900)).toEqual([4300, 4200]);
  });

  it('keeps a child created in the same tick, and one whose creation time is unknown', () => {
    const csv = windowsTable([
      { pid: 900, ppid: 10, createdAtSecond: 5 },
      { pid: 4100, ppid: 900, createdAtSecond: 5 },
      { pid: 4200, ppid: 900, createdAtSecond: null },
    ]);
    expect(descendantPids(csv, 900)).toEqual([4100, 4200]);
  });

  it('keeps a child whose local start time went backwards when daylight saving time ended', () => {
    const csv = [
      '"ProcessId","ParentProcessId","StartToken","CreatedAtUtcTicks"',
      '"900","10","20261101015900.000000","134100000000000000"',
      '"4100","900","20261101010100.000000","134100001200000000"',
    ].join('\r\n');
    expect(descendantPids(csv, 900)).toEqual([4100]);
  });
});

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DEFAULT_SIZE_BUDGET_MS, measureDirectoryBytes } from '../../src/npx-cli/utils/directory-size.js';

let scratch: string;
afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

describe('measureDirectoryBytes', () => {
  it('sums regular files, ignores symlinks, and returns null for missing paths or files', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-size-'));
    const root = join(scratch, 'root');
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'a.bin'), Buffer.alloc(100));
    writeFileSync(join(root, 'nested', 'b.bin'), Buffer.alloc(23));
    expect(DEFAULT_SIZE_BUDGET_MS).toBe(1_500);
    expect(measureDirectoryBytes(root)).toBe(123);
    const empty = join(scratch, 'empty');
    mkdirSync(empty);
    expect(measureDirectoryBytes(empty)).toBe(0);
    const file = join(scratch, 'file.bin');
    writeFileSync(file, 'x');
    expect(measureDirectoryBytes(file)).toBeNull();
    expect(measureDirectoryBytes(join(scratch, 'missing'))).toBeNull();
    if (process.platform !== 'win32') {
      const target = join(scratch, 'outside');
      mkdirSync(target);
      writeFileSync(join(target, 'big.bin'), Buffer.alloc(10_000));
      symlinkSync(target, join(root, 'dir-link'), 'dir');
      symlinkSync(join(target, 'big.bin'), join(root, 'file-link'));
      symlinkSync(root, join(scratch, 'root-link'), 'dir');
      expect(measureDirectoryBytes(root)).toBe(123);
      expect(measureDirectoryBytes(join(scratch, 'root-link'))).toBe(123);
    }
  });

  it('returns null when the injected clock passes the deadline', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-size-budget-'));
    const root = join(scratch, 'root');
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'nested', 'a.bin'), Buffer.alloc(10));
    expect(measureDirectoryBytes(root, { now: () => 0 })).toBe(10);
    let tick = 0;
    const overBudget = () => (tick += 600);
    expect(measureDirectoryBytes(root, { timeoutMs: 1000, now: overBudget })).toBeNull();
  });
});

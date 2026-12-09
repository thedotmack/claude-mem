import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The audit log is where denied Observer tool calls are recorded for incident
// review. `MAX_INPUT_BYTES = 4096` is the per-entry budget that keeps the 50 MB
// rotation window meaningful, so it has to be measured in UTF-8 bytes — the
// unit the file grows in — and the cut must not land inside an emoji.
const MARKER = '…[TRUNCATED]';
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

let dir: string;
let truncate: typeof import('../../src/utils/observer-audit.js').truncateObserverAuditInput;
let record: typeof import('../../src/utils/observer-audit.js').recordObserverToolAttempt;
let logPath: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'audit-cap-'));
  process.env.CLAUDE_MEM_DATA_DIR = dir;
  const mod = await import('../../src/utils/observer-audit.js');
  truncate = mod.truncateObserverAuditInput;
  record = mod.recordObserverToolAttempt;
  logPath = mod.getObserverAuditLogPath();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('observer audit input cap', () => {
  it('leaves an input under the cap alone', () => {
    expect(truncate('a'.repeat(100))).toBe('a'.repeat(100));
  });

  it('counts UTF-8 bytes, not UTF-16 code units', () => {
    // 4096 CJK characters are 12,288 bytes; a code-unit comparison lets the
    // whole thing through and writes a 12 KB audit entry for a 4 KB budget.
    const capped = truncate('観'.repeat(4096));

    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(4096 + Buffer.byteLength(MARKER));
    expect(capped.endsWith(MARKER)).toBe(true);
    expect(capped.startsWith('観')).toBe(true);
  });

  it('does not split a surrogate pair at the cut', () => {
    const capped = truncate(`${'a'.repeat(4095)}😀😀`);

    expect(LONE_SURROGATE.test(capped)).toBe(false);
    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(4096 + Buffer.byteLength(MARKER));
  });

  it('keeps a multi-byte character that still fits the last bytes', () => {
    // 4094 ASCII bytes leave exactly 2, which is one U+00E9 and not one U+4E2D.
    expect(truncate(`${'a'.repeat(4094)}é中`)).toBe(`${'a'.repeat(4094)}é${MARKER}`);
  });

  it('writes one bounded entry per attempt', () => {
    record({ source: 'Observer', tool_name: 'Bash', tool_input: '観'.repeat(4096), result: 'denied' });

    const line = readFileSync(logPath, 'utf8').trim().split('\n').pop()!;
    const entry = JSON.parse(line) as { tool_input: string };

    expect(Buffer.byteLength(entry.tool_input, 'utf8')).toBeLessThanOrEqual(4096 + Buffer.byteLength(MARKER));
    // Entry overhead is a few hundred bytes; the old code wrote ~12.3 KB here.
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThan(8 * 1024);
  });
});

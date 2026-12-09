import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { declaredCandidates } from '../../src/cli/deliverables-capture.js';
import { productsFromFields } from '../../src/services/work-view/work-product.mjs';

// A work-product title is capped at 140 characters and then stored in
// work-state JSON, which syncs. Cutting the string with `slice` lands between
// the two halves of a surrogate pair whenever the 140th unit is the first half
// of an emoji, and the stored title keeps a lone high surrogate: not a
// character, and U+FFFD once anything encodes it as UTF-8.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('work-product title keeps whole code points', () => {
  it('steps back one unit when the cut would split an emoji', () => {
    // 138 ASCII + one emoji (2 units) + more text: unit 139 is the emoji's
    // first half, so a plain slice() leaves a lone surrogate.
    const title = `${'a'.repeat(138)}😀 and the rest of a long title`;
    const [product] = productsFromFields({ work_product: [{ path: '/tmp/deck.pptx', title }] }) as Array<{ title: string }>;

    expect(product.title.length).toBeLessThanOrEqual(140);
    expect(product.title.endsWith('…')).toBe(true);
    expect(LONE_SURROGATE.test(product.title)).toBe(false);
  });

  it('keeps the full head when the cut lands between two characters', () => {
    const title = `${'b'.repeat(139)}😀`;
    const [product] = productsFromFields({ work_product: [{ path: '/tmp/deck.pptx', title }] }) as Array<{ title: string }>;

    // 139 whole units fit before the emoji, so none of them is dropped.
    expect(product.title).toBe(`${'b'.repeat(139)}…`);
  });
});

describe('deliverable title keeps whole code points', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'claude-mem-title-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('steps back one unit when the cut would split an emoji', () => {
    const file = path.join(realpathSync(dir), 'report.pdf');
    writeFileSync(file, 'x');
    const title = `${'a'.repeat(138)}😀 and the rest of a long title`;

    const [candidate] = declaredCandidates(
      { fields: { work_product: [{ path: file, title }] }, occurredAtEpoch: 0 } as never,
      dir,
      [realpathSync(dir)],
    );

    expect(candidate.title.length).toBeLessThanOrEqual(140);
    expect(candidate.title.endsWith('…')).toBe(true);
    expect(LONE_SURROGATE.test(candidate.title)).toBe(false);
  });
});

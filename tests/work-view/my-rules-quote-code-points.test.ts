import { describe, expect, it } from 'bun:test';
import { quoteLines } from '../../src/services/work-view/my-rules.mjs';

// A rule's evidence quote is shortened to 200 characters and then stored as a
// work-state row, which syncs. Cutting it with `slice` lands between the two
// halves of a surrogate pair whenever the 200th unit is the first half of an
// emoji, and the stored row keeps a lone high surrogate — not a character, and
// U+FFFD once anything encodes it as UTF-8.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('rule evidence quotes keep whole code points', () => {
  it('steps back one unit when the cut would split an emoji', () => {
    // 198 ASCII + one emoji (2 units) + more text: unit 199 is the emoji's
    // first half, so a plain slice() leaves a lone surrogate.
    const line = quoteLines([{ at: null, quote: `${'a'.repeat(198)}😀 and the rest of a long sentence` }]);
    const [, quoted] = line.split(' | ');

    expect(quoted.length).toBeLessThanOrEqual(200);
    expect(quoted.endsWith('…')).toBe(true);
    expect(LONE_SURROGATE.test(quoted)).toBe(false);
  });

  it('keeps the whole head when the cut lands between two characters', () => {
    const line = quoteLines([{ at: null, quote: `${'b'.repeat(199)}😀` }]);
    const [, quoted] = line.split(' | ');

    expect(quoted).toBe(`${'b'.repeat(199)}…`);
  });
});

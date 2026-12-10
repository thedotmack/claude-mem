import { describe, expect, it } from 'bun:test';
import { cleanText } from '../../../src/ui/my-work/src/live/to-work-model.ts';

// cleanText is what shortens a work product title, a milestone line or a next
// step for the board. It cuts at the last word boundary that fits, so a run of
// emoji with no space near the cut keeps a lone surrogate — drawn as a
// replacement character. Same rule as retainTextHeadTail and fitLine.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('cleanText keeps whole code points', () => {
  it('does not split an emoji when there is no word boundary', () => {
    const text = cleanText('🎯'.repeat(100), 140);

    expect(text.length).toBeLessThanOrEqual(140);
    expect(text.endsWith('…')).toBe(true);
    expect(LONE_SURROGATE.test(text)).toBe(false);
  });

  it('keeps a plain sentence within the limit and leaves it alone', () => {
    expect(cleanText('Ship the retry fix', 140)).toBe('Ship the retry fix');
  });
});

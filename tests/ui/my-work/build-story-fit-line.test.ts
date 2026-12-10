import { describe, expect, it } from 'bun:test';
import { fitLine, RECAP_LINE_MAX_CHARACTERS } from '../../../src/ui/my-work/src/live/build-story.ts';

// A recap line is cut at the last word boundary that fits. When no space is near
// the cut — a run of emoji, or a language written without spaces — the cut lands
// inside a surrogate pair and the string keeps a lone high surrogate, which the
// browser draws as a replacement character.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('fitLine keeps whole code points', () => {
  it('does not split an emoji when there is no word boundary', () => {
    // One leading ASCII unit makes the cut land inside a pair (an even count of
    // emoji would end the cut exactly between two of them).
    const line = fitLine(`a${'😀'.repeat(50)}`);

    expect(line.length).toBeLessThanOrEqual(RECAP_LINE_MAX_CHARACTERS);
    expect(line.endsWith('…')).toBe(true);
    expect(LONE_SURROGATE.test(line)).toBe(false);
  });

  it('still cuts at a word boundary when there is one', () => {
    const line = fitLine(`${'word '.repeat(30)}tail`);

    expect(line.length).toBeLessThanOrEqual(RECAP_LINE_MAX_CHARACTERS);
    expect(line.endsWith('word…')).toBe(true);
  });
});

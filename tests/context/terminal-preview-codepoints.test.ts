import { describe, expect, test } from 'bun:test';
import { truncateTerminalPreview } from '../../src/services/context/ContextBuilder.js';

/** True when the text starts, ends or contains half of a surrogate pair. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isHigh = code >= 0xd800 && code <= 0xdbff;
    const isLow = code >= 0xdc00 && code <= 0xdfff;
    if (isHigh) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
      continue;
    }
    if (isLow) return true;
  }
  return false;
}

describe('truncateTerminalPreview keeps whole code points', () => {
  // The preview keeps the newest end, so the cut index depends on the notice
  // length. Sweep limits wide enough that the cut lands inside the emoji run:
  // before the fix at least one limit leaves half of a pair.
  const text = '\u{1F600}'.repeat(120);

  test('never leaves half of an emoji at the cut', () => {
    let sawEmojiBody = false;
    for (let limit = 200; limit <= 420; limit += 1) {
      const preview = truncateTerminalPreview(text, limit);
      expect(hasLoneSurrogate(preview)).toBe(false);
      if (preview.includes('\u{1F600}')) sawEmojiBody = true;
    }
    // Guards against a vacuous pass where every limit only produced the notice.
    expect(sawEmojiBody).toBe(true);
  });

  test('still keeps the newest end of the preview', () => {
    const marked = 'a'.repeat(600) + 'TAIL-MARKER';
    const preview = truncateTerminalPreview(marked, 400);
    expect(preview.endsWith('TAIL-MARKER')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(400);
  });

  test('returns the text unchanged when it already fits', () => {
    const short = '\u{1F600} short preview';
    expect(truncateTerminalPreview(short, 200)).toBe(short);
  });
});

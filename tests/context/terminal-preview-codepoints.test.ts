import { describe, expect, test } from 'bun:test';
import { fitContextForDelivery } from '../../src/services/context/ContextBuilder.js';
import { TERMINAL_BANNER_RESERVE_CHARS } from '../../src/services/context/ContextBudget.js';
import type { ContextConfig } from '../../src/services/context/types.js';

type Preview = ReturnType<NonNullable<Parameters<typeof fitContextForDelivery>[7]>>;

/** The preview as delivered when it may use `limit` characters. */
function deliverPreview(rendered: Preview, limit: number): string {
  const config = { fullObservationCount: 0, sessionCount: 0, showLastSummary: false, showLastMessage: false } as ContextConfig;
  return fitContextForDelivery([], [], config, '', () => '', limit + TERMINAL_BANNER_RESERVE_CHARS, false, () => rendered).text;
}

/** The shape production renders: a header, the prior reply, then the timeline (empty here). */
function withPriorReply(reply: string): Preview {
  const header = 'header\n';
  const text = header + reply;
  return { text, previousStart: header.length, timelineStart: text.length, timelineEnd: text.length, entries: [] };
}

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

describe('the terminal preview keeps whole code points', () => {
  const emoji = '\u{1F600}';

  // The cut index depends on the notice length, so sweep limits: before the fix
  // some of them leave half of a pair.
  function sweepLimits(rendered: Preview): void {
    let sawEmoji = false;
    for (let limit = 200; limit <= 420; limit += 1) {
      const preview = deliverPreview(rendered, limit);
      expect(hasLoneSurrogate(preview)).toBe(false);
      expect(preview.length).toBeLessThanOrEqual(limit);
      if (preview.includes(emoji)) sawEmoji = true;
    }
    // Guards against a vacuous pass where every limit only produced the notice.
    expect(sawEmoji).toBe(true);
  }

  test('never leaves half of an emoji at the end of a shortened prior reply', () => {
    sweepLimits(withPriorReply(emoji.repeat(400)));
  });

  test('never leaves half of an emoji at the start of shortened plain text', () => {
    sweepLimits(emoji.repeat(400));
  });

  test('keeps the start of the prior reply, and the newest end of plain text', () => {
    expect(deliverPreview(withPriorReply('START-MARKER' + 'a'.repeat(600)), 400)).toStartWith('header\nSTART-MARKER');
    expect(deliverPreview('a'.repeat(600) + 'TAIL-MARKER', 400)).toEndWith('TAIL-MARKER');
  });

  test('returns the text unchanged when it already fits', () => {
    const short = `${emoji} short preview`;
    expect(deliverPreview(short, 200)).toBe(short);
    expect(deliverPreview(withPriorReply(short), 200)).toBe(`header\n${short}`);
  });
});

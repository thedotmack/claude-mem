import { describe, expect, it } from 'bun:test';
import { isInternalProtocolPayload } from '../../src/utils/tag-stripping.js';

// `isInternalProtocolPayload` decides whether a UserPromptSubmit prompt is a
// host protocol frame rather than something a person typed. Before running the
// regex it refuses anything longer than the cap, which bounds how much text the
// regex scans. A JS regex scans UTF-16 code units, so the cap counts code units.
const CAP_CODE_UNITS = 256 * 1024;

const frame = (body: string) => `<task-notification>\n${body}\n</task-notification>`;

describe('internal protocol payload cap counts UTF-16 code units', () => {
  it('recognises a small protocol frame', () => {
    expect(isInternalProtocolPayload(frame('a task finished'))).toBe(true);
  });

  it('recognises a CJK frame that is over 256 KB in UTF-8 but under the cap in code units', () => {
    // 100,000 CJK characters are 300,000 UTF-8 bytes. Refusing this frame would
    // store a real protocol frame as a user prompt and start a session for it.
    const payload = frame('漢'.repeat(100_000));

    expect(payload.length).toBeLessThan(CAP_CODE_UNITS);
    expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(CAP_CODE_UNITS);
    expect(isInternalProtocolPayload(payload)).toBe(true);
  });

  it('refuses a frame longer than the cap before the regex runs', () => {
    const payload = frame('x'.repeat(CAP_CODE_UNITS));

    expect(payload.length).toBeGreaterThan(CAP_CODE_UNITS);
    expect(isInternalProtocolPayload(payload)).toBe(false);
  });
});

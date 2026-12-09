import { describe, expect, it } from 'bun:test';
import { isInternalProtocolPayload } from '../../src/utils/tag-stripping.js';

// `isInternalProtocolPayload` decides whether a UserPromptSubmit prompt is a
// host protocol frame rather than something a person typed. It refuses anything
// over the cap before running the regex, and the cap is named in bytes; counting
// UTF-16 code units let a payload of ordinary CJK text reach three times that.
const CAP_BYTES = 256 * 1024;

const frame = (body: string) => `<task-notification>\n${body}\n</task-notification>`;

describe('internal protocol payload cap is counted in bytes', () => {
  it('accepts a small protocol frame', () => {
    expect(isInternalProtocolPayload(frame('a task finished'))).toBe(true);
  });

  it('refuses CJK text whose UTF-8 size passes the cap', () => {
    // 100,000 CJK characters are 300,000 bytes: under the cap in code units,
    // over it in bytes. Treating it as a protocol frame would strip it from the
    // session, so the byte measure is the one that has to answer.
    const body = '漢'.repeat(100_000);
    const payload = frame(body);

    expect(payload.length).toBeLessThan(CAP_BYTES);
    expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(CAP_BYTES);
    expect(isInternalProtocolPayload(payload)).toBe(false);
  });

  it('still accepts an ASCII frame that fits the cap', () => {
    const payload = frame('x'.repeat(200_000));

    expect(Buffer.byteLength(payload, 'utf8')).toBeLessThan(CAP_BYTES);
    expect(isInternalProtocolPayload(payload)).toBe(true);
  });
});

import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Cal.com API keys', () => {
  const live = 'cal_live_' + 'a1B2c3D4'.repeat(6); // 48 trailing chars
  const test = 'cal_' + 'b2C3d4E5'.repeat(5); // 40 trailing chars, test-mode prefix
  for (const [before, after] of [
    ['api.cal.com/v2/bookings?apiKey=', '&limit=10'],
    ['Authorization: Bearer ', '\n'],
    ['CAL_API_KEY=', '\n'],
    ['"apiKey":"', '"}'],
  ] as const) {
    expect(redact(before + live + after)).toBe(`${before}<redacted type='cal_com_key'/>${after}`);
    expect(redact(before + test + after)).toBe(`${before}<redacted type='cal_com_key'/>${after}`);
  }
  for (const text of [
    'cal_live_' + 'a'.repeat(31), // one short
    'cal_live_' + 'a'.repeat(32) + '_second_segment', // underscore splits the body
    'the caloric_ value',
    'test keys under cal_vendor_settings',
  ]) {
    expect(redact(text)).toBe(text);
  }
});

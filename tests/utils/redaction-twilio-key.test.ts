import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const key = 'SK' + 'a1b2c3d4'.repeat(4); // SK + 32 hex

test('redacts Twilio API keys', () => {
  const cases: Array<[before: string, after: string]> = [
    ['TWILIO_API_KEY=', '\n'],
    ['twilio api key ', ' was set', ],
    ['{"message": "key near\\n', '", "ok": true}'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + key + after)).toBe(`${before}<redacted type='twilio_api_key'/>${after}`);
  }
  for (const text of [
    // Lowercase and 31/33-char tails are not Twilio API keys.
    'sk' + 'a1b2c3d4'.repeat(4),
    'SK' + 'a1b2c3d4'.repeat(4) + '9',
    'SK' + 'a1b2c3d4'.repeat(3) + 'g0h1',
    'TASK' + 'a1b2c3d4'.repeat(4),
  ]) expect(redact(text)).toBe(text);
});

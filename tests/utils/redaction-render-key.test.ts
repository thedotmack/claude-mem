import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Render API keys', () => {
  const key = 'rnd_' + 'a1B2c3D4'.repeat(3) + 'a1B2'; // 28 trailing chars
  expect(key.slice(4)).toHaveLength(28);
  for (const [before, after] of [
    ['RENDER_API_KEY=', '\n'],
    ['render --api-key ', ' service list\n'],
    ['RENDER_API_KEY: ', '\n'],
    ['"apiKey":"', '"}'],
  ] as const) {
    expect(redact(before + key + after)).toBe(`${before}<redacted type='render_key'/>${after}`);
  }
  for (const text of [
    'rnd_' + 'a'.repeat(27), // one short
    'rnd_' + 'a'.repeat(29) + 'x', // one long: the greedier key plus a trailing char is not a key
    'the random_id_ value',
    'grnd_' + 'a'.repeat(28), // prefix is not word-bounded
  ]) {
    expect(redact(text)).toBe(text);
  }
});

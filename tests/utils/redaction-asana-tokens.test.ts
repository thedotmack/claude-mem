import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const token = '1/' + '1234567890'.repeat(3); // 1/ + 30 digits

test('redacts Asana personal access tokens', () => {
  const cases: Array<[before: string, after: string]> = [
    ['ASANA_PERSONAL_ACCESS_TOKEN=', '\n'],
    ['curl -H "Authorization: Bearer ', '" https://app.asana.com/api/1.0/users/me'],
    ['{"pat": "', '"}'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + token + after)).toBe(`${before}<redacted type='asana_token'/>${after}`);
  }
  for (const text of [
    // Short tails and a word after the slash are not Asana PATs.
    '1/1234567890',
    '1/v2 ' + '1234567890'.repeat(3),
    'date 1/2026 in prose',
  ]) expect(redact(text)).toBe(text);
});

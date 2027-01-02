import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const token = 'pk_3832017_' + 'Q1W2E3R4T5Y6U7I8O9P0A1S2D3F4G5';

test('redacts ClickUp personal access tokens', () => {
  const cases: Array<[before: string, after: string]> = [
    ['CLICKUP_PERSONAL_ACCESS_TOKEN=', '\n'],
    ['{"clickup_token": "', '"}'],
    ['curl -H "Authorization: ', '" https://api.clickup.com/api/v2/user'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + token + after)).toBe(`${before}<redacted type='clickup_token'/>${after}`);
  }
  for (const text of [
    // Short tails and other pk_ shapes stay.
    'pk_123_ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'pk_' + 'a'.repeat(40),
    'a pk_1234 token with a short tail',
  ]) expect(redact(text)).toBe(text);
});

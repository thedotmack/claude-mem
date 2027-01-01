import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Bitbucket access tokens and app passwords', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['bitbucket_token', 'AT' + 'CTT3xFfG' + 'N0a-_'.repeat(36) + '=8A7B6C5D', 'BITBUCKET_ACCESS_TOKEN=', '\n'],
    ['bitbucket_token', 'AT' + 'BB' + 'a1B2'.repeat(8), 'BITBUCKET_APP_PASSWORD=', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'ATBBshort', 'AT' + 'BB' + 'a'.repeat(50), 'the ATCTT3 prefix',
  ]) expect(redact(text)).toBe(text);
});

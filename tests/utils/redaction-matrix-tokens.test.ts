import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const token = 'syt_' + 'ZGcxdkpvc2VwaA';

test('redacts Matrix access tokens', () => {
  const cases: Array<[before: string, after: string]> = [
    ['MATRIX_ACCESS_TOKEN=', '\n'],
    ['Authorization: Bearer ', ' whoami'],
    ['{"access_token": "', '", "home_server": "acme"}'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + token + 'a1B2' + after)).toBe(`${before}<redacted type='matrix_token'/>${after}`);
  }
  // Registration tokens are secrets too.
  expect(redact('registration token syr_' + 'Y2xpZW50X2tleQ')).toBe("registration token <redacted type='matrix_token'/>");
  for (const text of [
    // Short tails and other prefixes are not Matrix tokens.
    'syt_' + 'a1B2',
    'syx_' + 'ZGcxdkpvc2VwaGExQjI',
    'matrix syt_ without the rest',
  ]) expect(redact(text)).toBe(text);
});

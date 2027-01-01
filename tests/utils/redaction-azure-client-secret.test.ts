import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Microsoft Entra ID client secrets', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['azure_client_secret', 'abC8' + 'Q~' + 'x'.repeat(33) + '-', 'AZURE_CLIENT_SECRET=', '\n'],
    ['azure_client_secret', 'a.~8' + 'Q~' + 'y'.repeat(31), '{"password": "', '", "tenant": "acme"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'see docs/abC8Q~short', 'x'.repeat(40) + '8Q~' + 'y'.repeat(60),
  ]) expect(redact(text)).toBe(text);
});

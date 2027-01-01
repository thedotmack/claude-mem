import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Dynatrace, Harness, EasyPost and Flutterwave keys', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['dynatrace_token', 'dt' + '0c01.' + 'A1B2C3'.repeat(4) + '.' + 'D4E5F6G7'.repeat(8), 'DT_API_TOKEN=', '\n'],
    ['harness_token', 'pa' + 't.' + 'aB1-_cD2eF3gH4iJ5kL6mN' + '.' + '0a1b2c'.repeat(4) + '.' + 'qW9z'.repeat(5), 'HARNESS_API_KEY=', '\n'],
    ['easypost_key', 'EZ' + 'TK' + 'a1B2c3'.repeat(9), '{"EASYPOST_API_KEY":"', '"}'],
    ['flutterwave_key', 'FLW' + 'SECK_TEST-' + 'a1b2'.repeat(8) + '-X', 'FLW_SECRET_KEY=', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'pat.match.value', 'FLWPUBK-' + 'a'.repeat(32) + '-X', 'dt0c01.' + 'A'.repeat(24),
  ]) expect(redact(text)).toBe(text);
});

import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts OpenShift access tokens', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['openshift_token', 'sha' + '256~' + 'a1B2_c-'.repeat(6) + 'Z', 'oc login --token=', ' --server=https://api.acme.example:6443'],
    ['openshift_token', 'sha' + '256~' + 'q'.repeat(43), '    token: ', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'image@sha256:' + 'a'.repeat(64), 'sha' + '256~' + 'a'.repeat(20),
  ]) expect(redact(text)).toBe(text);
});

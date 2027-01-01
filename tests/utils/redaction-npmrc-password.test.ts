import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts registry passwords in an .npmrc', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['npmrc_password', 'aHVudGVyMmh1bnRlcjI=', '//npm.acme.example/:username=ci\n//npm.acme.example/:_password=', '\n//npm.acme.example/:always-auth=true\n'],
    ['npmrc_password', btoa('ci:hunter2hunter2'), 'registry=https://npm.acme.example/\n_auth = ', '\nemail=ci@acme.example'],
    ['npmrc_password', btoa('ci:hunter2hunter2'), '{"stdout":"//npm.acme.example/:_auth=\\"', '\\"\\n"}'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    '//npm.acme.example/:_password=${NPM_PASSWORD}', '_auth = undefined', '_auth = HTTPBasicAuth2(user)', '  self._password = password1', '_password = None',
  ]) expect(redact(text)).toBe(text);
});

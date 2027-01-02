import { expect, test } from 'bun:test';
import { redactJsonStrings, redactSensitive } from '../../src/utils/redaction.js';

const cfg = { enabled: true, genericEnabled: true };
const redact = (text: string) => redactSensitive(text, cfg).redacted;
const marker = "<redacted type='generic_password'/>";

test('a quoted password is redacted up to its closing quote, whatever symbols it has', () => {
  for (const password of ['hunter2secret,x)y', 'ab&cd;12(efgh)', 'S3cr|t{pass}:word']) {
    for (const line of [
      (v: string) => `DB_PASSWORD="${v}"`,
      (v: string) => `password: '${v}', user: 'app'`,
      (v: string) => `{"dbPassword": "${v}"}`,
    ]) for (const form of [line, (v: string) => JSON.stringify({ stdout: line(v) })]) {
      expect(redact(form(password))).toBe(form(marker));
    }
    expect(redactJsonStrings({ password }, cfg)).toEqual({ password: marker });
  }
});

test('keeps placeholders, references and sentences under a password key', () => {
  for (const text of [
    'password: "${DB_PASSWORD}"',
    'password: "<your-password>"',
    `password: "{{ vault_db_password }}"`,
    'password: "12345678,90"',
    'DB_PASSWORD="$(pass-tool db)"',
  ]) expect(redact(text)).toBe(text);
  expect(redactJsonStrings({ password: '${DB_PASSWORD}' }, cfg)).toEqual({ password: '${DB_PASSWORD}' });
});

import { expect, test } from 'bun:test';
import { redactJsonStrings, redactSensitive } from '../../src/utils/redaction.js';

const cfg = { enabled: true, genericEnabled: true };
const redact = (text: string) => redactSensitive(text, cfg).redacted;

test('the generic patterns redact a secret whose name and value are two fields', () => {
  for (const [name, form] of [
    ['generic_password', (v: string) => `env:\n  - name: DB_PASSWORD\n    value: ${v}\n  - name: PORT\n    value: "8080"`],
    ['generic_token', (v: string) => `env:\r\n  - name: "STRIPE_SECRET_KEY"\r\n    value: '${v}'`],
    ['generic_token', (v: string) => `[{"name":"AUTH_TOKEN","value":"${v}"},{"name":"REGION","value":"eu-central-1"}]`],
    ['generic_password', (v: string) => `environment = [{ name = "DB_PASSWORD", value = "${v}" }]`],
  ] as const) for (const text of [form, (v: string) => JSON.stringify({ stdout: form(v) })]) {
    expect(redact(text('abcd1234efgh'))).toBe(text(`<redacted type='${name}'/>`));
  }
});

test('pairs the two fields in structured payloads too', () => {
  const env = (password: string, header: string) => ({
    env: [{ name: 'DB_PASSWORD', value: password }, { name: 'REGION', value: 'eu-central-1' }],
    headers: [{ name: 'Authorization', value: header }],
  });
  expect(redactJsonStrings(env('abcd1234efgh', 'Bearer abcd1234efgh'), cfg))
    .toEqual(env("<redacted type='generic_password'/>", "Bearer <redacted type='bearer_token'/>"));
});

test('keeps references and the value of the next variable', () => {
  for (const text of [
    '- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef:\n      name: database-secret',
    '- name: DB_PASSWORD\n  value: $(SHARED_PASSWORD)',
    '- name: DB_PASSWORD\n- name: REGION\n  value: eu-central-1',
    '- name: PASSWORD_MIN_LENGTH\n  value: twelve-chars',
  ]) expect(redact(text)).toBe(text);
});

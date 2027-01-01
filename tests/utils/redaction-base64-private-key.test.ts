import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts private keys that are encoded in base64', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['private_key_base64', btoa('-----BEGIN RSA ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)), '    client-key-data: ', '\n'],
    ['private_key_base64', btoa('-----BEGIN EC ' + 'PRIVATE KEY-----\n' + 'A'.repeat(301)), '  tls.key: ', '\n'],
    ['private_key_base64', btoa('-----BEGIN ' + 'PRIVATE KEY-----\n' + 'A'.repeat(302)), 'SIGNING_KEY_B64=', '\n'],
    ['private_key_base64', btoa('-----BEGIN OPENSSH ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)), '{"DEPLOY_KEY":"', '"}'],
    ['private_key_base64', btoa('-----BEGIN ENCRYPTED ' + 'PRIVATE KEY-----\n' + 'A'.repeat(300)), 'KEY=', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'certificate-authority-data: ' + btoa('-----BEGIN CERTIFICATE-----\n' + 'A'.repeat(300)),
    'key: ' + btoa('-----BEGIN PUBLIC KEY-----\n' + 'A'.repeat(300)),
  ]) expect(redact(text)).toBe(text);
});

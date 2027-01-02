import { expect, test } from 'bun:test';
import { redactJsonStrings, redactSensitive } from '../../src/utils/redaction.js';

const cfg = { enabled: true, genericEnabled: true };
const redact = (text: string) => redactSensitive(text, cfg).redacted;
const marker = "<redacted type='generic_token'/>";

test('the generic patterns redact SECRET_KEY, X-Auth-Token and DB_PASS style names', () => {
  for (const line of [
    (v: string) => `SECRET_KEY = 'django-insecure-${v}'`,
    (v: string) => `JWT_SECRET_KEY=${v}`,
    (v: string) => `MINIO_SECRET_KEY: ${v}`,
    (v: string) => `export DEPLOYER_PRIVATE_KEY=${v}`,
    (v: string) => `ENCRYPTION_KEY="${v}"`,
    (v: string) => `curl -H "X-Auth-Token: ${v}" https://cloud.example.com/v3`,
    (v: string) => `client-secret: ${v}`,
    (v: string) => `DB_PASS=${v}`,
    (v: string) => `SSH_KEY_PASSPHRASE=${v}`,
  ]) for (const form of [line, (v: string) => JSON.stringify({ stdout: `a\n${line(v)}\nb` })]) {
    expect(redact(form('abcd1234efgh'))).toBe(form(marker).replace('django-insecure-', ''));
  }
});

test('redacts the same names as structured keys', () => {
  for (const key of ['SECRET_KEY', 'secretKey', 'X-Auth-Token', 'DB_PASS', 'passphrase', 'access_key']) {
    expect(redactJsonStrings({ [key]: 'abcd1234efgh' }, cfg)).toEqual({ [key]: marker });
  }
});

test('keeps key file paths, types, calls and names that only look alike', () => {
  for (const text of [
    'JWT_PRIVATE_KEY=/etc/app/keys/jwt-2024.pem',
    'def sign(private_key: RSAPrivateKey) -> bytes:',
    'private_key = load_pem_private_key(data)',
    'AWS_ACCESS_KEY_ID=notasecretid1',
    'smoke_tests_pass = results.passed1',
    'primary_key=customer_id_2024',
    '--color-tokens: abcd1234efgh',
  ]) expect(redact(text)).toBe(text);
});

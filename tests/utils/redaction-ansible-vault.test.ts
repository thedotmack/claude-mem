import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const vault = '$ANSIBLE_VAULT;1.1;AES256\n' + '3a'.repeat(30) + '\n' + '4b'.repeat(30);

test('redacts Ansible Vault payloads', () => {
  const cases: Array<[before: string, after: string]> = [
    ['', ''],
    ['db_password: !vault | \n  ', '\nansible_port: 22'],
    ['{"content": "', '"}'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + vault + after)).toBe(`${before}<redacted type='ansible_vault'/>${after}`);
  }
  for (const text of [
    // A bare header (a docs mention) and base64 lines without one stay.
    '$ANSIBLE_VAULT;1.1;AES256',
    '$ANSIBLE_VAULT;1.0;AES256\n' + '3a'.repeat(30) + '\n' + '4b'.repeat(30),
    'sha256 ' + '3a'.repeat(30) + ' ' + '4b'.repeat(30),
  ]) expect(redact(text)).toBe(text);
});

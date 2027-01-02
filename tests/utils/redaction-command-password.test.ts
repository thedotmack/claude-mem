import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true, genericEnabled: true }).redacted;
const marker = "<redacted type='generic_password'/>";

test('the generic patterns redact a password given to a command', () => {
  for (const line of [
    (v: string) => `docker login -u me --password ${v} registry.example.com`,
    (v: string) => `createuser --db-password "${v}" --name app`,
    (v: string) => `sshpass -p '${v}' ssh deploy@example.com`,
    (v: string) => `mysql -h 127.0.0.1 -u root -p${v} shop -e "show tables"`,
    (v: string) => `cd app && mysqldump -uroot -p'${v}' shop > shop.sql`,
  ]) for (const form of [line, (v: string) => JSON.stringify({ command: `set -e\n${line(v)}` })]) {
    expect(redact(form('hunter2secret'))).toBe(form(marker));
  }
});

test('keeps variables, prompts, ports, help text and other commands', () => {
  for (const text of [
    'mysql -u root -p shop',
    'mysql -u root -p"$MYSQL_PASSWORD" shop',
    'mysql -u root -P3307 shop && mkdir -pv build/output',
    'mysql --protocol=tcp --port=3307 shop',
    'ssh -p2222 deploy@example.com',
    'docker login --password-stdin registry.example.com',
    'tool login --password --username=someone',
    '  --password PASSWORD   the account password',
    'sshpass -p "$SSH_PASS" ssh deploy@example.com',
  ]) expect(redact(text)).toBe(text);
});

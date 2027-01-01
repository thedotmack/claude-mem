import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true, genericEnabled: true }).redacted;

test('the generic patterns keep code that only names where a secret comes from', () => {
  for (const code of [
    'new Pool({ user: "app", password: process.env.DB_PASSWORD })',
    'const db_password = import.meta.env.DB_PASSWORD;',
    'DB_PASSWORD = os.environ["DB_PASSWORD"]',
    'createConnection({ password: config.database.password, port: 5432 })',
    'client_secret = settings.CLIENT_SECRET',
    'password = getpass.getpass("Password: ")',
    'const schema = z.object({ password: z.string().min(8) })',
    'reset_token = secrets.token_urlsafe(32)',
  ]) for (const text of [code, JSON.stringify({ content: code })]) expect(redact(text)).toBe(text);
});

test('the generic patterns still redact values that look a little like code', () => {
  for (const [key, value] of [
    ['DB_PASSWORD=', 'correct.horse.battery'],
    ['DB_PASSWORD=', 'abcdefgh(1'],
    ['password: ', 'my.password.99x'],
    ['AUTH_TOKEN="', 'vault.prod.token'],
    ['DB_PASSWORD=', 'os.environment'],
  ]) expect(redact(key + value)).not.toContain(value.slice(0, 8));
});

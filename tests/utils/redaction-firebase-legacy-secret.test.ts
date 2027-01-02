import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const secret = 'AAAA' + 'aB2cD9e' + ':' + 'Xy7zWq1AsDfGhJkLzxCvBnM3pQrStUvW5yHjKiLoPuYtReWqAsDfGhJkLzxCvBnM4pQrStUvW6yHjKiLoPuYtReWqAsDfGhJkLzxCvBnM7pQrStUvW8yHjKiLoPuYtReWqAsDf';

test('redacts a legacy Firebase database secret in a connection string', () => {
  expect(redact(`firebase.databaseURL = "https://proj.firebaseio.com?auth=${secret}"`)).toBe(
    `firebase.databaseURL = "https://proj.firebaseio.com?auth=<redacted type='firebase_legacy_secret'/>"`,
  );
  expect(redact('FIREBASE_DATABASE_SECRET=' + secret)).toContain(`<redacted type='firebase_legacy_secret'/>`);
});

test('leaves base64 blobs and short values alone', () => {
  for (const text of [
    'AAAA' + 'aB2cD9e' + ':' + 'Xy7zWq', // short suffix, not a secret
    'AAAA' + 'aB2cD9e' + ':' + 'a'.repeat(60), // below the 100-character floor
  ]) expect(redact(text)).toBe(text);
});

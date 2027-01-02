import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts raw Google OAuth refresh tokens', () => {
  const token = '1//' + 'aB3cD4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5A6B7C8';
  // Bare (no key name around it), as when a dumped credential file or a
  // pasted `gcloud` output reaches stored tool I/O.
  expect(redact('token=' + token)).toContain(`<redacted type='google_refresh_token'/>`);
  expect(redact(' ' + token + ' ')).toContain(`<redacted type='google_refresh_token'/>`);
  for (const text of [
    '1//refresh', // the short placeholder in code samples
    'v1//2026/01/02', // not a token shape
    '1//' + 'a'.repeat(30), // below the floor
    'iVBOR/1//' + 'aB3cD4eF5gH6'.repeat(4), // a run inside base64 text
  ]) expect(redact(text)).toBe(text);
});

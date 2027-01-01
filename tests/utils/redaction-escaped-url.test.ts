import { expect, test } from 'bun:test';
import { redactSensitive, scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts the password of a URL whose slashes are escaped, as PHP writes JSON', () => {
  const php = (password: string) => String.raw`{"url":"mysql:\/\/app:${password}@db.internal:3306\/shop","site":"https:\/\/acme.example:8443\/a@b"}`;
  const captured = (password: string) => JSON.stringify({ stdout: php(password) });
  for (const text of [php, captured]) {
    expect(redact(text('hunter2secret'))).toBe(text("<redacted type='url_credentials'/>"));
    expect(scrubSecretsToKindMarkers(text('hunter2secret'))).toBe(text('[REDACTED:PASSWORD]'));
  }
});

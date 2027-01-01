import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts bare Meta Graph API access tokens', () => {
  const token = 'EAA' + 'JBsbCmS80BO4hZBf5xYKFaFW7kVMNxAWzIInZB7q1PuZCLiEqKh3gZDZD';
  for (const text of [
    `curl -H "Authorization: Bearer ${token}" https://graph.facebook.com/v27.0/me`,
    `https://graph.facebook.com/v27.0/act?access_token=${token}`,
    `{"accessToken": "${token}"}`,
  ]) {
    expect(redact(text)).toContain(`<redacted type='meta_access_token'/>`);
  }
  for (const text of [
    'EAAb', // far below the floor
    'EAA' + 'a'.repeat(20), // below the floor
    'MEAA' + 'a'.repeat(60), // the prefix must start the token
  ]) expect(redact(text)).toBe(text);
});

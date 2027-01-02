import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const b64line = (c: string) => (c.repeat(2) + 'a1B+').repeat(4).slice(0, 64); // 64 base64 chars

test('redacts the private lines of a PuTTY PPK', () => {
  const ppk = [
    'PuTTY-User-Key-File-3: ssh-rsa',
    'Encryption: none',
    'Comment: work-key',
    'Public-Lines: 6',
    b64line('P'), b64line('Q'), b64line('R'), b64line('S'), b64line('T'), b64line('U'),
    'Private-Lines: 4',
    b64line('V'), b64line('W'), b64line('X'), b64line('Y'),
    'Private-MAC: a1b2c3d4e5f60718293a4b5c6d7e8f90',
  ].join('\n');
  expect(redact(ppk)).toBe(
    ppk.slice(0, ppk.indexOf('Private-Lines: 4')) + "<redacted type='putty_ppk'/>" + '\nPrivate-MAC: a1b2c3d4e5f60718293a4b5c6d7e8f90'
  );
  // A bare "Private-Lines" mention without base64 lines stays.
  expect(redact('see the Private-Lines header in the spec')).toBe('see the Private-Lines header in the spec');
});

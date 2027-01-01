import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const marker = "<redacted type='private_key_pem'/>";

test.each(['SIGSTORE', 'COSIGN'])('redacts a private key made by cosign (%s)', (name) => {
  const begin = `-----BEGIN ENCRYPTED ${name} PRIVATE ` + 'KEY-----';
  const body = `${'eyJrZGYi'.repeat(8)}\n`.repeat(8);
  const key = `${begin}\n${body}-----END ENCRYPTED ${name} PRIVATE KEY-----`;
  expect(redact(`$ cat cosign.key\n${key}\ndone`)).toBe(`$ cat cosign.key\n${marker}\ndone`);
  // Output cut before the END line, and a field too long for one pass.
  expect(redact(`${begin}\n${body}`)).toBe(`${marker}\n`);
  const long = redact(`${'log line\n'.repeat(130_000)}${key}\ndone`);
  expect(long.endsWith(`log line\n${marker}\ndone`)).toBe(true);
  const pub = `-----BEGIN PUBLIC KEY-----\n${body}-----END PUBLIC KEY-----`;
  expect(redact(pub)).toBe(pub);
});

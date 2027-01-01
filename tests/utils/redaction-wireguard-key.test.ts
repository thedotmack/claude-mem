import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const KEY = 'aB3+dE6/gH'.repeat(4) + 'jKA=';
const MARKER = "<redacted type='wireguard_key'/>";

test('redacts the private and preshared keys of a WireGuard config and keeps the rest', () => {
  const config = (key: string) => [
    '[Interface]', 'Address = 10.0.0.2/32', `PrivateKey = ${key}`, '',
    '[Peer]', `PublicKey = ${KEY}`, `PresharedKey=${key}`, 'AllowedIPs = 0.0.0.0/0', '',
  ].join('\n');
  expect(redact(config(KEY))).toBe(config(MARKER));
  // As a captured tool response arrives: JSON text.
  expect(redact(JSON.stringify({ stdout: config(KEY) }))).toBe(JSON.stringify({ stdout: config(MARKER) }));
  expect(redact(`privateKey: "${KEY}"`)).toBe(`privateKey: "${MARKER}"`);

  for (const text of [`peer: ${KEY}`, 'PrivateKey = <your private key>', 'PrivateKey = crypto.createPrivateKey(pem)']) expect(redact(text)).toBe(text);
});

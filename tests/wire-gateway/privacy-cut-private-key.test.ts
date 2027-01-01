import { expect, it } from 'bun:test';
import { findSecretSpans, scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';

const begin = '-----BEGIN RSA PRIVATE ' + 'KEY-----';
const line = 'MIIEowIB'.repeat(8);

it('scrubs a private key that was cut before its END line', () => {
  expect(scrubSecretsToKindMarkers(`$ head -3 key.pem\n${begin}\n${line}\n${line}\n$ ls`))
    .toBe('$ head -3 key.pem\n[REDACTED:PRIVATE_KEY]\n$ ls');
  // In a JSON string, and after a whole key.
  expect(scrubSecretsToKindMarkers(JSON.stringify({ stdout: `${begin}\n${line}\n${line}` }))).toBe('{"stdout":"[REDACTED:PRIVATE_KEY]"}');
  expect(scrubSecretsToKindMarkers(`${begin}\n${line}\n-----END RSA PRIVATE KEY-----\nnext\n${begin}\n${line}\n`))
    .toBe('[REDACTED:PRIVATE_KEY]\nnext\n[REDACTED:PRIVATE_KEY]\n');
});

it('keeps text that only names the BEGIN line', () => {
  expect(findSecretSpans(`The file starts with ${begin} and then the key.`)).toEqual([]);
});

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

it('does not swallow intervening prose or code when a cut key or bare BEGIN precedes a complete key', () => {
  const ecBegin = '-----BEGIN EC PRIVATE ' + 'KEY-----';
  const ecEnd = '-----END EC PRIVATE ' + 'KEY-----';
  const completeKey = `${ecBegin}\n${line}\n${ecEnd}`;

  const cutThenComplete = `${begin}\n${line}\n\nkeep this conversation text\nconst answer = 42;\n\n${completeKey}`;
  expect(scrubSecretsToKindMarkers(cutThenComplete))
    .toBe('[REDACTED:PRIVATE_KEY]\n\nkeep this conversation text\nconst answer = 42;\n\n[REDACTED:PRIVATE_KEY]');

  const proseThenComplete = `The file starts with ${begin} and then:\n${completeKey}`;
  expect(scrubSecretsToKindMarkers(proseThenComplete))
    .toBe(`The file starts with ${begin} and then:\n[REDACTED:PRIVATE_KEY]`);
});

it('keeps no line of a cut key in a layout the cut-key pattern does not know, before a complete key', () => {
  const completeKey = `${begin}\n${line}\n${begin.replace('BEGIN', 'END')}`;
  for (const cutKey of [
    `${begin}\n  ${line}\n  ${line}`, // indented, as in YAML
    `1\t${begin}\n2\t${line}\n3\t${line}`, // numbered, as a file read prints it
    `${begin}\n${line}\n${line.slice(0, 30)}`, // the last line cut short
  ]) {
    expect(scrubSecretsToKindMarkers(`${cutKey}\nother output\n${completeKey}`)).not.toContain(line.slice(0, 30));
  }
});

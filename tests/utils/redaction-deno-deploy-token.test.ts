import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Deno Deploy personal access tokens', () => {
  const token = 'ddp_' + 'a1B2c3D4'.repeat(4) + 'abcd'; // 36 trailing chars
  expect(token.slice(4)).toHaveLength(36);
  for (const [before, after] of [
    ['DENO_DEPLOY_TOKEN=', '\n'],
    ['DEPLOY_ACCESS_TOKEN=', '\n'],
    ['deploy --token ', ' --prod\n'],
    ['"token":"', '"}'],
  ] as const) {
    expect(redact(before + token + after)).toBe(`${before}<redacted type='deno_deploy_token'/>${after}`);
  }
  for (const text of [
    'ddp_' + 'a'.repeat(35), // one short
    'ddp_' + 'a'.repeat(37), // one long: not a fixed-length token
    'an odd ddpart entry',
    'xddp_' + 'a'.repeat(36), // prefix is not word-bounded
  ]) {
    expect(redact(text)).toBe(text);
  }
});

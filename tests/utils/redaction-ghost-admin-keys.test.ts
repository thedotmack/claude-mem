import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

const uuid = 'f4c29e51-2b7a-4c9d-8e1f-0a3b5c7d9e11';
const key = uuid + ':' + 'a1b2c3d4e5f60718';

test('redacts Ghost Admin API keys', () => {
  const cases: Array<[before: string, after: string]> = [
    ['GHOST_ADMIN_API_KEY=', '\n'],
    ['{"admin_api_key": "', '"}'],
    ['ghost admin key ', ' in a staff settings dump'],
  ];
  for (const [before, after] of cases) {
    expect(redact(before + key + after)).toBe(`${before}<redacted type='ghost_admin_key'/>${after}`);
  }
  for (const text of [
    // A bare UUID, a 15-hex suffix and a word suffix stay.
    uuid,
    uuid + ':' + 'a1b2c3d4e5f6071',
    uuid + ':fx',
    uuid + ':notahexsuffix',
  ]) expect(redact(text)).toBe(text);
});

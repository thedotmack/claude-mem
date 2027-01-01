import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;
const key = 'df4385c2-33de-e423-4134-ca1f7b3ea8b7:fx';

test('redacts DeepL API free keys', () => {
  for (const text of [
    `DEEPL_API_KEY=${key}`,
    `curl -H "Authorization: DeepL-Auth-Key ${key}" https://api-free.deepl.com/v2/translate`,
    `{"authKey": "${key}"}`,
  ]) {
    expect(redact(text)).toContain(`<redacted type='deepl_key'/>`);
  }
  for (const text of [
    'df4385c2-33de-e423-4134-ca1f7b3ea8b7', // a plain UUID, no key tail
    'df4385c2-33de-e423-4134-ca1f7b3ea8b7:de', // not the DeepL free suffix
  ]) expect(redact(text)).toBe(text);
});

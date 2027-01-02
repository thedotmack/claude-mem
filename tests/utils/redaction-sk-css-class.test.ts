import { expect, test } from 'bun:test';
import { redactSensitive, scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('keeps CSS classes that start with sk-, which are not OpenAI keys', () => {
  for (const text of [
    '#sk-container-id-1 label.sk-toggleable__label-arrow:before {content: "▸";}',
    '<div class="sk-fading-circle-container-wrapper"><div class="sk-loading-indicator-inner-dots">',
  ]) {
    expect(redact(text)).toBe(text);
    expect(scrubSecretsToKindMarkers(text)).toBe(text);
  }
});

test('still redacts an sk- key, whatever its separators', () => {
  for (const key of ['sk-' + 'proj-' + 'AbCdEfGhIjKlMnOpQrStUv', 'sk-' + 'or-v1-' + '0a1b2c3d4e'.repeat(3), 'sk-' + 'abcdefghij'.repeat(3)]) {
    expect(redact(`key ${key} end`)).toBe("key <redacted type='openai_key'/> end");
    expect(scrubSecretsToKindMarkers(`key ${key} end`)).toBe('key [REDACTED:API_KEY] end');
  }
});

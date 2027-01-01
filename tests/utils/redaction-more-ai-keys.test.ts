import { expect, test } from 'bun:test';
import { redactSensitive } from '../../src/utils/redaction.js';

const redact = (text: string) => redactSensitive(text, { enabled: true }).redacted;

test('redacts Together, Jina, Cursor, Voyage and W&B keys', () => {
  const cases: Array<[type: string, secret: string, before: string, after: string]> = [
    ['together_key', 'tg' + 'p_v1_' + 'a1B2-c_'.repeat(6) + 'Z', 'TOGETHER_API_KEY=', '\n'],
    ['jina_key', 'ji' + 'na_' + 'a1B2c3'.repeat(10), '{"JINA_API_KEY":"', '"}'],
    ['cursor_key', 'ke' + 'y_' + '0a1b2c3d'.repeat(8), 'CURSOR_API_KEY=', '\n'],
    ['voyage_key', 'p' + 'a-' + 'a1B2-c_'.repeat(6) + 'Z', 'VOYAGE_API_KEY=', '\n'],
    ['wandb_key', 'wan' + 'db_v1_' + 'a1B2c3d'.repeat(11), 'wandb login ', '\n'],
  ];
  for (const [type, secret, before, after] of cases) {
    expect(redact(before + secret + after)).toBe(`${before}<redacted type='${type}'/>${after}`);
  }
  for (const text of [
    'jina_embeddings_v3', 'key_' + 'a'.repeat(32), 'pa-' + 'long-kebab-case-name-'.repeat(3).slice(0, 43), 'wandb_v1_runs',
  ]) expect(redact(text)).toBe(text);
});

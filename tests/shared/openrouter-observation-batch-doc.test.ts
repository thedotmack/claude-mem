import { readFileSync } from 'node:fs';
import { expect, it } from 'bun:test';

// The OpenRouter provider gained an opt-in observation batch setting; these
// docs are the only place an operator can find it, so each one is pinned.
const TABLES: Record<string, { fields: number; defaultIndex: number }> = {
  'docs/public/configuration.mdx': { fields: 3, defaultIndex: 2 },
  'docs/public/usage/openrouter-provider.mdx': { fields: 4, defaultIndex: 3 },
};
for (const [path, shape] of Object.entries(TABLES)) {
  it(`documents the OpenRouter observation batch setting in ${path}`, () => {
    const source = readFileSync(path, 'utf8');
    expect(source).toContain('CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE');
    expect(source).toContain('1–32');
    const row = source.split('\n').find(line => line.startsWith('| `CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE` |'));
    expect(row).toBeString();
    const cells = row!.split('|');
    expect(cells).toHaveLength(shape.fields + 2); // outer pipes plus one per field
    expect(cells[shape.defaultIndex].trim()).toBe('`1`');
  });
}

it('no longer claims OpenRouter has no batching', () => {
  const source = readFileSync('docs/public/usage/openai-compatible-provider.mdx', 'utf8');
  expect(source).not.toMatch(/Gemini\/OpenRouter are\s+unchanged/);
  expect(source).toContain('CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE');
  // A media-bearing event ends a batch on both providers.
  for (const path of ['docs/public/usage/openai-compatible-provider.mdx', 'docs/public/usage/openrouter-provider.mdx']) {
    expect(readFileSync(path, 'utf8')).toContain('event carrying images also waits for its own turn');
  }
});

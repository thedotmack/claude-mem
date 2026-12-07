import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const publicDocs = (dir = 'docs/public'): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? publicDocs(join(dir, entry.name)) : entry.name.endsWith('.mdx') ? [join(dir, entry.name)] : []);

describe('openrouter naming documentation', () => {
  const provider = readFileSync('docs/public/usage/openrouter-provider.mdx', 'utf-8');
  const configuration = readFileSync('docs/public/configuration.mdx', 'utf-8');
  const compat = readFileSync('docs/public/usage/openai-compatible-provider.mdx', 'utf-8');

  it('defines the four names and the canonical/legacy pair', () => {
    for (const term of ['OpenRouter (the service)', 'slot `openrouter`', 'gateway cmem.ai', 'custom endpoint']) {
      expect(provider).toContain(term);
    }
    expect(configuration).toContain('CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL');
    expect(configuration).toContain('CLAUDE_MEM_OPENROUTER_BASE_URL');
    expect(configuration).toMatch(/legacy|alias/i);
    expect(provider).toContain('CLAUDE_MEM_OPENROUTER_SLOT_MODEL');
    expect(compat).toContain('CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL');
  });

  it('uses canonical keys everywhere outside the alias note', () => {
    for (const file of publicDocs()) {
      for (const line of readFileSync(file, 'utf-8').split('\n')) {
        if (!line.includes('CLAUDE_MEM_OPENROUTER_') || /legacy|alias|renamed|previous name/i.test(line)) continue;
        expect(line).not.toMatch(/CLAUDE_MEM_OPENROUTER_(?!SLOT_)/);
      }
    }
    expect(provider).not.toMatch(/only (reaches|works with) openrouter\.ai/i);
  });
});

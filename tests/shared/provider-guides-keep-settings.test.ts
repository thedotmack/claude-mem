import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

// The installer saves settings.json (provider, Cloud Sync connection, other choices)
// before a reader reaches these steps, so no guide may write over the file.
const GUIDES = [
  'docs/public/antigravity-cli/setup.mdx',
  'docs/public/cursor/gemini-setup.mdx',
  'docs/public/cursor/openrouter-setup.mdx',
];

for (const path of GUIDES) {
  it(`${path} does not overwrite settings.json`, () => {
    expect(readFileSync(path, 'utf8')).not.toMatch(/>\s*~\/\.claude-mem\/settings\.json/);
  });
}

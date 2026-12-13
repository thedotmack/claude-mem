import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

it('ships no Chroma sidecar code in src', () => {
  const remaining = [...new Bun.Glob('src/**/*.{ts,tsx,js,cjs,mjs,html}').scanSync()]
    .filter(file => !file.includes('/node_modules/'))
    .filter(file => ![
      'src/shared/SettingsDefaultsManager.ts',
      'src/npx-cli/commands/chroma-cleanup.ts',
      // Ends processes an older version left behind; it starts none.
      'src/supervisor/index.ts',
      'src/supervisor/orphan-chroma-sweep.ts',
    ].includes(file))
    .filter(file => /chroma-mcp|ChromaSync|ChromaMcpManager/i.test(readFileSync(file, 'utf8')))
    .sort();
  expect(remaining).toEqual([]);
});

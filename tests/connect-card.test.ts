import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const card = readFileSync(join(root, 'connect.js'), 'utf8');

it('ships in the npm package, so the one-line script address works', () => {
  expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).files).toContain('connect.js');
});

it('names only apps the installer knows', () => {
  const known = readFileSync(join(root, 'src/npx-cli/commands/ide-detection.ts'), 'utf8');
  const ides = [...card.matchAll(/ide: '([^']+)'/g)].map(match => match[1]);
  expect(ides.length).toBeGreaterThan(15);
  for (const ide of ides) expect(known).toContain(`id: '${ide}'`);
});

it('keeps links plain, holds no keys and can sit inside a template string', () => {
  expect(card).not.toMatch(/utm_|[?&]from=|cm_pro_|cm_oat_/);
  expect(card).not.toMatch(/`|\$\{/);
  expect(card).not.toMatch(/\bfetch\(|XMLHttpRequest|sendBeacon/);
});

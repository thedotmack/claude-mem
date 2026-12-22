import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

it('ships the settings metadata endpoint and preset UI in the installed bundles', () => {
  const worker = read('plugin/scripts/worker-service.cjs');
  const viewer = read('plugin/ui/viewer-bundle.js').replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const shell = read('plugin/ui/viewer.html');

  expect(worker.includes('/api/settings/metadata'), '/api/settings/metadata').toBe(true);
  expect(worker.includes('clearableSecretKeys'), 'clearableSecretKeys').toBe(true);
  expect(viewer.includes('/api/settings/metadata'), '/api/settings/metadata').toBe(true);
  expect(viewer.includes('Preview preset'), 'Preview preset').toBe(true);
  expect(viewer.includes('次のセッションに引き継ぐ内容'), '次のセッションに引き継ぐ内容').toBe(true);
  expect(viewer.includes('CLAUDE_MEM_SEARCH_RECENCY_DAYS'), 'CLAUDE_MEM_SEARCH_RECENCY_DAYS').toBe(true);
  expect(viewer.includes('Search by meaning is ready'), 'Search by meaning is ready').toBe(true);
  expect(shell.includes('.settings-presets'), '.settings-presets').toBe(true);
});

it('configuration describes draft confirmation and restart boundaries', () => {
  const configuration = read('docs/public/configuration.mdx');
  expect(configuration.includes('GET /api/settings/metadata'), 'GET /api/settings/metadata').toBe(true);
  expect(configuration.includes('POST /api/settings'), 'POST /api/settings').toBe(true);
  expect(configuration.includes('Preview preset'), 'Preview preset').toBe(true);
  expect(configuration.includes('Apply to draft'), 'Apply to draft').toBe(true);
  expect(configuration.includes('GET /restart'), 'GET /restart').toBe(true);
  expect(configuration.includes('same-origin'), 'same-origin').toBe(true);
  expect(configuration.includes('Settings → Privacy → Share file previews in Review Stack'), 'Settings → Privacy → Share file previews in Review Stack').toBe(true);
});

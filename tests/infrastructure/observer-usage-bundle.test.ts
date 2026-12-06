import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

it('ships the usage route and both panels in the installed bundles', () => {
  const bundled = (file: string) => readFileSync(resolve(import.meta.dir, '../../plugin', file), 'utf8');
  const worker = bundled('scripts/worker-service.cjs');
  const viewer = bundled('ui/viewer-bundle.js');
  const html = bundled('ui/viewer.html');
  // Avoid putting multi-megabyte bundles in the test failure message.
  expect(worker.includes('/api/observer/usage')).toBe(true);
  expect(viewer.includes('/api/observer/usage')).toBe(true);
  expect(viewer.includes('data-observer-usage')).toBe(true);
  for (const variant of ['compact', 'full']) expect(html.includes(`[data-observer-usage="${variant}"]`)).toBe(true);
  expect(/推定費用|\\u63a8\\u5b9a\\u8cbb\\u7528/i.test(viewer)).toBe(true);
});

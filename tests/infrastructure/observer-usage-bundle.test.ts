import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-compiler-api';

it('keeps observer usage formatting free of nested ternaries', () => {
  const path = resolve(import.meta.dir, '../../src/ui/viewer/components/ObserverUsagePanel.tsx');
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const nested: string[] = [];
  const visit = (node: ts.Node, insideTernary: boolean): void => {
    const ternary = ts.isConditionalExpression(node);
    if (ternary && insideTernary) nested.push(node.getText(source));
    ts.forEachChild(node, child => visit(child, insideTernary || ternary));
  };
  visit(source, false);
  expect(nested).toEqual([]);
});

it('ships the usage route and both panels in the installed bundles', () => {
  const bundled = (file: string) => readFileSync(resolve(import.meta.dir, '../../plugin', file), 'utf8');
  const worker = bundled('scripts/worker-service.cjs');
  const viewer = bundled('ui/viewer-bundle.js');
  const html = bundled('ui/viewer.html');
  // Avoid putting multi-megabyte bundles in the test failure message.
  expect(worker.includes('/api/observer/usage')).toBe(true);
  expect(viewer.includes('/api/observer/usage')).toBe(true);
  expect(viewer.includes('data-observer-usage')).toBe(true);
  expect(viewer.includes('Ways to lower this')).toBe(true);
  expect(html.includes('.observer-usage-savings')).toBe(true);
  for (const variant of ['compact', 'full']) expect(html.includes(`[data-observer-usage="${variant}"]`)).toBe(true);
  expect(/推定費用|\\u63a8\\u5b9a\\u8cbb\\u7528/i.test(viewer)).toBe(true);
});

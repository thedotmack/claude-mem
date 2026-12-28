// The how-to graph used in tests is a test fixture only. Nothing that ships
// (src/, plugin/, cowork/) may name it, read it, or carry its text, and nothing
// but the import route, and the owner's own me.md once they put it in top of
// mind, may load a graph into anyone's memory. The top-of-mind model calls use
// the shared model setting, never a dated model id.
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../..');
const SHIPPED = ['src', 'plugin', 'cowork'];

/** Lines in shipped files that contain `needle` exactly (git grep -F). */
function shippedLinesWith(needle: string, paths: string[] = SHIPPED): string[] {
  const result = spawnSync('git', ['grep', '-n', '-I', '-F', '-e', needle, '--', ...paths], { cwd: root, encoding: 'utf-8' });
  // git grep exits 1 when nothing matches; anything else means the search failed.
  expect([0, 1]).toContain(result.status);
  return result.stdout.split('\n').filter(Boolean);
}

function shippedLinesMatching(pattern: string, paths: string[]): string[] {
  const result = spawnSync('git', ['grep', '-n', '-I', '-E', '-e', pattern, '--', ...paths], { cwd: root, encoding: 'utf-8' });
  expect([0, 1]).toContain(result.status);
  return result.stdout.split('\n').filter(Boolean);
}

describe('the how-to graph fixture stays a test fixture', () => {
  it('is never named in src/, plugin/ or cowork/', () => {
    expect(shippedLinesWith('owner-how-to')).toEqual([]);
    expect(shippedLinesWith('fixtures/top-of-mind')).toEqual([]);
    expect(shippedLinesWith('example-how-to')).toEqual([]);
  });

  it('carries none of its rule or step texts into src/, plugin/ or cowork/', () => {
    const graph = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/top-of-mind/example-how-to.json'), 'utf8')) as {
      nodes: Array<{ text?: string | null }>; rules: Array<{ text: string }>;
    };
    const texts = [...graph.rules.map(rule => rule.text), ...graph.nodes.map(node => node.text ?? '')]
      .filter(text => text.length >= 25);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect({ text, lines: shippedLinesWith(text) }).toEqual({ text, lines: [] });
  });

  it('is never imported by shipped code', () => {
    expect(shippedLinesMatching(String.raw`from ['"][./]*tests/`, ['src'])).toEqual([]);
  });

  it('is loaded into memory only by the import route and the owner\'s own me.md', () => {
    const callers = shippedLinesWith('importTopOfMindGraph(', ['src'])
      .filter(line => !line.startsWith('src/services/top-of-mind/import-graph.ts:'));
    expect([...new Set(callers.map(line => line.split(':')[0]))].sort()).toEqual([
      'src/services/personal-ai/top-of-mind-link.ts',
      'src/services/worker/http/routes/TopOfMindRoutes.ts',
    ]);
  });
});

describe('top of mind asks the shared model', () => {
  it('names no dated model id', () => {
    const dated = String.raw`(claude-[a-z0-9.-]*-20[0-9]{6}|deepseek-[a-z0-9.-]*-[0-9]{4}\b)`;
    expect(shippedLinesMatching(dated, ['src/services/top-of-mind'])).toEqual([]);
  });
});

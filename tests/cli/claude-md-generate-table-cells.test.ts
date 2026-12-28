import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

// #7823: the folder CLAUDE.md table took observation titles as they were, so a
// `|` in a title added a column and a line break split the row.
const seed = `
  const id = store.createSDKSession('content-cells', project, 'prompt');
  store.ensureMemorySessionIdRegistered(id, 'memory-cells');
  for (const title of ['Accept string | null in parse()', 'Line one\\nLine two']) {
    store.storeObservation('memory-cells', project, {
      type: 'feature', title, subtitle: null, narrative: 'native fixture',
      facts: [], concepts: [], files_read: ['src/a.ts'], files_modified: []
    }, 1, 0, 100);
  }
`;

function observationRows(project: string): string[] {
  const claudeMd = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
  return claudeMd.split('\n').filter(line => line.startsWith('| #'));
}

function cells(row: string): string[] {
  return row.slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim());
}

describe('claude-mem generate keeps each observation on one table row', () => {
  it('escapes a pipe and joins a line break in the title', () => {
    const rows = observationRows(generateIn({ files: ['src/a.ts'], seed }));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(cells(row)).toHaveLength(5);
    expect(rows.map(row => cells(row)[3]).sort()).toEqual([
      'Accept string \\| null in parse()',
      'Line one Line two',
    ]);
    // Spawns Bun and runs every migration on a fresh database: well past the
    // 5s default on a slow runner.
  }, 30_000);

  it('also holds for `npm run claude-md:regenerate`', () => {
    const rows = observationRows(generateIn({ files: ['src/a.ts'], writer: 'regenerate', seed }));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(cells(row)).toHaveLength(5);
    expect(rows.map(row => cells(row)[3]).sort()).toEqual([
      'Accept string \\| null in parse()',
      'Line one Line two',
    ]);
  }, 30_000);
});

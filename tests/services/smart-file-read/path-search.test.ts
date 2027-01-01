import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { searchCodebase, formatSearchResults } from '../../../src/services/smart-file-read/search.js';
import { resolveSearchTarget } from '../../../src/services/smart-file-read/workspace-path.js';

async function searchFiles(files: Record<string, string>, query: string, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'smart-search-path-'));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      mkdirSync(join(dir, dirname(relativePath)), { recursive: true });
      writeFileSync(join(dir, relativePath), content);
    }
    return await searchCodebase(dir, query, options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const billingFiles = {
  'billing/invoice-ledger.js': 'export function salutation() { return 1; }\n',
  'billing/receipt.js': 'export function render() { return 2; }\n',
};
const search = (query: string, options = {}) => searchFiles(billingFiles, query, options);

describe('smart search path matches', () => {
  test('lists a filename match on one line when no symbol name matches', async () => {
    const result = await search('invoice-ledger');
    expect(result.matchingFiles.map(file => file.filePath)).toEqual([join('billing', 'invoice-ledger.js')]);
    expect(result.foldedFiles).toEqual([]);
    expect(result.matchingSymbols).toEqual([]);
    expect(result.tokenEstimate).toBe(0);
    const [file] = result.matchingFiles;
    expect(file.language).toBe('javascript');
    expect(file.totalLines).toBe(2);
    expect(file.foldedTokenEstimate).toBeGreaterThan(0);
    const output = formatSearchResults(result, 'invoice-ledger');
    expect(output).toContain('0 symbol matches; 0 matched files (~0 tokens for folded view); 1 file matched by path only');
    expect(output).toContain('── Matching Files ──');
    expect(output).toContain(`  ${join('billing', 'invoice-ledger.js')} (javascript, 2 lines, ~${file.foldedTokenEstimate} tokens folded) — smart_outline to expand`);
    expect(output).not.toContain('── Folded File Views ──');
    expect(output).not.toContain('📁');
  }, 120000);
  test('lists directory matches within the requested result limit', async () => {
    const result = await search('billing', { maxResults: 1 });
    expect(result.matchingFiles).toHaveLength(1);
    expect(result.matchingFiles[0].filePath).toStartWith(`billing${sep}`);
    expect(result.foldedFiles).toEqual([]);
    expect(result.matchingSymbols).toEqual([]);
    expect(formatSearchResults(result, 'billing')).toContain(result.matchingFiles[0].filePath);
  }, 120000);
  test('continues returning symbol matches and their folded files', async () => {
    const result = await search('salutation');
    expect(result.foldedFiles.map(file => file.filePath)).toEqual([join('billing', 'invoice-ledger.js')]);
    expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['salutation']);
    expect(result.matchingFiles).toEqual([]);
    expect(formatSearchResults(result, 'salutation')).not.toContain('── Matching Files ──');
  }, 120000);
  test('continues applying an explicit file pattern', async () => {
    const result = await search('invoice-ledger', { filePattern: 'receipt' });
    expect(result.foldedFiles).toEqual([]);
    expect(result.matchingFiles).toEqual([]);
    expect(result.totalFilesScanned).toBe(1);
  }, 120000);
  test('reads a file pattern with a * as a glob', async () => {
    const files = Object.fromEntries([
      'src/a.ts', 'src/a.test.ts', 'src/ui/b.tsx', 'src/ui/deep/c.ts', 'lib/a,b.js', 'app/[id]/page.ts',
    ].map(path => [`shop/${path}`, 'const x = 1;\n']));
    const paths = async (filePattern: string) =>
      (await searchFiles(files, 'shop', { filePattern, skipSymbolExtraction: true })).matchingFiles.map(file => file.filePath.split(sep).slice(1).join('/')).sort();
    expect(await paths('*.TS')).toEqual(['app/[id]/page.ts', 'src/a.test.ts', 'src/a.ts', 'src/ui/deep/c.ts']);
    expect(await paths('*.test.ts')).toEqual(['src/a.test.ts']);
    expect(await paths('./src/*.ts')).toEqual(['src/a.test.ts', 'src/a.ts']);
    expect(await paths('src/**/*.{ts,tsx}')).toEqual(['src/a.test.ts', 'src/a.ts', 'src/ui/b.tsx', 'src/ui/deep/c.ts']);
    expect(await paths('ui\\**')).toEqual(['src/ui/b.tsx', 'src/ui/deep/c.ts']);
    expect(await paths('a,*.js')).toEqual(['lib/a,b.js']);
    expect(await paths('[id]/*.ts')).toEqual(['app/[id]/page.ts']);
    // Without a *, still any part of the path.
    expect(await paths('src/ui')).toEqual(['src/ui/b.tsx', 'src/ui/deep/c.ts']);
  }, 120000);
  test('does not return files for an unmatched query', async () => {
    const result = await search('zzzzqqqq');
    expect(result.foldedFiles).toEqual([]);
    expect(result.matchingFiles).toEqual([]);
    expect(result.matchingSymbols).toEqual([]);
    expect(formatSearchResults(result, 'zzzzqqqq')).toContain('No matching symbols or files found.');
  }, 120000);
  // "bng" is a subsequence of "billing", not a substring. Fuzzy path hits would
  // flood common words ("store" fuzzily matches most paths in a large repo).
  test('a fuzzy-only path subsequence is not a path match', async () => {
    const result = await search('bng');
    expect(result.foldedFiles).toEqual([]);
    expect(result.matchingFiles).toEqual([]);
  }, 120000);
  test('a query with no searchable parts lists no files', async () => {
    const result = await search(' / ');
    expect(result.matchingFiles).toEqual([]);
  }, 120000);
});

test('keeps symbol files folded and lists other path hits on one line each', async () => {
  const files = {
    'billing/a.js': 'export function salutation() { return 1; }\n',
    'billing/z.js': 'export function billingReport() { return 2; }\n',
  };
  const one = await searchFiles(files, 'billing', { maxResults: 1 });
  expect(one.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['billingReport']);
  expect(one.foldedFiles.map(file => file.filePath)).toEqual([join('billing', 'z.js')]);
  expect(one.matchingFiles.map(file => file.filePath)).toEqual([join('billing', 'a.js')]);
  const two = await searchFiles(files, 'billing', { maxResults: 2 });
  expect(two.foldedFiles.map(file => file.filePath)).toEqual([join('billing', 'z.js')]);
  expect(two.matchingFiles.map(file => file.filePath)).toEqual([join('billing', 'a.js')]);
  const symbolFiles = new Set(two.matchingSymbols.map(symbol => symbol.filePath));
  expect(two.foldedFiles.every(file => symbolFiles.has(file.filePath))).toBe(true);
  expect(two.tokenEstimate).toBe(two.foldedFiles[0].foldedTokenEstimate);
  const output = formatSearchResults(two, 'billing');
  expect(output).toContain('1 symbol match; 1 matched file');
  expect(output).toContain('1 file matched by path only');
  expect(output.indexOf('── Folded File Views ──')).toBeLessThan(output.indexOf('── Matching Files ──'));
  expect(output.match(/📁/g)).toHaveLength(1);
}, 120000);

test('says how many matches max_results left out', async () => {
  const files = {
    'billing/a.js': 'export function salutation() { return 1; }\n',
    'billing/b.js': 'export function render() { return 2; }\n',
    'billing/z.js': 'export function billingReport() { return 3; }\nexport function billingTotal() { return 4; }\n',
  };
  const cut = await searchFiles(files, 'billing', { maxResults: 1 });
  expect(cut.matchingSymbols).toHaveLength(1);
  expect(cut.matchingFiles).toHaveLength(1);
  expect(formatSearchResults(cut, 'billing')).toMatch(/1 of 2 symbol matches; 1 matched file .*; 1 of 2 files matched by path only/);
  const whole = await searchFiles(files, 'billing', { maxResults: 2 });
  expect(whole.matchingSymbols).toHaveLength(2);
  expect(formatSearchResults(whole, 'billing')).toMatch(/   2 symbol matches; 1 matched file .*; 2 files matched by path only/);
}, 120000);

test('a search path can be one file, and one that does not exist is an error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'smart-search-target-'));
  try {
    writeFileSync(join(dir, 'a.js'), 'export function render() { return 1; }\n');
    writeFileSync(join(dir, 'b.js'), 'export function render() { return 2; }\n');
    const { rootDir, onlyFile } = await resolveSearchTarget(join(dir, 'a.js'), 'a.js');
    const result = await searchCodebase(rootDir, 'render', { onlyFile });
    expect(result.totalFilesScanned).toBe(1);
    expect(result.matchingSymbols.map(symbol => symbol.filePath)).toEqual(['a.js']);
    expect(await resolveSearchTarget(dir, '.')).toEqual({ rootDir: dir });
    await expect(resolveSearchTarget(join(dir, 'gone'), 'src/gone')).rejects.toThrow('No such file or directory: src/gone');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

test('ranks file-name hits above directory-only hits before capping', async () => {
  const files = {
    'billing/a.js': 'export function render() { return 1; }\n',
    'reports/billing-summary.js': 'export function render() { return 2; }\n',
    'reports/billing.js': 'export function render() { return 3; }\n',
  };
  const all = await searchFiles(files, 'billing');
  expect(all.matchingFiles.map(file => file.filePath))
    .toEqual([join('reports', 'billing.js'), join('reports', 'billing-summary.js'), join('billing', 'a.js')]);
  const capped = await searchFiles(files, 'billing', { maxResults: 1 });
  expect(capped.matchingFiles.map(file => file.filePath)).toEqual([join('reports', 'billing.js')]);
}, 120000);

test.each([
  ['server.test.ts', 'server/server.test.ts', 'install-server-bootstrap.test.ts'],
  ['session-init.ts', 'src/session-init.ts', 'session-init-events.ts'],
  ['update-date', 'ui/update-date.ts', 'update.ts'],
  ['src/index.ts', 'src/index.ts', 'src-index-results.ts'],
])('keeps the exact path or file name for "%s" ahead of partial hits at the limit', async (query, exact, partial) => {
  const files = { [partial]: '// partial match', [exact]: '// exact match' };
  const result = await searchFiles(files, query, { maxResults: 1, skipSymbolExtraction: true });
  expect(result.matchingFiles.map(file => file.filePath)).toEqual([join(exact)]);
});

describe('skipSymbolExtraction (broken tree-sitter CLI, #4758)', () => {
  test('returns path matches without attempting symbol extraction', async () => {
    const result = await search('invoice-ledger', { skipSymbolExtraction: true });
    expect(result.matchingFiles.map(file => file.filePath)).toEqual([join('billing', 'invoice-ledger.js')]);
    expect(result.matchingSymbols).toEqual([]);
    expect(result.foldedFiles).toEqual([]);
    expect(result.totalSymbolsFound).toBe(0);
    expect(result.tokenEstimate).toBe(0);
    expect(result.totalFilesScanned).toBe(2);
    const [file] = result.matchingFiles;
    expect(file.language).toBe('javascript');
    expect(file.totalLines).toBe(2);
    expect(file.foldedTokenEstimate).toBe(0);
  }, 120000);
  test('a symbol-name query finds nothing when extraction is skipped', async () => {
    // 'salutation' matches only a symbol name, never a path: the full-mode
    // search finds it, the skipped mode must not (proves the parser is bypassed).
    const skipped = await search('salutation', { skipSymbolExtraction: true });
    expect(skipped.matchingSymbols).toEqual([]);
    expect(skipped.foldedFiles).toEqual([]);
    expect(skipped.matchingFiles).toEqual([]);
    const full = await search('salutation');
    expect(full.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['salutation']);
  }, 120000);
  test('honours maxResults and file patterns in path-only mode', async () => {
    const capped = await search('billing', { maxResults: 1, skipSymbolExtraction: true });
    expect(capped.matchingFiles).toHaveLength(1);
    const patterned = await search('invoice-ledger', { filePattern: 'receipt', skipSymbolExtraction: true });
    expect(patterned.matchingFiles).toEqual([]);
  }, 120000);
  test('formats a path-only result without symbol sections', async () => {
    const result = await search('invoice-ledger', { skipSymbolExtraction: true });
    const output = formatSearchResults(result, 'invoice-ledger');
    expect(output).toContain('0 symbol matches; 0 matched files (~0 tokens for folded view); 1 file matched by path only');
    expect(output).toContain('── Matching Files ──');
    expect(output).not.toContain('── Folded File Views ──');
    expect(output).not.toContain('── Matching Symbols ──');
  }, 120000);
});

test('finds a Windows path pasted into the query before limiting path matches', async () => {
  const files = { 'src-index-results.ts': '// partial', 'src/index.ts': '// exact' };
  for (const query of ['src\\index.ts', '.\\src/index.ts']) {
    const result = await searchFiles(files, query, { skipSymbolExtraction: true, maxResults: 1 });
    expect(result.matchingFiles.map(file => file.filePath)).toEqual([join('src', 'index.ts')]);
  }
});

test.skipIf(sep !== '/')('prefers a literal backslash in an existing POSIX file name', async () => {
  const files = { 'src\\index.ts': '// literal', 'src/index.ts': '// nested' };
  const result = await searchFiles(files, 'src\\index.ts', { skipSymbolExtraction: true, maxResults: 1 });
  expect(result.matchingFiles.map(file => file.filePath)).toEqual(['src\\index.ts']);
});

test('file filters copied across platforms select the same relative paths', async () => {
  const files = { 'src/library/needle.ts': 'export const value = 1;', 'src/other/needle.ts': 'export const value = 2;' };
  for (const filePattern of ['src/library', 'src\\library']) {
    const result = await searchFiles(files, 'needle', { filePattern, skipSymbolExtraction: true });
    expect(result.totalFilesScanned).toBe(1);
    expect(result.matchingFiles.map(file => file.filePath)).toEqual([join('src', 'library', 'needle.ts')]);
  }
});

// macOS can store é as e plus an accent and 회 as separate letters.
describe('file names stored in decomposed form', () => {
  const pathsFor = async (names: string[], query: string, options = {}) => {
    const files = Object.fromEntries(names.map(name => [name.normalize('NFD'), '# Notes']));
    const result = await searchFiles(files, query, { skipSymbolExtraction: true, ...options });
    return result.matchingFiles.map(file => file.filePath.normalize('NFC'));
  };

  test.each([
    ['회의록.md', '회의록'],
    ['データベース.md', 'データベース'],
    ['Отчёт за май.md', 'отчёт май'],
    ['Résumé.md', 'résumé'],
    ['Đà Nẵng.md', 'nẵng'],
  ])('finds %s', async (name, query) => {
    expect(await pathsFor([name], query)).toEqual([name]);
    expect(await pathsFor([name], query.normalize('NFD'))).toEqual([name]);
  });

  test('applies a file pattern to a folder name', async () => {
    expect(await pathsFor(['프로젝트/plan.md', 'other/plan.md'], 'plan', { filePattern: '프로젝트' }))
      .toEqual([join('프로젝트', 'plan.md')]);
  });

  test('ranks the exact name first', async () => {
    expect(await pathsFor(['aa-отчёт-old.md', 'отчёт.md'], 'отчёт', { maxResults: 1 })).toEqual(['отчёт.md']);
  });

  test('keeps finding a name typed without its accents, ranked by name', async () => {
    expect(await pathsFor(['cafe-list/a.md', 'menu/café.md'], 'cafe')).toEqual([join('menu', 'café.md'), join('cafe-list', 'a.md')]);
  });
});

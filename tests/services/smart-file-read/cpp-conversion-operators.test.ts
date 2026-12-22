import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const source = readFileSync(join(import.meta.dir, 'fixtures/cpp-conversions.cpp'), 'utf8');

describe('native C++ conversion operators', () => {
  test('names conversion definitions and declarations by their complete native declarator', () => {
    const file = parseFile(source, 'conversions.cpp');
    const handle = file.symbols.find(symbol => symbol.name === 'api')?.children?.[0];
    expect(handle?.name).toBe('Handle');
    expect(handle?.children?.map(symbol => symbol.name)).toEqual([
      'operator bool() const',
      'operator int() const',
      'operator const char *() const',
      'operator int &()',
      'operator const int &() const',
      'get',
    ]);
    expect(handle?.children?.every(symbol => symbol.kind === 'method')).toBe(true);
    expect(handle?.children?.[0].signature).toBe('explicit operator bool() const');
    expect(handle?.children?.[0].jsdoc).toContain('Reports whether this handle is usable');
  }, 120000);

  test('unfolds each conversion independently, retaining class and namespace qualification', () => {
    const boolean = unfoldSymbol(source, 'conversions.cpp', 'api.Handle.operator bool() const');
    expect(boolean).toContain('return value != 0;');
    expect(boolean).not.toContain('operator int');
    const declaration = unfoldSymbol(source, 'conversions.cpp', 'api.Handle.operator int() const');
    expect(declaration).toContain('operator int() const;');
    expect(declaration).not.toContain('return value');
    const implementation = unfoldSymbol(source, 'conversions.cpp', 'api::Handle::operator int() const');
    expect(implementation).toContain('api::Handle::operator int() const {');
    expect(implementation).toContain('return value;');
    expect(implementation).not.toContain('operator const int');
    expect(unfoldSymbol(source, 'conversions.cpp', 'api::Handle::operator const int &() const'))
      .toContain('api::Handle::operator const int &() const {');
  }, 120000);

  test('returns usable conversion identities from native batch search', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'owned-cpp-conversions-'));
    try {
      writeFileSync(join(directory, 'conversions.cpp'), source);
      const results = await searchCodebase(directory, 'operator bool');
      const hit = results.matchingSymbols.find(symbol => symbol.symbolName === 'api.Handle.operator bool() const');
      expect(hit?.filePath).toBe('conversions.cpp');
      expect(hit?.kind).toBe('method');
      expect(unfoldSymbol(source, 'conversions.cpp', hit!.symbolName)).toContain('return value != 0;');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 120000);
});

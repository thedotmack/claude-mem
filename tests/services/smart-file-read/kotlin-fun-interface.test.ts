import { expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const source = `/** Called on every tap. */
fun interface ClickListener {
    fun onClick(id: Int): Boolean
}

internal fun interface Mapper<T> : Base {
    fun map(value: T): T
}

fun after() = 1
`;

test('a Kotlin fun interface keeps its name, its members and its own text', () => {
  const file = parseFile(source, 'Click.kt');
  expect(file.symbols.map(symbol => symbol.signature)).toEqual([
    'fun interface ClickListener', 'internal fun interface Mapper<T> : Base', 'fun after()',
  ]);
  expect(file.symbols[0].children?.map(symbol => symbol.name)).toEqual(['onClick']);
  expect(file.symbols[0].jsdoc).toContain('Called on every tap');
  expect(unfoldSymbol(source, 'Click.kt', 'ClickListener')).toContain(source.slice(0, source.indexOf('\n\n')));
}, 120000);

test('smart search finds a Kotlin fun interface by name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kotlin-fun-interface-'));
  try {
    writeFileSync(join(dir, 'Click.kt'), source);
    const { matchingSymbols } = await searchCodebase(dir, 'ClickListener');
    expect(matchingSymbols.map(match => match.symbolName)).toContain('ClickListener');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

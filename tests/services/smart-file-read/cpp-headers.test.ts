import { expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const cppHeader = `#pragma once
namespace ui {
class Widget : public Base {
 public:
  Widget();
  void draw() const;
};
template <typename T> T larger(T a, T b) { return a > b ? a : b; }
}
`;
const cHeader = `#pragma once
/* A class for each shape.
class Shape was the old name. */
#ifdef __cplusplus
extern "C" {
#endif
// using namespaces is not possible here
typedef struct shape { int class; } shape;
int area(const shape *template);
#ifdef __cplusplus
}
#endif
`;

test('a .h file with C++ in it is outlined as C++', () => {
  const file = parseFile(cppHeader, 'widget.h');
  expect(file.language).toBe('cpp');
  const [ui] = file.symbols;
  expect(ui.children?.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['class Widget', 'function larger']);
  expect(ui.children?.[0].children?.map(symbol => symbol.name)).toEqual(['Widget', 'draw']);
  expect(unfoldSymbol(cppHeader, 'widget.h', 'Widget')).toContain('void draw() const;\n};');
}, 120000);

test('a C header stays C, whatever its comments and names say', () => {
  const file = parseFile(cHeader, 'shape.h');
  expect(file.language).toBe('c');
  expect(file.symbols.map(symbol => symbol.name)).toEqual(['shape', 'area']);
}, 120000);

test('smart search reads C and C++ headers side by side', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpp-headers-'));
  try {
    writeFileSync(join(dir, 'widget.h'), cppHeader);
    writeFileSync(join(dir, 'shape.h'), cHeader);
    const found = async (query: string) => (await searchCodebase(dir, query)).matchingSymbols.map(match => match.symbolName);
    expect(await found('draw')).toEqual(['ui.Widget.draw']);
    expect(await found('area')).toEqual(['area']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120000);

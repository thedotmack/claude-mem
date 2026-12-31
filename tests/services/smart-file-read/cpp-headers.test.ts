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

test('a class behind an export macro keeps its name, its members and its own text', () => {
  const source = `namespace ui {
/// A button.
class WIDGETS_EXPORT Button : public Widget {
 public:
  void click();
  int width() const { return 1; }
};
template <typename T>
class API_EXPORT API_ABI Box final {
  void open();
};
}
struct PACKED Header {
  enum MODE mode : 2;
};
enum class UI_API Color : int { Red };
class FINAL_ONLY final {};
struct RECT area(struct RECT r) { return r; }
static struct RECT origin{0, 0};
`;
  const file = parseFile(source, 'button.h');
  const [ui, ...rest] = file.symbols;
  expect(ui.children?.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['class Button', 'class Box']);
  expect(ui.children?.[0].signature).toBe('class WIDGETS_EXPORT Button : public Widget');
  expect(ui.children?.[0].children?.map(symbol => symbol.name)).toEqual(['click', 'width']);
  expect(rest.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual([
    'struct Header', 'enum Color', 'class FINAL_ONLY', 'function area',
  ]);
  expect(unfoldSymbol(source, 'button.h', 'Button')).toContain(source.slice(source.indexOf('///'), source.indexOf('template')).trimEnd());

  const packed = 'struct PACKED header {\n  int size;\n};\nint after(void) { return 1; }\n';
  expect(parseFile(packed, 'header.c').symbols.map(symbol => `${symbol.kind} ${symbol.name}`))
    .toEqual(['struct header', 'function after']);
}, 120000);

test('a header that never opens a body is read in one pass', () => {
  // Took minutes when one pattern matched the whole header from every keyword.
  const source = 'class A B <> : a '.repeat(4000);
  const started = performance.now();
  parseFile(source, 'hostile.cpp');
  parseFile(source + '{', 'hostile.cpp');
  expect(performance.now() - started).toBeLessThan(30_000);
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

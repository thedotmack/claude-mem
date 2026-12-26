import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = [
  '#define LIMIT 10',
  '/** The larger of two values. */',
  '#define MAX(a, b) ((a) > (b) ? (a) : (b))',
  '#define LOG(fmt, ...) \\',
  '  do { \\',
  '    printf(fmt, __VA_ARGS__); \\',
  '  } while (0)',
  'int used(void);',
].join('\n');

for (const file of ['util.h', 'util.c', 'util.cpp']) {
  test(`${file}: function-like macros are part of the outline`, () => {
    const symbols = parseFile(source, file).symbols;
    expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['macro MAX', 'macro LOG', 'function used']);
    expect(symbols.map(symbol => symbol.signature)).toEqual(['#define MAX(a, b)', '#define LOG(fmt, ...)', 'int used(void);']);
    expect(symbols[0].jsdoc).toContain('The larger of two values.');
    const log = unfoldSymbol(source, file, 'LOG')!;
    expect(log).toContain('} while (0)');
    expect(log).not.toContain('used');
  }, 120000);
}

test('a macro does not hide a function of the same name', () => {
  const wrapped = '#ifdef FAST\n#define area(w, h) ((w) * (h))\n#else\nint area(int w, int h) {\n  return w * h;\n}\n#endif\n#define twice(x) ((x) * 2)';
  expect(parseFile(wrapped, 'area.c').symbols.map(symbol => symbol.name)).toEqual(['macro area', 'area', 'twice']);
  expect(unfoldSymbol(wrapped, 'area.c', 'area')).toContain('return w * h;');
  expect(unfoldSymbol(wrapped, 'area.c', 'macro area')).toContain('#define area');
}, 120000);

test('each definition of a macro under a conditional can be unfolded', () => {
  const branches = '#ifdef FAST\n#define PICK(x) (x)\n#elif SAFE\n#define PICK(x) check(x)\n#else\n#define PICK(x) slow(x)\n#endif';
  expect(parseFile(branches, 'pick.h').symbols.map(symbol => symbol.name)).toEqual(['PICK', 'PICK (2)', 'PICK (3)']);
  expect(unfoldSymbol(branches, 'pick.h', 'PICK')).toContain('PICK(x) (x)');
  expect(unfoldSymbol(branches, 'pick.h', 'PICK (2)')).toContain('check(x)');
  expect(unfoldSymbol(branches, 'pick.h', 'PICK (3)')).toContain('slow(x)');
}, 120000);

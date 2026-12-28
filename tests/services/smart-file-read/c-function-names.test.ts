import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const names = (source: string, file: string) => parseFile(source, file).symbols.map(symbol => symbol.name);

// Parentheses keep a function-like macro of the same name from expanding.
for (const file of ['paren.c', 'paren.cpp']) {
  test(`a function name in parentheses is read in ${file}`, () => {
    const source = 'int (add)(int a) {\n  return a + 1;\n}\nchar *(text)(void) { return 0; }\nint (declared)(void);\nint (*slot)(int);';
    expect(names(source, file)).toEqual(['add', 'text', 'declared']);
    expect(unfoldSymbol(source, file, 'add')).toContain('return a + 1;');
    expect(unfoldSymbol(source, file, 'declared')).toContain('int (declared)(void);');
  }, 120000);
}

test('a parenthesized method name is read inside and outside its class', () => {
  const source = 'struct A {\n  int (go)() { return 1; }\n  int (later)();\n  int (*slot)();\n};\nint (A::later)() { return 2; }';
  const [owner, definition] = parseFile(source, 'method.cpp').symbols;
  expect(owner.children?.map(symbol => symbol.name)).toEqual(['go', 'later']);
  expect(definition.name).toBe('A::later');
  expect(unfoldSymbol(source, 'method.cpp', 'A::later')).toContain('return 2;');
}, 120000);

test('an explicit specialization of a function template keeps its name', () => {
  const source = 'template<class T> void show(T x) { a(); }\ntemplate<> void show<int>(int x) { b(); }\ntemplate<> void show<char*>(char* x);';
  expect(names(source, 'show.cpp')).toEqual(['show', 'show<int>', 'show<char*>']);
  expect(unfoldSymbol(source, 'show.cpp', 'show')).toContain('a();');
  expect(unfoldSymbol(source, 'show.cpp', 'show<int>')).toContain('b();');
}, 120000);

// `LUA_API int (lua_gettop)(…)` parses as a function `int` that takes a `lua_gettop`.
for (const file of ['macro.h', 'macro.cpp']) {
  test(`a macro before the return type leaves the parenthesized name readable in ${file}`, () => {
    const source = 'LUA_API int (lua_gettop) (lua_State *L);\nLUA_API void (lua_close) (lua_State *L) {\n  release(L);\n}\nint EXPORTED(area)(int a);\nint plain(size);';
    expect(names(source, file)).toEqual(['lua_gettop', 'lua_close', 'area', 'plain']);
    expect(unfoldSymbol(source, file, 'lua_gettop')).toContain('LUA_API int (lua_gettop)');
    expect(unfoldSymbol(source, file, 'lua_close')).toContain('release(L);');
  }, 120000);
}

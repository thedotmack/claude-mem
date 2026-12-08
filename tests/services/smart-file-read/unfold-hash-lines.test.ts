import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

// The comments above a symbol unfold with it; a `#` line is a comment only in
// the languages whose comments start with it, or inside a /* ... */ block.
describe('smart unfold takes only comment `#` lines above a symbol', () => {
  test('C preprocessor lines stay out of the unfolded function', () => {
    expect(unfoldSymbol('#include <stdio.h>\n#define LIMIT 3\nint main(void) {\n  return LIMIT;\n}\n', 'main.c', 'main'))
      .toBe('// 📍 main.c L3-5\nint main(void) {\n  return LIMIT;\n}');
    expect(unfoldSymbol('#pragma once\n#include <string>\nclass Widget {};\n', 'widget.hpp', 'Widget'))
      .toBe('// 📍 widget.hpp L3-3\nclass Widget {};');
  }, 120000);

  test('a JavaScript private field stays out of the unfolded method', () => {
    expect(unfoldSymbol('class Counter {\n  #count = 0;\n  increment() { return ++this.#count; }\n}\n', 'counter.js', 'Counter.increment'))
      .toBe('// 📍 counter.js L3-3\n  increment() { return ++this.#count; }');
  }, 120000);

  test('a `#` comment still unfolds with what follows it, a shebang does not', () => {
    expect(unfoldSymbol('x = 1\n# Loads a user.\ndef load():\n    return 0\n', 'user.py', 'load'))
      .toBe('// 📍 user.py L2-4\n# Loads a user.\ndef load():\n    return 0');
    expect(unfoldSymbol('#!/usr/bin/env bash\n# Builds the site.\nbuild() {\n  echo build\n}\n', 'tools.sh', 'build'))
      .toBe('// 📍 tools.sh L2-5\n# Builds the site.\nbuild() {\n  echo build\n}');
  }, 120000);

  test('a `#` line inside a block comment unfolds with the whole block', () => {
    expect(unfoldSymbol('#include <stdio.h>\n/**\n# Adds two numbers.\n */\nint add(int a, int b) { return a + b; }\n', 'add.c', 'add'))
      .toBe('// 📍 add.c L2-5\n/**\n# Adds two numbers.\n */\nint add(int a, int b) { return a + b; }');
    expect(unfoldSymbol('#include <stdio.h>\n/**\n * Reads src/*.c files.\n#define-like prose\n */\nint read(void) { return 0; }\n', 'read.c', 'read'))
      .toBe('// 📍 read.c L2-6\n/**\n * Reads src/*.c files.\n#define-like prose\n */\nint read(void) { return 0; }');
  }, 120000);

  test('a block comment opened after code stops the unfold below that code', () => {
    const c = 'int helper(void) {\n  return 1;\n}\n\nstatic int table[] = { 1, 2 }; /* lookup table\n * used by f\n */\nint f(void) {\n  return table[0];\n}\n';
    expect(unfoldSymbol(c, 'x.c', 'f'))
      .toBe('// 📍 x.c L6-10\n * used by f\n */\nint f(void) {\n  return table[0];\n}');
    const js = 'function a() { return 1; }\nconst re = /x/; /* note\n# more\n */\nfunction b() { return 2; }\n';
    expect(unfoldSymbol(js, 'b.js', 'b'))
      .toBe('// 📍 b.js L3-5\n# more\n */\nfunction b() { return 2; }');
  }, 120000);
});

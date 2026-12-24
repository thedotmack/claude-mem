import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { docCommentSummary, parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

for (const [file, source, name, comment, summary] of [
  ['io.lua', 'local limit = 3\n--- Opens a file.\n-- @param path string\nlocal function open(path)\nend', 'open', '--- Opens a file.\n-- @param path string', 'Opens a file.'],
  ['schema.sql', '-- People who can sign in.\nCREATE TABLE users (id int);', 'users', '-- People who can sign in.', 'People who can sign in.'],
  ['Shape.hs', 'module Shape where\n\n-- | A drawn shape.\ndata Shape = Dot', 'Shape', '-- | A drawn shape.', 'A drawn shape.'],
  ['main.c', 'int limit;\n/* Starts the server. */\nint start(void) { return 0; }', 'start', '/* Starts the server. */', 'Starts the server.'],
]) {
  test(`${file}: the comment above a declaration documents it`, () => {
    const symbol = parseFile(source, file).symbols.find(symbol => symbol.name === name)!;
    expect(symbol.jsdoc).toBe(comment);
    expect(docCommentSummary(symbol.jsdoc!)).toBe(summary);
    expect(unfoldSymbol(source, file, name)).toContain(comment);
  }, 120000);
}

test('a `--` line is code in other languages', () => {
  const source = 'function drain(left) {\n  while (left)\n  --left\n  function done() {}\n}';
  expect(parseFile(source, 'drain.js').symbols.flatMap(symbol => [symbol, ...(symbol.children ?? [])]).map(symbol => symbol.jsdoc))
    .toEqual([undefined, undefined]);
}, 120000);

import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test.each(['list.c', 'list.cpp'])('typedefs of pointers and arrays are part of the outline of %s', path => {
  const source = `typedef struct node *node_ref;
typedef char **string_list;
typedef unsigned char digest[32];
typedef float matrix[4][4];
typedef const char *names[8];
typedef struct item { int value; } item_t, *item_ref;
typedef int (*callback)(int);
`;
  const { symbols } = parseFile(source, path);
  expect(symbols.filter(symbol => symbol.kind === 'type').map(symbol => symbol.name))
    .toEqual(['node_ref', 'string_list', 'digest', 'matrix', 'names', 'item_t', 'item_ref']);
  expect(symbols.find(symbol => symbol.name === 'digest')?.signature).toBe('typedef unsigned char digest[32];');
  expect(unfoldSymbol(source, path, 'node_ref')).toContain('typedef struct node *node_ref;');
  expect(unfoldSymbol(source, path, 'item_ref')).toContain('int value;');
}, 120000);

import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import type { CodeSymbol } from '../../../src/services/smart-file-read/parser.js';

const tree = (symbols: CodeSymbol[] = []): unknown[] =>
  symbols.map(symbol => symbol.children?.length ? [symbol.name, tree(symbol.children)] : symbol.name);

test('the methods of a Go interface belong to it', () => {
  const source = 'package a\n\ntype Store interface {\n\tio.Closer\n\t// Get reads one key.\n\tGet(key string) (string, error)\n}\n\ntype (\n\tPinger interface{ Ping() }\n\tID     int\n)\n\ntype disk struct{}\n\nfunc (d *disk) Get(key string) (string, error) { return read(key) }';
  const symbols = parseFile(source, 'store.go').symbols;
  expect(tree(symbols)).toEqual([['Store', ['Get']], ['Pinger', ['Ping']], 'ID', 'disk', 'disk.Get']);
  expect(symbols[0].children?.[0]).toMatchObject({ kind: 'method', signature: 'Get(key string) (string, error)' });
  expect(unfoldSymbol(source, 'store.go', 'Store.Get')).toContain('// Get reads one key.');
  expect(unfoldSymbol(source, 'store.go', 'Get')).toContain('return read(key)');
}, 120000);

test('the methods of a TypeScript interface belong to it', () => {
  const source = 'export interface Store {\n  path: string;\n  /** Reads one key. */\n  get(key: string): string;\n  get size(): number;\n}\nclass Disk implements Store {\n  get(key: string) { return read(key); }\n}';
  const symbols = parseFile(source, 'store.ts').symbols;
  expect(tree(symbols)).toEqual([['Store', ['get', 'get size']], ['Disk', ['get']]]);
  expect(symbols[0].children?.[0]).toMatchObject({ kind: 'method', signature: 'get(key: string): string' });
  expect(unfoldSymbol(source, 'store.ts', 'Store.get')).toContain('Reads one key.');
  expect(unfoldSymbol(source, 'store.ts', 'get')).toContain('return read(key);');
}, 120000);

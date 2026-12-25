import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import type { CodeSymbol } from '../../../src/services/smart-file-read/parser.js';

const tree = (symbols: CodeSymbol[] = []): unknown[] =>
  symbols.map(symbol => symbol.children?.length ? [symbol.name, tree(symbol.children)] : symbol.name);

test('functions without a body are listed in a declaration file', () => {
  const source = [
    'export function top(): void;',
    'declare module "pkg" {',
    '  /** Opens it. */',
    '  export function open(path: string): void;',
    '  function close(): void;',
    '}',
    'declare namespace Outer { namespace Inner { function deep(): number; } }',
    'declare global { function everywhere(): void; }',
  ].join('\n');
  const file = parseFile(source, 'api.d.ts');
  expect(tree(file.symbols)).toEqual(['top', ['"pkg"', ['open', 'close']], ['Outer', [['Inner', ['deep']]]], 'everywhere']);
  expect(file.symbols[0].signature).toBe('export function top(): void;');
  expect(file.symbols[1].children?.[0].signature).toBe('export function open(path: string): void;');
  expect(unfoldSymbol(source, 'api.d.ts', 'open')).toContain('Opens it.');
  expect(unfoldSymbol(source, 'api.d.ts', 'close')).toContain('function close(): void;');
}, 120000);

test('methods of a declared class are listed', () => {
  const source = 'export declare class Store {\n  constructor(path: string);\n  get size(): number;\n  read(key: string): string;\n  static open(): Store;\n}';
  const [store] = parseFile(source, 'store.d.ts').symbols;
  expect(store.children?.map(symbol => symbol.name)).toEqual(['constructor', 'get size', 'read', 'open']);
  expect(store.children?.[2].signature).toBe('read(key: string): string;');
  expect(unfoldSymbol(source, 'store.d.ts', 'Store.read')).toContain('read(key: string): string;');
}, 120000);

test('an overload is not listed beside its implementation', () => {
  const source = [
    'export function f(a: string): void;',
    'export function f(a: number): void;',
    'export function f(a: unknown) { return a; }',
    'namespace N { export function g(a: 1): void; export function g(a: unknown) {} }',
    'class C { m(a: 1): void; m(a: unknown) { return a; } }',
  ].join('\n');
  expect(tree(parseFile(source, 'overloads.ts').symbols)).toEqual(['f', ['N', ['g']], ['C', ['m']]]);
}, 120000);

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

test('scoped ambient declarations survive implementations in other scopes', () => {
  const source = [
    'declare class DatabaseHandle { constructor(url: string); query(sql: string): string[]; close(): void; }',
    'class Pool { constructor() {} query() { return []; } close() {} }',
    'class FieldHost { helper = { query() { return []; } }; query = () => []; }',
    'declare global { function fetch(): void; }',
    'declare namespace A.B { export function run(): void; }',
    'declare namespace Outer { export function step(): void; }',
    'namespace Outer { export namespace Inner { export function step() {} } }',
    'export function fetch() {}',
    'export function run(a: string): void;',
    'export function run(a: unknown) {}',
  ].join('\n');
  expect(tree(parseFile(source, 'scoped.ts').symbols)).toEqual([
    ['DatabaseHandle', ['constructor', 'query', 'close']],
    ['Pool', ['constructor', 'query', 'close']],
    ['FieldHost', ['query', 'query']],
    'fetch', ['A.B', ['run']], ['Outer', ['step']], ['Outer', [['Inner', ['step']]]], 'fetch', 'run',
  ]);
  const unfolded = unfoldSymbol(source, 'scoped.ts', 'DatabaseHandle.query');
  expect(unfolded).toContain('query(sql: string): string[];');
  expect(unfolded).not.toContain('return []');
  const ambientModule = 'declare module "express" { export function json(): void; }\nfunction json() {}';
  expect(tree(parseFile(ambientModule, 'module-ambient.ts').symbols)).toEqual([['"express"', ['json']], 'json']);
}, 120000);

test('declaration file keeps a function beside a same-named interface', () => {
  const source = [
    'declare namespace e { export function Router(options?: object): Router; interface Router { use(): void; } }',
    'export interface Client { id: string }',
    'export function Client(): Client;',
  ].join('\n');
  const symbols = parseFile(source, 'index.d.ts').symbols;
  expect(symbols[0].children?.map(s => [s.name, s.kind])).toEqual([['Router', 'function'], ['Router', 'interface']]);
  expect(symbols.slice(1).map(s => [s.name, s.kind])).toEqual([['Client', 'interface'], ['Client', 'function']]);
  expect(unfoldSymbol(source, 'index.d.ts', 'e.Router')).toContain('export function Router');
}, 120000);

test('cross-kind members stay distinct while valid same-scope overloads collapse in ts and tsx', () => {
  const source = [
    'declare class Reader { get size(): number; set size(v: number); }',
    'class Impl { size() { return 0; } }',
    'export const literal = { size() { return 0; } };',
    'class Service {',
    '  static build(a: string): Service; static build(a: unknown) { return new Service(); }',
    '  load(a: string): void; load(a: unknown) {}',
    '  nested() { class Inner { load() {} } return Inner; }',
    '}',
    'export function seq(a: string): Generator<number>;',
    'export function* seq(a: unknown) { yield 1; }',
  ].join('\n');
  expect(tree(parseFile(source, 'kinds.ts').symbols)).toEqual([
    ['Reader', ['get size', 'set size']], ['Impl', ['size']], 'size',
    ['Service', ['build', 'load', 'nested', ['Inner', ['load']]]], 'seq',
  ]);
  const tsx = [
    'declare class Reader { size(): number; }',
    'class Impl { size() { return 0; } }',
    'export function seq(a: string): Generator<number>;',
    'export function* seq(a: unknown) { yield 1; }',
    'const Box = () => null; export const view = () => <Box />;',
  ].join('\n');
  expect(tree(parseFile(tsx, 'kinds.tsx').symbols)).toEqual([['Reader', ['size']], ['Impl', ['size']], 'seq', 'Box', 'view']);
}, 120000);

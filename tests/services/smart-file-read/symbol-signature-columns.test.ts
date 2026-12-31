import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol, formatFoldedView } from '../../../src/services/smart-file-read/parser.js';
const source = "class Widget { first() { return 1; } second() { return 2; } }\nconst caf\u00e9 = 1; function answer() { return 3; }\n";
const filename = "columns.js";
describe("symbol-signature-columns", () => {
 test('native outlines retain the declaration and ordinary controls', () => {
  const file = parseFile(source, filename);
  expect(file.symbols[0].children?.map(s => s.signature)).toEqual(['first()', 'second()']); expect(file.symbols[1].signature).toBe('function answer()');
  expect(formatFoldedView(file)).toContain("second");
 }, 120000);
});

test('keeps multiline and ordinary declaration signatures intact', () => {
 const source = 'function multiline(\n value\n) {\n return value;\n}\nclass Box {\n run() { return 1; }\n}';
 const file = parseFile(source, 'multiline.js');
 expect(file.symbols[0].signature).toBe('function multiline( value )');
 expect(file.symbols[1].children?.[0].signature).toBe('run()');
}, 120000);

for (const filename of ['exports.js', 'exports.ts', 'exports.tsx']) {
 test(`preserves native export prefixes without unrelated same-line code in ${filename}`, () => {
  const fn = parseFile('const café = 1; export default function greet() { return 1; }', filename);
  expect(fn.symbols[0].signature).toBe('export default function greet()');
  expect(formatFoldedView(fn)).toContain('export default function greet()');
  const cls = parseFile('const café = 1; export default class Widget { run() { return 2; } }', filename);
  expect(cls.symbols[0].signature).toBe('export default class Widget');
  expect(cls.symbols[0].children?.[0].signature).toBe('run()');
  const named = parseFile('const café = 1; export function named() { return 3; }', filename);
  expect(named.symbols[0].signature).toBe('export function named()');
 }, 120000);

 test(`does not mark adjacent local functions as exported in ${filename}`, () => {
  const file = parseFile(
    'function café() {} export function publicEntry() {} function after() {}',
    filename,
  );
  expect(file.symbols.map(({ name, exported }) => [name, exported])).toEqual([
    ['café', false], ['publicEntry', true], ['after', false],
  ]);
  expect(formatFoldedView(file)).toContain('publicEntry [exported]');
  expect(formatFoldedView(file)).not.toContain('café [exported]');
  expect(formatFoldedView(file)).not.toContain('after [exported]');
 }, 120000);

 test(`uses both column boundaries of a multiline export in ${filename}`, () => {
  const file = parseFile([
    'function before() {} export default function entry() {',
    '  return 1;',
    '} function after() {}',
    'export { another } from "./other.js"; function local() {}',
  ].join('\n'), filename);
  expect(file.symbols.map(({ name, exported }) => [name, exported])).toEqual([
    ['before', false], ['entry', true], ['after', false], ['local', false],
  ]);
 }, 120000);
}

for (const filename of ['named.js', 'named.ts', 'named.tsx']) {
 test(`marks what a later export statement names as exported in ${filename}`, () => {
  const file = parseFile([
    'const open = () => 1, close = () => 2;',
    'function card() {}',
    'class Store { get() {} }',
    'function local() { function card() {} }',
    'function other() {}',
    'function App() {}',
    'export { open, close, card as panel, Store };',
    'export { other } from "./other.js";',
    'export default App;',
  ].join('\n'), filename);
  expect(file.symbols.map(({ name, exported }) => [name, exported])).toEqual([
    ['open', true], ['close', true], ['card', true], ['Store', true],
    ['local', false], ['card', false], ['other', false], ['App', true],
  ]);
  expect(file.symbols[3].children?.map(({ name, exported }) => [name, exported])).toEqual([['get', true]]);
  expect(formatFoldedView(file)).toContain('App [exported]');
 }, 120000);
}

test('marks a type exported by a later statement', () => {
 const file = parseFile('interface Props {}\ntype Size = "s";\nexport type { Props };', 'types.ts');
 expect(file.symbols.map(({ name, exported }) => [name, exported])).toEqual([['Props', true], ['Size', false]]);
}, 120000);

for (const filename of ['decorated.js', 'decorated.ts', 'decorated.tsx']) {
 test(`keeps export keywords after decorators in ${filename}`, () => {
  const file = parseFile('@Injectable()\nexport class FooService {}', filename);
  expect(file.symbols[0].signature).toBe('export class FooService');
  const multiline = parseFile("@Component({\n  selector: 'x',\n})\nexport default class Widget {}", filename);
  expect(multiline.symbols[0].signature).toBe('export default class Widget');
  const sameLine = parseFile('@Dec() /* note */ export class Inline {}', filename);
  expect(sameLine.symbols[0].signature).toBe('export class Inline');
 }, 120000);
}

test('preserves multiline and commented export prefixes', () => {
 const file = parseFile('const café = 1; export default /* public entry */ function greet(\n value\n) { return value; }', 'multiline-export.js');
 expect(file.symbols[0].signature).toBe('export default function greet( value )');
}, 120000);

for (const filename of ['comment-export.js', 'comment-export.ts', 'comment-export.tsx']) {
 for (const [label, comment] of [['brace', '/* { */'], ['long', '/*\n' + 'prefix documentation\n'.repeat(12) + '*/']]) {
 test(`export ${label} comments cannot hide declaration signatures in ${filename}`, () => {
   const source = `const café = 1; export default ${comment} function greet() { return 'own-body'; }\nfunction after() { return 'other-body'; }`;
   const file = parseFile(source, filename);
   const symbol = file.symbols.find(s => s.name === 'greet')!;
   expect(symbol.signature).toBe('export default function greet()');
   expect(formatFoldedView(file)).toContain('export default function greet()');
   expect(symbol.lineStart).toBe(source.slice(0, source.indexOf('function greet')).split('\n').length - 1);
   const unfolded = unfoldSymbol(source, filename, 'greet')!;
   expect(unfolded).toContain("return 'own-body'");
   expect(unfolded).not.toContain('other-body');
 }, 120000);
 }
}

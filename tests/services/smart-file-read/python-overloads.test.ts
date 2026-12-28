import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a Python function unfolds to its implementation, not to an overload', () => {
  const source = [
    'class Store:',
    '    @overload',
    '    def get(self, key: int) -> int: ...',
    '    @typing.overload',
    '    def get(self, key: str) -> str: ...',
    '    def get(self, key):',
    '        return self.items[key]',
    '',
    '@overload',
    'def load(path: str) -> str: ...',
    '@cached',
    'def load(path):',
    '    return read(path)',
    '',
    '@overload',
    'def stub(path: str) -> str: ...',
  ].join('\n');
  expect(unfoldSymbol(source, 'store.py', 'Store.get')).toContain('return self.items[key]');
  expect(unfoldSymbol(source, 'store.py', 'get')).toContain('return self.items[key]');
  expect(unfoldSymbol(source, 'store.py', 'load')).toContain('return read(path)');
  expect(unfoldSymbol(source, 'store.py', 'stub')).toContain('def stub');
  expect(parseFile(source, 'store.py').symbols.map(symbol => symbol.name)).toEqual(['Store', 'load', 'load', 'stub']);
}, 120000);

test('an overload is found below other decorators, however many `@` a line holds', () => {
  const noise = '@a '.repeat(40);
  const source = [
    `@route("/x")  # ${noise}`,
    'def load(path: str) -> str: ...',
    '@route(',
    '    "/x",',
    ')',
    '@typing.overload  # types only',
    'async def fetch(path: str) -> str: ...',
    'async def fetch(path):',
    '    return read(path)',
  ].join('\n');
  expect(unfoldSymbol(source, 'store.py', 'fetch')).toContain('return read(path)');
  expect(unfoldSymbol(source, 'store.py', 'load')).toContain('def load');
}, 120000);

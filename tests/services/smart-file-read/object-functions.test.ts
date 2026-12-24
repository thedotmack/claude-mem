import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = [
  'const api = {',
  '  get: async (id) => {',
  '    return id;',
  '  },',
  "  'k-v': function (x) { return x; },",
  '  users: { list: () => 1 },',
  '  post(body) { return body; },',
  '  limit: 3,',
  '};',
  'module.exports = { run: () => 2 };',
  'export default { setup: function* () { yield 3; } };',
  'client.query({ onDone: () => 4 });',
].join('\n');

for (const file of ['api.js', 'api.ts', 'api.tsx']) {
  test(`${file}: functions held by an object are listed beside its shorthand methods`, () => {
    const symbols = parseFile(source, file).symbols;
    expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`))
      .toEqual(['method get', "method 'k-v'", 'method list', 'method post', 'method run', 'method setup']);
    expect(symbols[0].signature).toBe('get: async (id) =>');
    expect(unfoldSymbol(source, file, 'get')).toContain('    return id;\n  }');
    expect(unfoldSymbol(source, file, 'onDone')).toBeNull();
  }, 120000);
}

test('an object typed with `as const` or `satisfies` keeps its functions', () => {
  const typed = 'export const a = { one: () => 1 } as const;\nconst b = { two: () => 2 } satisfies Api;';
  expect(parseFile(typed, 'typed.ts').symbols.map(symbol => symbol.name)).toEqual(['one', 'two']);
}, 120000);

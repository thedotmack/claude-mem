import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const SOURCE = `class Values
  def value
    :reader
  end
  def value=(value)
    @value = value
  end
  def +(other)
    :addition
  end
  def -@
    :negation
  end
  def [](key)
    :lookup
  end
  def []=(key, value)
    :assignment
  end
  def Capital
    :capitalized
  end
  def ready?
    true
  end
  def reset!
    nil
  end
  def self.value=(value)
    @default = value
  end
  def self.[](key)
    :singleton_lookup
  end
  def self.Capital
    :singleton_capitalized
  end
end
def Values.[]=(key, value)
  :explicit_assignment
end`;

describe('Ruby special method names', () => {
  test('retains setters, operators and capitalized names beside ordinary methods', () => {
    const parsed = parseFile(SOURCE, 'values.rb');
    expect(parsed.symbols.map(symbol => symbol.name)).toEqual(['Values', 'Values.[]=']);
    const methods = parsed.symbols[0].children ?? [];
    expect(methods.map(symbol => symbol.name)).toEqual([
      'value', 'value=', '+', '-@', '[]', '[]=', 'Capital', 'ready?', 'reset!',
      'self.value=', 'self.[]', 'self.Capital',
    ]);
    expect(methods.every(symbol => symbol.kind === 'method')).toBe(true);
    expect(methods.map(symbol => symbol.signature)).toEqual([
      'def value', 'def value=(value)', 'def +(other)', 'def -@', 'def [](key)',
      'def []=(key, value)', 'def Capital', 'def ready?', 'def reset!',
      'def self.value=(value)', 'def self.[](key)', 'def self.Capital',
    ]);
  }, 120000);

  test('retains the complete operator token across Ruby operator families', () => {
    const operators = ['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>',
      '<=>', '==', '===', '!=', '=~', '!~', '<', '<=', '>', '>=', '[]'];
    const unary = ['+@', '-@', '~', '!'];
    const definitions = [
      ...operators.map(name => `def ${name}(other)\n  other\nend`),
      ...unary.map(name => `def ${name}\n  self\nend`),
    ];
    const source = definitions.join('\n');
    expect(parseFile(source, 'operators.rb').symbols.map(symbol => symbol.name))
      .toEqual([...operators, ...unary]);
    for (const [index, name] of [...operators, ...unary].entries()) {
      expect(unfoldSymbol(source, 'operators.rb', name)).toContain(definitions[index]);
    }
  }, 120000);

  test('native search identities unfold the intended instance or singleton implementation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-ruby-special-methods-'));
    try {
      writeFileSync(join(dir, 'values.rb'), SOURCE);
      for (const [query, body, excluded] of [
        ['Values#value=', '@value = value', '@default = value'],
        ['Values.value=', '@default = value', '@value = value'],
        ['Values#[]=', ':assignment', ':explicit_assignment'],
        ['Values.[]=', ':explicit_assignment', ':assignment'],
        ['Values#Capital', ':capitalized', ':singleton_capitalized'],
        ['Values.Capital', ':singleton_capitalized', ':capitalized'],
      ]) {
        const result = await searchCodebase(dir, query);
        expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual([query]);
        const unfolded = unfoldSymbol(SOURCE, 'values.rb', result.matchingSymbols[0].symbolName);
        expect(unfolded).toContain(body);
        expect(unfolded).not.toContain(excluded);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});

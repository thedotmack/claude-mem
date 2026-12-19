import { expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const source = [
  'class Reading:',
  '    @property',
  '    def value(self):',
  '        """Read the current measurement."""',
  '        return self._value',
  '',
  '    @value.setter',
  '    def value(self, replacement):',
  '        self._value = replacement',
  '',
  '    @value.deleter',
  '    def value(self):',
  '        del self._value',
  '',
  '    @decorate',
  '    def ordinary(self):',
  '        return "ordinary method"',
].join('\n');

test('Python property accessors have distinct native outline identities', () => {
  expect(parseFile(source, 'reading.py').symbols[0].children?.map(symbol => [symbol.name, symbol.kind])).toEqual([
    ['get value', 'getter'], ['set value', 'setter'], ['delete value', 'method'], ['ordinary', 'method'],
  ]);
}, 120000);

test('each Python accessor unfolds its own decorated implementation', () => {
  for (const [name, body, excluded] of [
    ['get value', 'return self._value', 'self._value = replacement'],
    ['set value', 'self._value = replacement', 'return self._value'],
    ['delete value', 'del self._value', 'self._value = replacement'],
  ]) {
    const unfolded = unfoldSymbol(source, 'reading.py', `Reading.${name}`);
    expect(unfolded).toContain(body);
    expect(unfolded).not.toContain(excluded);
  }
  expect(unfoldSymbol(source, 'reading.py', 'Reading.value')).toContain('return self._value');
  expect(unfoldSymbol(source, 'reading.py', 'Reading.ordinary')).toContain('ordinary method');
}, 120000);

test('search results for a Python property unfold to different accessor bodies', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cm-python-properties-'));
  try {
    writeFileSync(join(directory, 'reading.py'), source);
    const matches = (await searchCodebase(directory, 'value')).matchingSymbols;
    expect(matches.map(match => match.symbolName).sort()).toEqual([
      'Reading.delete value', 'Reading.get value', 'Reading.set value',
    ]);
    expect(new Set(matches.map(match => unfoldSymbol(source, 'reading.py', match.symbolName))).size).toBe(3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120000);

test('property replacement decorators and unrelated decorators retain their own identities', () => {
  const replacement = [
    'class Derived:',
    '    @Base.value.getter',
    '    def value(self): return "replacement getter"',
    '    @getter',
    '    def ordinary(self): return "unrelated decorator"',
    '    @registry.setter("field")',
    '    def registered(self): return "decorator call"',
  ].join('\n');
  expect(parseFile(replacement, 'derived.py').symbols[0].children?.map(symbol => symbol.name)).toEqual([
    'get value', 'ordinary', 'registered',
  ]);
  expect(unfoldSymbol(replacement, 'derived.py', 'Derived.get value')).toContain('@Base.value.getter');
}, 120000);

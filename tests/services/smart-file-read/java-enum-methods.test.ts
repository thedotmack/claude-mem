import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = [
  'enum Level {',
  '  LOW, HIGH;',
  '  Level() {}',
  '  String label() { return "level"; }',
  '}',
  'enum Color {',
  '  RED;',
  '  String label() { return "color"; }',
  '}',
].join('\n');

test('a Java enum owns its constructors and methods', () => {
  const symbols = parseFile(source, 'Level.java').symbols;
  expect(symbols.map(symbol => symbol.name)).toEqual(['Level', 'Color']);
  expect(symbols[0].children?.map(symbol => symbol.name)).toEqual(['Level()', 'label']);
  expect(unfoldSymbol(source, 'Level.java', 'Color.label')).toContain('return "color"');
}, 120000);

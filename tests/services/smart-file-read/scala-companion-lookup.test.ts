import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

for (const [kind, first] of [['class', ''], ['trait', ''], ['enum', '  case Red\n']]) {
  test(`a Scala ${kind} and its companion object have their own lookup names`, () => {
    const source = `${kind} Color {\n${first}  def label = "instance"\n}\nobject Color {\n  def label = "companion"\n  def parse = 1\n}\n`;
    const unfold = (name: string) => unfoldSymbol(source, 'Color.scala', name);
    expect(parseFile(source, 'Color.scala').symbols.map(symbol => symbol.name)).toEqual(['Color', 'object Color']);
    expect(unfold('Color.label')).toContain('"instance"');
    expect(unfold('object Color.label')).toContain('"companion"');
    // A member only the companion has keeps the lookup it had.
    expect(unfold('Color.parse')).toContain('def parse');
  }, 120000);
}

test('a Scala object keeps its name when no member is shared', () => {
  expect(parseFile('class Id(x: Int) {\n  def show = 1\n}\nobject Id {\n  def parse = 1\n}\n', 'Id.scala').symbols.map(symbol => symbol.name)).toEqual(['Id', 'Id']);
  expect(parseFile('object Main {\n  def run = 1\n}\n', 'Main.scala').symbols.map(symbol => symbol.name)).toEqual(['Main']);
}, 120000);

test("a companion's method comes before the declaration its trait requires", () => {
  const source = 'trait Color {\n  def parse: Int\n  def label = "instance"\n}\nobject Color {\n  def label = "companion"\n  def parse: Int = 1\n}\n';
  expect(unfoldSymbol(source, 'Color.scala', 'Color.parse')).toContain('def parse: Int = 1');
  expect(unfoldSymbol(source, 'Color.scala', 'Color.label')).toContain('"instance"');
}, 120000);

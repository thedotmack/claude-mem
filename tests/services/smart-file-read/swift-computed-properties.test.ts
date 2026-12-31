import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Swift computed properties, a SwiftUI body among them, are listed and unfold', () => {
  const source = `struct Card: View {
  var title: String
  @State private var open = false
  var body: some View {
    var local: Int { 1 }
    return Text(title)
  }
  static var sample: Card { Card(title: "a") }
  var width: Int {
    get { 1 }
    set { print(newValue) }
  }
}
extension Card { var short: String { title } }
enum Mode { case on; var label: String { "on" } }
var version: Int { 1 }
`;
  const file = parseFile(source, 'Card.swift');
  const [card, extension, mode, version] = file.symbols;
  expect(card.children?.map(symbol => `${symbol.kind} ${symbol.signature}`)).toEqual([
    'property var body: some View', 'property static var sample: Card', 'property var width: Int',
  ]);
  expect(extension.children?.map(symbol => symbol.name)).toEqual(['short']);
  expect(mode.children?.map(symbol => symbol.name)).toEqual(['label']);
  expect(version.signature).toBe('var version: Int');
  expect(unfoldSymbol(source, 'Card.swift', 'Card.body')).toContain('return Text(title)\n  }');
  expect(unfoldSymbol(source, 'Card.swift', 'width')).toContain('set { print(newValue) }');
}, 120000);

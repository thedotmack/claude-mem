import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

for (const file of ['reset.css', 'reset.scss']) {
  test(`a universal selector is not read as a comment in ${file}`, () => {
    const source = '* { margin: 0; }\n\n.card { color: red; }\n/*\n * Real note.\n */\n.note { color: blue; }';
    const [, card, note] = parseFile(source, file).symbols;
    expect(card.name).toBe('.card');
    expect(card.jsdoc).toBeUndefined();
    expect(note.jsdoc).toContain('Real note.');
    expect(unfoldSymbol(source, file, '.card')).not.toContain('margin');
    expect(unfoldSymbol(source, file, '.note')).toContain('Real note.');
  }, 120000);
}

test('a line that starts with a dereference or unpacking is not read as a comment', () => {
  expect(parseFile('*first, last = load()\ndef run(): pass', 'unpack.py').symbols.find(symbol => symbol.name === 'run')?.jsdoc).toBeUndefined();
}, 120000);

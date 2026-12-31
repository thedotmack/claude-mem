import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { docCommentSummary, parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import type { CodeSymbol } from '../../../src/services/smart-file-read/parser.js';

const flat = (symbols: CodeSymbol[]): CodeSymbol[] => symbols.flatMap(symbol => [symbol, ...flat(symbol.children ?? [])]);
const summaries = (source: string, file: string) => Object.fromEntries(flat(parseFile(source, file).symbols)
  .map(symbol => [symbol.name, symbol.jsdoc && docCommentSummary(symbol.jsdoc)]));

test('a comment above a decorator that spans lines is read', () => {
  const source = [
    '/** Shows a card. */', '@Component({', "  selector: 'card',", '})', 'export class Card {',
    '  @Input({', '    required: true,', '  }) title: string;', '  plain() {}',
    '  /** Saves it. */', '  @Listen({', '    once: true,', '  })', '  save() {}', '}',
  ].join('\n');
  expect(summaries(source, 'card.ts')).toEqual({ Card: 'Shows a card.', plain: undefined, save: 'Saves it.' });
  expect(unfoldSymbol(source, 'card.ts', 'Card.save')).toContain('Saves it.');
  expect(unfoldSymbol(source, 'card.ts', 'Card.plain')).not.toContain('required');
  const python = '# Lists users.\n@app.route(\n    "/users",\n    methods=["GET"],\n)\ndef users(): pass';
  expect(summaries(python, 'routes.py').users).toBe('# Lists users.');
}, 120000);

test('a comment above a Rust attribute that spans lines is read', () => {
  const source = '/// Holds a user.\n#[derive(\n    Debug,\n    Clone,\n)]\npub struct User;';
  expect(summaries(source, 'user.rs')).toEqual({ User: 'Holds a user.' });
  expect(unfoldSymbol(source, 'user.rs', 'User')).toContain('Holds a user.');
}, 120000);

test('a comment above a C++ template line is read', () => {
  const source = '/// Adds one.\ntemplate <typename T>\nT add(T x) { return x; }\n\n/** Holds items. */\ntemplate <\n  class T>\nclass Bag {};\ntemplate <class T> T same(T x) { return x; }\nint plain() { return 1; }';
  expect(summaries(source, 'bag.hpp')).toEqual({ add: 'Adds one.', Bag: 'Holds items.', same: undefined, plain: undefined });
}, 120000);

test('a comment above a Sorbet signature is read, and the signature unfolds with its method', () => {
  const source = [
    'class Payment', '  # Charges the card.', '  sig { params(cents: Integer).returns(String) }', '  def charge(cents)', '    cents.to_s', '  end', '',
    '  # Finds one.', '  sig do', '    params(id: Integer)', '      .returns(Payment)', '  end', '  def self.find(id); end', '',
    '  sig { returns(Integer) }', '  attr_reader :cents', '  def none; end', 'end',
  ].join('\n');
  expect(summaries(source, 'payment.rb')).toEqual({
    Payment: undefined, charge: '# Charges the card.', 'self.find': '# Finds one.', none: undefined,
  });
  expect(unfoldSymbol(source, 'payment.rb', 'Payment#charge')).toContain(source.split('\n').slice(1, 6).join('\n'));
  expect(unfoldSymbol(source, 'payment.rb', 'Payment.find')).toContain(source.split('\n').slice(7, 13).join('\n'));
  expect(unfoldSymbol(source, 'payment.rb', 'Payment#none')).not.toContain('sig');
}, 120000);

const blocks: [string, string, string][] = [
  ['doc.lua', '--[[\n  Opens it.\n]]\nfunction open() end\n--[==[ Closes it. ]==]\nfunction close() end\nlocal t = a[b[1]]\nfunction none() end', 'function open'],
  ['doc.hs', 'module Doc where\n\n{- | Opens it.\n   Twice.\n-}\nopen x = x\n\n{- Closes it. -}\nclose x = x\n\nnone x = x', 'open x'],
  ['doc.rb', '=begin\nOpens it.\n=end\ndef open; end\n# Closes it.\ndef close; end\nputs 1\ndef none; end', 'def open'],
  ['doc.pas', 'unit Doc;\ninterface\n{ Opens it.\n  Twice. }\nprocedure open;\n(* Closes it. *)\nprocedure close;\n{$IFDEF X}\nprocedure none;\n{$ENDIF}\nimplementation\nend.', 'procedure open'],
];
for (const [file, source, declaration] of blocks) {
  test(`a block comment is read in ${file}`, () => {
    const read = summaries(source, file);
    expect(read.open).toBe('Opens it.');
    expect(read.close?.replace(/^# /, '')).toBe('Closes it.');
    expect(read.none).toBeUndefined();
    const unfolded = unfoldSymbol(source, file, 'open');
    expect(unfolded).toContain('Opens it.');
    expect(unfolded).toContain(declaration);
  }, 120000);
}

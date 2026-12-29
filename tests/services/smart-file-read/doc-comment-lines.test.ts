import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

function symbol(content: string, filename: string, path: string[]) {
  let symbols = parseFile(content, filename).symbols;
  let found;
  for (const name of path) {
    found = symbols.find(s => s.name === name);
    expect(found).toBeDefined();
    symbols = found!.children ?? [];
  }
  return found!;
}

describe('smart outline doc comments take only comment lines', () => {
  test('a `#` line is code outside the languages whose comments start with it', () => {
    expect(symbol('class Counter {\n  #count = 0;\n  increment() { return ++this.#count; }\n}', 'counter.js', ['Counter', 'increment']).jsdoc).toBeUndefined();
    expect(symbol('#!/usr/bin/env node\n\nfunction main(): void {}', 'cli.ts', ['main']).jsdoc).toBeUndefined();
    expect(symbol('#include <stdio.h>\n\nint main(void) { return 0; }', 'main.c', ['main']).jsdoc).toBeUndefined();
    expect(symbol('#pragma once\n#include <string>\n\nclass Widget {};', 'widget.hpp', ['Widget']).jsdoc).toBeUndefined();
    expect(symbol('#[derive(Debug, Clone)]\npub struct Point {\n    x: i32,\n}', 'lib.rs', ['Point']).jsdoc).toBeUndefined();
  }, 120000);

  test('a `#` comment still documents what follows it, a shebang does not', () => {
    expect(symbol('# Builds the site.\nbuild() {\n  echo build\n}', 'tools.sh', ['build']).jsdoc).toBe('# Builds the site.');
    expect(symbol('#!/usr/bin/env bash\n\nbuild() {\n  echo build\n}', 'tools.sh', ['build']).jsdoc).toBeUndefined();
    expect(symbol('# Loads a user.\ndef load\n  1\nend', 'user.rb', ['load']).jsdoc).toBe('# Loads a user.');
  }, 120000);

  test('a Rust outer attribute is passed over, not taken as the comment', () => {
    expect(symbol('/// A documented struct.\n#[derive(Debug)]\npub struct Doc {}', 'lib.rs', ['Doc']).jsdoc).toBe('/// A documented struct.');
  }, 120000);

  test('an `@` line is code in languages without decorators', () => {
    expect(symbol('class Counter\n  @@count = 0\n  def self.increment\n    @@count += 1\n  end\nend', 'counter.rb', ['Counter', 'self.increment']).jsdoc).toBeUndefined();
    expect(symbol('@use "sass:math";\n\n.button {\n  color: red;\n}', 'style.scss', ['.button']).jsdoc).toBeUndefined();
    expect(symbol('class Cache {\n  @Synchronized fun hits(): Int = 1\n\n  fun size(): Long = 2\n}', 'Cache.kt', ['Cache', 'size']).jsdoc).toBeUndefined();
  }, 120000);

  test('a decorated field is not the comment of the member below it', () => {
    const card = [
      'export class UserCard {',
      '  /** The user to show. */',
      '  @Input() user!: User;',
      '  @Output() saved = new EventEmitter<User>();',
      '',
      '  get title() { return this.user.name; }',
      '',
      '  // Closes the card.',
      '  @HostListener("window:blur") @Debounce(100) // after a pause',
      '  @Log',
      '  close() {}',
      '}',
    ].join('\n');
    for (const file of ['card.ts', 'card.tsx']) {
      expect(symbol(card, file, ['UserCard', 'get title']).jsdoc).toBeUndefined();
      expect(unfoldSymbol(card, file, 'title')).toBe(`// 📍 ${file} L5-6\n\n  get title() { return this.user.name; }`);
      expect(symbol(card, file, ['UserCard', 'close']).jsdoc).toStartWith('// Closes the card.');
      expect(unfoldSymbol(card, file, 'close')).toStartWith(`// 📍 ${file} L7-11\n`);
    }

    const element = 'class Card extends LitElement {\n  // Shown first.\n  @property({ type: String }) name = "";\n  render() {}\n}';
    expect(symbol(element, 'card.js', ['Card', 'render']).jsdoc).toBeUndefined();
    expect(unfoldSymbol(element, 'card.js', 'render')).toBe('// 📍 card.js L4-4\n  render() {}');
  }, 120000);
});

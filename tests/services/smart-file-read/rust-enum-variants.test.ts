import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

const variants = (source: string) => parseFile(source, 'message.rs').symbols[0].children?.map(variant => variant.signature);

describe('Rust enum variant signatures', () => {
  test('stop at the variant when several share a line', () => {
    expect(variants('enum Code { Unit, Byte(u8), Three = 3 }\n')).toEqual(['Unit', 'Byte(u8)', 'Three = 3']);
  }, 120000);

  test('keep a tuple variant written over several lines', () => {
    expect(variants('pub enum Message {\n    Color(\n        i32,\n        u8,\n    ),\n    Quit,\n}\n'))
      .toEqual(['Color( i32, u8, )', 'Quit']);
  }, 120000);

  test('leave out the fields of a struct variant, as for a struct', () => {
    expect(variants('enum Shape {\n    Move { x: i32, y: i32 }, Write(String),\n}\n')).toEqual(['Move', 'Write(String)']);
  }, 120000);
});

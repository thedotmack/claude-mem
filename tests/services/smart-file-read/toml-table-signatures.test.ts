import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

test('a TOML table signature is its header, without the first inline table', () => {
  const source = '[dependencies]\nserde = { version = "1" }\n\n[[bin]] # the tool\npath = { a = 1 }\n\n[tool."x.y"]\nz = 1\n';
  expect(parseFile(source, 'Cargo.toml').symbols.map(symbol => symbol.signature))
    .toEqual(['[dependencies]', '[[bin]]', '[tool."x.y"]']);
}, 120000);

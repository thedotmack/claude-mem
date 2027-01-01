import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

test('a Kotlin wildcard import ends before the comment that follows it', () => {
  const source = 'import java.io.File // files\nimport kotlin.math.*\n\n/** Draws shapes. */\nclass Canvas {}\n';
  const file = parseFile(source, 'Canvas.kt');
  expect(file.imports).toEqual(['import java.io.File', 'import kotlin.math.*']);
  expect(file.symbols[0].jsdoc).toBe('/** Draws shapes. */');
}, 120000);

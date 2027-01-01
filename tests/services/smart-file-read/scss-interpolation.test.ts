import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

test('SCSS signatures keep `#{…}` interpolation', () => {
  const source = [
    '.btn-#{$name}:hover { color: red; }',
    '.#{$prefix}-card,',
    '.card { color: blue; }',
    '@mixin icon($path: "#{$root}/icons") { background: url($path); }',
    '@function asset($path: "#{$root}/a") { @return $path; }',
    '.plain { color: green; }',
  ].join('\n');
  expect(parseFile(source, 'buttons.scss').symbols.map(symbol => symbol.signature)).toEqual([
    '.btn-#{$name}:hover',
    '.#{$prefix}-card, .card',
    '@mixin icon($path: "#{$root}/icons")',
    '@function asset($path: "#{$root}/a")',
    '.plain',
  ]);
}, 120000);

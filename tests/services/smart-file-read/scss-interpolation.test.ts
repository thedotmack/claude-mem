import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a value with interpolation does not become part of the next nested selector', () => {
  const source = [
    '.panel {',
    '  width: calc(100% - #{$gap});',
    '  margin: 0;',
    '  &.is-open { height: auto; }',
    '  @media #{$wide} { .title { color: red; } }',
    '  background: url("#{$é}/x.png");',
    '  .body { --size: #{$size}; .text { color: blue; } }',
    '}',
  ].join('\n');
  expect(parseFile(source, 'panel.scss').symbols.map(symbol => symbol.name)).toEqual([
    '.panel', '&.is-open', '@media #{$wide}', '.body', '.text',
  ]);
  expect(unfoldSymbol(source, 'panel.scss', '&.is-open')).toBe('// 📍 panel.scss L4-4\n  &.is-open { height: auto; }');
}, 120000);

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

import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = [
  '@media print {',
  '  .page { color: black }',
  '}',
  '@media (min-width: 600px) and (orientation: landscape) {',
  '  .page { color: red }',
  '}',
  '@supports (display: grid) {',
  '  .grid { display: grid }',
  '}',
  '@layer base {',
  '  .base { margin: 0 }',
  '}',
].join('\n');

for (const file of ['page.css', 'page.scss']) {
  test(`${file}: conditional groups are listed under their condition`, () => {
    const symbols = parseFile(source, file).symbols;
    expect(symbols.map(symbol => symbol.name)).toEqual([
      '@media print',
      '@media (min-width: 600px) and (orientation: landscape)',
      '@supports (display: grid)',
      '@layer base',
    ]);
    expect(symbols.map(symbol => symbol.children!.map(child => child.name))).toEqual([['.page'], ['.page'], ['.grid'], ['.base']]);
    expect(unfoldSymbol(source, file, '@media (min-width: 600px) and (orientation: landscape)')).toContain('color: red');
    expect(unfoldSymbol(source, file, '@media print.\\.page')).toContain('color: black');
  }, 120000);
}

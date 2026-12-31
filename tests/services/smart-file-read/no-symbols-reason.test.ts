import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { explainNoSymbols, parseFile } from '../../../src/services/smart-file-read/parser.js';

const reason = (content: string, name: string) => explainNoSymbols(parseFile(content, name), content, name);

test('an outline without symbols says why, and does not call a supported language unsupported', () => {
  for (const [content, name, language] of [
    ["export const LIMIT = 5;\nexport const NAME = 'a';\n", 'limits.ts', 'typescript'],
    ['import sys\nprint(sys.argv)\n', 'run.py', 'python'],
    ['SELECT id FROM users;\n', 'report.sql', 'sql'],
  ]) {
    expect(reason(content, name)).toStartWith(`No functions, classes or types found in ${name} (${language}, `);
    expect(reason(content, name)).toContain('read the file instead');
  }
  expect(reason('# nothing\n', 'notes.xyz')).toContain('language is not supported');
  expect(reason('\n', 'blank.ts')).toBe('blank.ts is empty.');
}, 120000);

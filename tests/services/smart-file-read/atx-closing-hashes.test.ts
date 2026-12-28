import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = '# Guide #\n\n## Setup ##  \n\nRun it.\n\n## Learn C#\n\n## Issue \\#\n\n## Tag #1\n';

test('the closing hashes of an ATX heading are not part of its name', () => {
  const sections = parseFile(source, 'guide.md').symbols;
  expect(sections.map(section => section.name)).toEqual(['Guide', 'Setup', 'Learn C#', 'Issue \\#', 'Tag #1']);
  expect(sections[1].signature).toBe('## Setup');
  expect(unfoldSymbol(source, 'guide.md', 'Setup')).toContain('Run it.');
}, 120000);

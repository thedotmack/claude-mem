import { expect, test } from 'bun:test';
import { parseMemoryFrontmatter } from '../../src/services/memory/ingest.js';

const parse = (...lines: string[]) => ['\n', '\r\n'].map(newline =>
  parseMemoryFrontmatter(['---', ...lines, '---', 'Body', ''].join(newline)).frontmatter);

test('a description written as a YAML block keeps its text', () => {
  const rest = { name: 'Deploys', type: 'project' };
  for (const marker of ['>', '>-', '>+', '>2-', '>- # folded']) {
    for (const parsed of parse('name: Deploys', `description: ${marker}`, '  Deploys go out: on Tuesdays,', '  after the tests pass.', 'metadata:', '  type: project')) {
      expect(parsed).toEqual({ ...rest, description: 'Deploys go out: on Tuesdays, after the tests pass.' });
    }
  }
  for (const parsed of parse('description: |', '  First line', '    indented', '', '  Last line', 'name: Deploys', 'type: project')) {
    expect(parsed).toEqual({ ...rest, description: 'First line\n  indented\n\nLast line' });
  }
  for (const parsed of parse('description: >-', '  One', '  paragraph.', '', '  Another.')) {
    expect(parsed.description).toBe('One paragraph.\nAnother.');
  }
});

test('a long value wrapped over several lines is read whole', () => {
  for (const parsed of parse('description: "Use the staging key,', '  never the live one"', 'name:', '  Keys')) {
    expect(parsed).toEqual({ description: 'Use the staging key, never the live one', name: 'Keys' });
  }
  for (const parsed of parse('description:', 'name: Keys')) expect(parsed).toEqual({ description: '', name: 'Keys' });
});

import { expect, it } from 'bun:test';
import {
  observationSearchText,
  promptSearchText,
  summarySearchText,
  textHash,
} from '../../../src/services/vector/search-documents.js';

it('joins observation fields and puts each fact on its own line', () => {
  expect(observationSearchText({ title: ' Title ', subtitle: null, narrative: 'Body', text: 'Raw', facts: '["a","b"," "]' }))
    .toBe('Title\nBody\nRaw\na\nb');
});

it('joins searchable summary fields in document order', () => {
  expect(summarySearchText({
    request: 'Request', investigated: null, learned: 'Learned', completed: '', next_steps: 'Next', notes: 'Notes',
  })).toBe('Request\nLearned\nNext\nNotes');
});

it('returns empty text when all searchable fields are blank', () => {
  expect(observationSearchText({ title: null, subtitle: '', narrative: ' \n', text: null, facts: '[]' })).toBe('');
  expect(summarySearchText({
    request: null, investigated: null, learned: null, completed: null, next_steps: null, notes: null,
  })).toBe('');
  expect(promptSearchText({ prompt_text: '\t　' })).toBe('');
  expect(promptSearchText({ prompt_text: 'What changed?' })).toBe('What changed?');
});

it('hashes the document text with SHA-256', () => {
  expect(textHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

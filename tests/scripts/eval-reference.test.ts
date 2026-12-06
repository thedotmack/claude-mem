import { expect, test } from 'bun:test';
import { fieldTexts } from '../../scripts/eval/lib/fragments.js';
import { chunkDocument, quantize, scoreInt8 } from '../../scripts/eval/lib/reference.js';

test('document chunks preserve source characters and use at most four prefixed inputs', () => {
  const chunks = chunkDocument('日本語🐈英語と追加の文章', text => [...`passage: ${text}`].length + 2, 14);
  expect(chunks).toEqual(['日本語', '🐈英語', 'と追加', 'の文章']);
  expect(chunkDocument('abcdefghijklm', text => text.length, 3)).toEqual(['abc', 'def', 'ghi', 'jkl']);
});

test('field fragments follow Chroma narrative, text, facts, and title fallback', () => {
  const headings = { title: ' Title ', subtitle: ' Subtitle ' };
  expect(fieldTexts({ ...headings, narrative: 'story', text: 'original', facts: ['one', 'two'] }))
    .toEqual(['story', 'original', 'one', 'two']);
  expect(fieldTexts({ ...headings, narrative: null })).toEqual(['Title\nSubtitle']);
});

test('int8 scoring multiplies by each document scale and keeps the query in fp32', () => {
  const query = Float32Array.of(0.75, -0.5);
  const document = quantize(Float32Array.of(0.5, -1));
  expect([...document.values]).toEqual([64, -127]);
  expect(document.scale).toBe(1 / 127);
  expect(scoreInt8(query, document)).toBeCloseTo((0.75 * 64 + 0.5 * 127) / 127, 10);
  expect(scoreInt8(query, quantize(Float32Array.of(0, 0)))).toBe(0);
});

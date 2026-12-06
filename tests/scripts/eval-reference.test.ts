import { expect, test } from 'bun:test';
import { BASELINE_VECTOR_CANDIDATES, selectBaselineCandidates } from '../../scripts/eval/lib/baseline.js';
import { fieldTexts } from '../../scripts/eval/lib/fragments.js';
import { chunkDocument, quantize, scoreInt8 } from '../../scripts/eval/lib/reference.js';
import { assertTokenBudget, embeddingCacheKey } from '../../scripts/eval/lib/embedding.js';
import { LocalEmbedder } from '../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../src/services/vector/models.js';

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

test('the project-filtered Chroma baseline fills its row window after deduplicating fragments', () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, created_at_epoch: i }));
  const repeated = Array.from({ length: 2_000 }, () => rows[0]);
  const underfilled = [...repeated.slice(0, 100), ...rows];
  expect(selectBaselineCandidates(underfilled, BASELINE_VECTOR_CANDIDATES)).toEqual(rows.slice(0, 100));
  expect(selectBaselineCandidates([...repeated, ...rows], BASELINE_VECTOR_CANDIDATES)).toEqual([rows[0]]);
});

test('int8 scoring multiplies by each document scale and keeps the query in fp32', () => {
  const query = Float32Array.of(0.75, -0.5);
  const document = quantize(Float32Array.of(0.5, -1));
  expect([...document.values]).toEqual([64, -127]);
  expect(document.scale).toBe(1 / 127);
  expect(scoreInt8(query, document)).toBeCloseTo((0.75 * 64 + 0.5 * 127) / 127, 10);
  expect(scoreInt8(query, quantize(Float32Array.of(0, 0)))).toBe(0);
});

test('the evaluation cache separates model revisions and both role prefixes', () => {
  const model = EMBEDDING_MODELS['multilingual-e5-small'];
  const inputs = [
    new LocalEmbedder(model, undefined, { revision: 'one' }),
    new LocalEmbedder(model, undefined, { revision: 'two' }),
    new LocalEmbedder({ ...model, queryPrefix: 'question: ' }, undefined, { revision: 'one' }),
    new LocalEmbedder({ ...model, passagePrefix: 'document: ' }, undefined, { revision: 'one' }),
  ];
  expect(new Set(inputs.map(embedder => embedder.modelId)).size).toBe(1);
  for (const role of ['query', 'passage'] as const) {
    expect(new Set(inputs.map(embedder => embeddingCacheKey(embedder, ['text'], role))).size).toBe(inputs.length);
  }
});

test('the runtime probe rejects a field passage beyond the matching tokenizer and model limits', () => {
  const tokenizer = { model_max_length: 512, encode: (text: string) => text.split(' ') };
  const maxTokens = EMBEDDING_MODELS['multilingual-e5-small'].maxTokens;
  expect(tokenizer.model_max_length).toBe(maxTokens);
  const input = (words: number) => 'passage: ' + Array(words).fill('word').join(' ');
  expect(() => assertTokenBudget([input(511)], tokenizer.encode, maxTokens, 'Passage')).not.toThrow();
  expect(() => assertTokenBudget([input(512)], tokenizer.encode, maxTokens, 'Passage'))
    .toThrow('Passage exceeds model token cap');
});

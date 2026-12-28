import { join } from 'node:path';
import type { EvalDataset, EvalDocument } from '../lib/arm.js';
import { downloadIfMissing } from '../lib/files.js';
import { sampleWithSeed } from '../lib/random.js';

export const LANGUAGE_PAIRS = ['en-en', 'ja-en', 'zh-en', 'zh-zh', 'ja-ja'] as const;
export type LanguagePair = typeof LANGUAGE_PAIRS[number];

const REVISION = 'dbbdc71053870f1663cc169d9cb1e1a0c902beff';
const URL = `https://huggingface.co/datasets/zc277584121/memsearch-memory-retrieval/resolve/${REVISION}/data`;
const FIXTURES = join(import.meta.dir, '..', 'fixtures');
const QUERY_COUNT = 600;
const JAPANESE_DOCUMENT_COUNT = 200;
const SAMPLE_SEED = 1;
const PROJECT = 'memsearch';

interface Chunk {
  chunk_id: string;
  content: string;
  heading: string;
  date: string;
}

interface Question {
  query_id: string;
  query: string;
  query_type: string;
  positive_chunk_ids: string[];
}

interface JapaneseQuery { queryId: string; ja: string }
interface JapaneseDocument { chunkId: string; ja: string }

async function loadRows<T>(cacheDir: string, name: string): Promise<T[]> {
  const filename = `${name}.jsonl`;
  const file = join(cacheDir, filename);
  await downloadIfMissing(file, `${URL}/${filename}`);
  return (await Bun.file(file).text()).trim().split('\n').map(line => JSON.parse(line) as T);
}

function fixtureMap<T extends { ja: string }>(rows: T[], key: (row: T) => string, expectedIds: string[]) {
  const translations = new Map(rows.map(row => [key(row), row.ja]));
  if (rows.length !== expectedIds.length || translations.size !== expectedIds.length) {
    throw new Error('Japanese fixture has an unexpected number of rows');
  }
  for (const id of expectedIds) {
    if (!translations.get(id)?.trim()) throw new Error(`Missing Japanese translation for ${id}`);
  }
  return translations;
}

export async function loadMemsearch(cacheDir: string, pair: LanguagePair): Promise<EvalDataset> {
  const chineseQueries = pair.startsWith('zh-');
  const japaneseDocuments = pair === 'ja-ja';
  const [english, corpus, chinese] = await Promise.all([
    loadRows<Question>(cacheDir, 'queries_en'),
    loadRows<Chunk>(cacheDir, pair === 'zh-zh' ? 'corpus_zh' : 'corpus_en'),
    chineseQueries ? loadRows<Question>(cacheDir, 'queries_zh') : [],
  ]);
  const sample = sampleWithSeed(english, QUERY_COUNT, SAMPLE_SEED);
  const chunks = japaneseDocuments ? sampleWithSeed(corpus, JAPANESE_DOCUMENT_COUNT, SAMPLE_SEED) : corpus;
  const chunkIds = new Set(chunks.map(chunk => chunk.chunk_id));
  const hasEvidence = (q: Question) => q.positive_chunk_ids.length > 0
    && q.positive_chunk_ids.every(id => chunkIds.has(id));
  const questions = japaneseDocuments ? sample.filter(hasEvidence) : sample;
  const queryText = new Map((chineseQueries ? chinese : english).map(q => [q.query_id, q.query]));
  let translatedDocs: Map<string, string> | undefined;
  if (pair === 'ja-en') {
    const translated: JapaneseQuery[] = await Bun.file(join(FIXTURES, 'memsearch-ja-queries.json')).json();
    for (const [id, ja] of fixtureMap(translated, row => row.queryId, sample.map(q => q.query_id))) queryText.set(id, ja);
  }
  if (japaneseDocuments) {
    const translated: { documents: JapaneseDocument[]; queries: JapaneseQuery[] } =
      await Bun.file(join(FIXTURES, 'memsearch-ja-docs.json')).json();
    translatedDocs = fixtureMap(translated.documents, row => row.chunkId, chunks.map(chunk => chunk.chunk_id));
    const eligible = english.filter(hasEvidence);
    for (const [id, ja] of fixtureMap(translated.queries, row => row.queryId, eligible.map(q => q.query_id))) queryText.set(id, ja);
  }
  const docs: EvalDocument[] = chunks.map(chunk => {
    const translation = translatedDocs?.get(chunk.chunk_id);
    // The Japanese fixture translates the body. Use its first line as the
    // required observation title, keeping every indexed word from the fixture.
    const [title, ...body] = translation?.trim().split('\n') ?? [chunk.heading, chunk.content];
    return {
      key: chunk.chunk_id, project: PROJECT, title,
      narrative: body.join('\n'), createdAt: Date.parse(chunk.date),
    };
  });
  return {
    docs,
    queries: questions.map(question => {
      const text = queryText.get(question.query_id);
      if (!text?.trim() || !hasEvidence(question)) throw new Error(`Missing query text or evidence for ${question.query_id}`);
      return {
        key: question.query_id, project: PROJECT, text,
        relevant: question.positive_chunk_ids, group: question.query_type,
      };
    }),
  };
}

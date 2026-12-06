import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS, type EmbeddingModel } from '../../../src/services/vector/models.js';
import type { EvalContext, EvalDocument, EvalQuery } from './arm.js';
import { dot, embedAll, useEvalModelCache } from './embedding.js';

export const REFERENCE_MODELS = ['multilingual-e5-small', 'granite-embedding-97m-multilingual-r2'] as const;
export type ReferenceModel = typeof REFERENCE_MODELS[number];
export const DOCUMENT_UNITS = ['document', 'field'] as const;
export type DocumentUnit = typeof DOCUMENT_UNITS[number];
export const PRECISIONS = ['fp32', 'int8'] as const;
export type Precision = typeof PRECISIONS[number];
export const WEIGHT_DTYPES = ['fp32', 'q8'] as const satisfies readonly EmbeddingModel['dtype'][];

type Fields = Pick<EvalDocument, 'title' | 'subtitle' | 'narrative' | 'facts'>;

export function documentText(doc: Fields): string {
  return [doc.title, doc.subtitle, doc.narrative, ...(doc.facts ?? [])].filter(Boolean).join('\n');
}

export function fieldTexts(doc: Fields & { text?: string | null }): string[] {
  // Mirror ChromaSync.formatObservationDocs. Titles and subtitles are metadata
  // when there is a narrative, raw text, or at least one fact.
  const fragments = [doc.narrative, doc.text].filter((text): text is string => !!text);
  fragments.push(...(doc.facts ?? []));
  if (fragments.length) return fragments;
  const heading = [doc.title.trim(), doc.subtitle?.trim()].filter(Boolean).join('\n');
  return heading ? [heading] : [];
}

export function chunkDocument(text: string, tokenCount: (text: string) => number, maxTokens: number): string[] {
  const chunks: string[] = [];
  if (!text) return chunks;
  if (tokenCount(text) <= maxTokens) return [text];

  const characters = Array.from(text);
  for (let start = 0; start < characters.length && chunks.length < 4;) {
    let best = start;
    let low = start + 1;
    let high = characters.length;
    // Keep the source text intact. Re-encoding token slices can change their
    // length or lose source characters, especially at a CJK token boundary.
    while (low <= high) {
      const end = Math.floor((low + high) / 2);
      if (tokenCount(characters.slice(start, end).join('')) <= maxTokens) {
        best = end;
        low = end + 1;
      } else {
        high = end - 1;
      }
    }
    if (best === start) throw new Error('Model token cap cannot fit one character');
    chunks.push(characters.slice(start, best).join(''));
    start = best;
  }
  return chunks;
}

interface QuantizedVector {
  values: Int8Array;
  scale: number;
}

export function quantize(vector: Float32Array): QuantizedVector {
  let max = 0;
  for (const value of vector) max = Math.max(max, Math.abs(value));
  const scale = max / 127;
  return {
    scale,
    values: scale === 0 ? new Int8Array(vector.length) : Int8Array.from(vector, value => Math.round(value / scale)),
  };
}

export function scoreInt8(query: Float32Array, document: QuantizedVector): number {
  return dot(query, document.values) * document.scale;
}

export async function prepareReferences(
  context: EvalContext, name: ReferenceModel, units: readonly DocumentUnit[], dtype: EmbeddingModel['dtype'],
) {
  const { cacheDir, docs, queries, idByKey } = context;
  const model = EMBEDDING_MODELS[name];
  const AutoTokenizer = await useEvalModelCache(cacheDir);
  const embedder = new LocalEmbedder({ ...model, dtype });
  // If warm fails, embed exposes the original load error cached by LocalEmbedder.
  if (!await embedder.warm()) await embedder.embed(['load probe'], 'query');
  const rssBytes = process.memoryUsage().rss;
  console.error(`${name} ${dtype}: model loaded, RSS ${(rssBytes / 2 ** 20).toFixed(1)} MiB`);

  const tokenizer = units.includes('document') ? await AutoTokenizer.from_pretrained(model.repo) : null;
  const chunks = (doc: EvalDocument) => {
    if (!tokenizer) throw new Error('Document tokenizer is unavailable');
    return chunkDocument(documentText(doc), text => tokenizer.encode(model.passagePrefix + text).length, model.maxTokens);
  };

  const vectorByQuery = new Map<string, Float32Array>();
  const prepared: Array<{
    unit: DocumentUnit;
    inputs: number;
    embeddingMs: number | null;
    rank(query: EvalQuery, precision: Precision, vector?: Float32Array): Array<{ id: number; created_at_epoch: number }>;
  }> = [];
  for (const unit of units) {
    const textByDocument = docs.map(unit === 'document' ? chunks : fieldTexts);
    const texts = textByDocument.flat();
    console.error(`${name}: ${unit}, ${texts.length} passage inputs`);
    const { vectors, embeddingMs } = await embedAll(embedder, texts, cacheDir, 'passage');
    const docsByProject = new Map<string, Array<{
      id: number; created_at_epoch: number; fp32: Float32Array[]; int8: QuantizedVector[];
    }>>();
    let offset = 0;
    docs.forEach((doc, i) => {
      const end = offset + textByDocument[i].length;
      const fp32 = vectors.slice(offset, end);
      offset = end;
      const id = idByKey.get(doc.key);
      if (id === undefined) throw new Error(`Missing SQLite ID for ${doc.key}`);
      if (!fp32.length) return;
      const project = docsByProject.get(doc.project) ?? [];
      project.push({ id, created_at_epoch: doc.createdAt, fp32, int8: fp32.map(quantize) });
      docsByProject.set(doc.project, project);
    });
    prepared.push({
      unit, inputs: texts.length, embeddingMs,
      rank(query: EvalQuery, precision: Precision, vector = vectorByQuery.get(query.key)) {
        if (!vector) throw new Error(`Missing embedding for query ${query.key}`);
        return (docsByProject.get(query.project) ?? []).map(({ id, created_at_epoch, fp32, int8 }) => ({
          id, created_at_epoch,
          score: precision === 'fp32'
            ? Math.max(...fp32.map(chunk => dot(vector, chunk)))
            : Math.max(...int8.map(chunk => scoreInt8(vector, chunk))),
        })).sort((left, right) => right.score - left.score);
      },
    });
  }

  const { vectors } = await embedAll(embedder, queries.map(query => query.text), cacheDir, 'query');
  queries.forEach((query, i) => vectorByQuery.set(query.key, vectors[i]));
  return { rssBytes, prepared, embedder };
}

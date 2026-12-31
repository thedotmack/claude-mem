/**
 * Opt-in reranking of explicit search results (CLAUDE_MEM_SEARCH_RERANK_ENABLED=true): an HTTP reranker from
 * `<dataDir>/remote-embeddings.json` when one is configured, else the configured decision model.
 *
 *   { "enabled": false, "reranker": { "baseUrl": "https://…/v1", "model": "…", "apiKey": "…" } }
 *
 * The top-level `enabled` belongs to remote embeddings and must be present, `false` for a rerank-only file.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isKeyAllowedForEndpoint } from '../../shared/cmem-gateway.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { observationsForInjection } from '../context/ManualMemory.js';
import type { ObservationSearchResult } from '../sqlite/types.js';
import { observationText, scoreTexts } from '../worker/decision-memory-retrieval.js';
import { DREX_OBSERVATION_QUESTION } from '../worker/drex-memory-retrieval.js';
import { decisionProviderFromSettings, decisionTimeoutMs, secureEndpoint } from './DecisionProvider.js';

const MAX_HTTP_DOCUMENTS = 100;

export interface HttpReranker {
  /** One relevance score per document, in the documents' order. */
  rerank(query: string, documents: string[], signal: AbortSignal): Promise<number[]>;
}

export function loadHttpReranker(dataDir: string, fetchImpl: typeof fetch = fetch): HttpReranker | undefined {
  const file = join(dataDir, 'remote-embeddings.json');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 16384 || (process.platform !== 'win32' &&
      (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
    throw new Error('Expected a private remote embeddings file');
  }
  const root = JSON.parse(readFileSync(file, 'utf8'));
  const invalid = new Error('Invalid reranker configuration; check base URL, model and key');
  if (!root || typeof root !== 'object' || typeof root.enabled !== 'boolean') throw invalid;
  const config = root.reranker;
  if (config === undefined || config?.enabled === false) return undefined;
  const model = typeof config?.model === 'string' ? config.model.trim() : '';
  const key = typeof config?.apiKey === 'string' ? config.apiKey.trim() : undefined;
  const url = typeof config?.baseUrl === 'string' ? secureEndpoint(config.baseUrl) : null;
  if (!url || !model || model.length > 256 || (config.apiKey !== undefined && (!key || /\s/.test(key)))) throw invalid;
  if (!url.pathname.endsWith('/rerank')) url.pathname = `${url.pathname.replace(/\/$/, '')}/rerank`;
  if (key && !isKeyAllowedForEndpoint(url.href, key)) throw invalid;

  return {
    async rerank(query, documents, signal) {
      const response = await fetchImpl(url.href, {
        method: 'POST', redirect: 'manual', signal,
        headers: { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
        body: JSON.stringify({ model, query, documents }),
      });
      if (!response.ok) throw new Error(`Rerank request failed with status ${response.status}`);
      const { results } = await response.json() as { results?: { index: number; relevance_score: number }[] };
      const scores = new Array<number | undefined>(documents.length).fill(undefined);
      for (const { index, relevance_score } of Array.isArray(results) ? results : []) {
        if (!Number.isInteger(index) || index < 0 || index >= documents.length || !Number.isFinite(relevance_score)) {
          throw new Error('Invalid rerank response');
        }
        scores[index] = relevance_score;
      }
      if (scores.includes(undefined)) throw new Error('Invalid rerank response');
      return scores as number[];
    },
  };
}

/**
 * `rows` with the most relevant first. Only a sanitized copy of each row leaves the machine; a fully private note
 * is not sent and keeps its place. Any failure keeps the given order.
 */
export async function rerankObservations(rows: ObservationSearchResult[], query: string, context: {
  dataDir: string;
  settings: Partial<SettingsDefaults>;
  fetchImpl?: typeof fetch;
}): Promise<ObservationSearchResult[]> {
  const { dataDir, settings, fetchImpl } = context;
  try {
    const http = loadHttpReranker(dataDir, fetchImpl);
    const provider = http ? null : decisionProviderFromSettings(settings, { fetchImpl });
    if (!http && !provider) return rows;
    const safeQuery = stripMemoryTags(query);
    const safe = observationsForInjection<ObservationSearchResult>(rows)
      .slice(0, provider ? provider.limits.maxObservationsToScore : MAX_HTTP_DOCUMENTS);
    if (!safeQuery || safe.length < 2) return rows;

    const signal = AbortSignal.timeout(decisionTimeoutMs(settings));
    const documents = safe.map(observationText);
    const scores = http
      ? await http.rerank(safeQuery, documents, signal)
      : await scoreTexts(provider!, safeQuery, documents, 'Memory', DREX_OBSERVATION_QUESTION, signal);

    const scoreById = new Map(safe.map((row, i) => [row.id, scores[i]]));
    const best = rows.filter(row => scoreById.has(row.id)).sort((a, b) => scoreById.get(b.id)! - scoreById.get(a.id)!);
    let next = 0;
    return rows.map(row => scoreById.has(row.id) ? best[next++] : row);
  } catch (error) {
    logger.warn('SEARCH', 'Could not rerank search results; keeping their order', {}, error instanceof Error ? error : new Error(String(error)));
    return rows;
  }
}

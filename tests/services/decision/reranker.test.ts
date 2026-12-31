import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHttpReranker, rerankObservations } from '../../../src/services/decision/reranker.js';
import type { ObservationSearchResult } from '../../../src/services/sqlite/types.js';

const row = (id: number, title: string, narrative: string, session = 's'): ObservationSearchResult => ({
  id, memory_session_id: session, project: 'p', text: null, type: 'discovery', title, subtitle: null,
  facts: null, narrative, concepts: null, files_read: null, files_modified: null, prompt_number: 1,
  discovery_tokens: 0, created_at: '2026-12-01T00:00:00.000Z', created_at_epoch: Date.UTC(2026, 11, 1),
});
const rows = [
  row(1, 'first', 'alpha'),
  row(2, 'hidden', '<private>SECRET-ALL</private>', 'manual-x'),
  row(3, 'third', 'gamma <private>SECRET-PART</private>', 'manual-y'),
];

describe('search reranker', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'rerank-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  function configure(reranker: unknown, mode = 0o600) {
    const file = join(dir, 'remote-embeddings.json');
    writeFileSync(file, JSON.stringify({ enabled: false, reranker }));
    chmodSync(file, mode);
  }
  const HTTP = { baseUrl: 'https://rerank.example/v1', model: 'r', apiKey: 'k' };

  it('is absent without a file or a reranker entry, and refuses a readable file or unsafe URL', () => {
    expect(loadHttpReranker(dir)).toBeUndefined();
    configure(undefined);
    expect(loadHttpReranker(dir)).toBeUndefined();
    configure(HTTP, 0o644);
    expect(() => loadHttpReranker(dir)).toThrow('private');
    configure({ ...HTTP, baseUrl: 'http://rerank.example' });
    expect(() => loadHttpReranker(dir)).toThrow('Invalid reranker');
    const file = join(dir, 'remote-embeddings.json');
    writeFileSync(file, JSON.stringify({ reranker: HTTP }));
    chmodSync(file, 0o600);
    expect(() => loadHttpReranker(dir)).toThrow('Invalid reranker');
  });

  it('reorders by relevance without sending private text or dropping rows', async () => {
    configure(HTTP);
    let sent: any;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = { url, redirect: init.redirect, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] }));
    }) as unknown as typeof fetch;

    const result = await rerankObservations(rows, 'query <private>SECRET-QUERY</private>', { dataDir: dir, settings: {}, fetchImpl });

    expect(result.map(r => r.id)).toEqual([3, 2, 1]);
    expect(result[0]).toBe(rows[2]);
    expect(sent.url).toBe('https://rerank.example/v1/rerank');
    expect(sent.redirect).toBe('manual');
    expect(sent.body.documents).toHaveLength(2);
    expect(JSON.stringify(sent.body)).not.toContain('SECRET');
  });

  it.each([
    ['an error status', () => new Response('{}', { status: 500 })],
    ['an incomplete answer', () => new Response(JSON.stringify({ results: [{ index: 0, relevance_score: 1 }] }))],
  ])('keeps the order on %s', async (_case, respond) => {
    configure(HTTP);
    const fetchImpl = (async () => respond()) as unknown as typeof fetch;
    expect(await rerankObservations(rows, 'q', { dataDir: dir, settings: {}, fetchImpl })).toBe(rows);
  });

  it('uses the decision provider when no HTTP reranker is configured, without private text', async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      const { questions } = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ answers: Object.fromEntries(Object.entries(questions as Record<string, { instructions: string }>)
        .map(([id, q]) => [id, { noul: q.instructions.includes('gamma') ? 0.9 : 0.1 }])) }));
    }) as unknown as typeof fetch;
    const settings = { CLAUDE_MEM_DECISION_PROVIDER: 'gemini', CLAUDE_MEM_DECISION_API_KEY: 'k' };

    const result = await rerankObservations(rows, 'q', { dataDir: dir, settings, fetchImpl });

    expect(result.map(r => r.id)).toEqual([3, 2, 1]);
    expect(bodies.join()).not.toContain('SECRET');
  });
});

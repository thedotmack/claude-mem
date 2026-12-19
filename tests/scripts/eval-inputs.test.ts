import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMemsearch } from '../../scripts/eval/datasets/memsearch.js';
import japanese from '../../scripts/eval/fixtures/memsearch-ja-docs.json';
import { downloadIfMissing } from '../../scripts/eval/lib/files.js';
import { requireWarmSemanticSample } from '../../scripts/eval/lib/resource-sample.js';

const EVAL = join(import.meta.dir, '../../scripts/eval');
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'search-eval-inputs-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function evalPrs(...args: string[]) {
  return Bun.spawnSync([process.execPath, join(EVAL, 'search-fusion-eval.ts'), 'prs', ...args], {
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir },
    stdout: 'pipe', stderr: 'pipe',
  });
}

test('the PR evaluator requires an explicit export directory', () => {
  const result = evalPrs();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain('Pass the folder containing prs.json');
});

test('an explicit LOCOMO directory must contain its own input', () => {
  const result = Bun.spawnSync([process.execPath, join(EVAL, 'search-fusion-eval.ts'), 'locomo', dir, '--arm', 'baseline'], {
    env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir }, stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(join(dir, 'locomo10.json'));
  expect(result.stdout.toString()).not.toContain('nDCG');
});

test('verifies the pinned dataset digest before using downloads or cached input', async () => {
  const file = join(dir, 'locomo10.json');
  const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('bad'));
  const download = () => downloadIfMissing(file, 'https://example.invalid/locomo10.json', digest);
  try {
    await expect(download()).rejects.toThrow('SHA-256 verification failed');
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, 'bad');
    await expect(download()).rejects.toThrow('SHA-256 verification failed');
    expect(fetch).toHaveBeenCalledTimes(1);
    writeFileSync(file, 'abc');
    await expect(download()).resolves.toBeUndefined();
  } finally {
    fetch.mockRestore();
  }
});

test('rejects a warm keyword-only sample even if the index reports ready', () => {
  expect(() => requireWarmSemanticSample({ meaningSearch: { state: 'ready' }, keywordFallback: true }))
    .toThrow('Warm search used keyword matching');
  expect(() => requireWarmSemanticSample({ meaningSearch: { state: 'ready' } })).not.toThrow();
});

test('the recency comparison rejects PR exports without identifiers before loading models', () => {
  writeFileSync(join(dir, 'prs.json'), JSON.stringify([
    { number: 42, title: 'No identifiers', body: 'A prose-only pull request', mergedAt: '2026-11-01T00:00:00Z' },
  ]));
  const result = evalPrs(dir);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain('No queries to score for the prs recency comparison');
});

test('Japanese documents use only the translated fixture for both title and body', async () => {
  const rows = <T,>(name: string, values: T[]) =>
    writeFileSync(join(dir, name + '.jsonl'), values.map(value => JSON.stringify(value)).join('\n'));
  rows('corpus_en', japanese.documents.map(({ chunkId }) => ({
    chunk_id: chunkId, heading: 'Untranslated English heading', content: 'Untranslated English body', date: '2026-11-01',
  })));
  rows('queries_en', japanese.queries.map(({ queryId }) => ({
    query_id: queryId, query: 'Untranslated question', query_type: 'fixture',
    positive_chunk_ids: [japanese.documents[0].chunkId],
  })));
  const result = await loadMemsearch(dir, 'ja-ja');
  const translated = new Map(japanese.documents.map(document => [document.chunkId, document.ja.trim()]));
  expect(result.docs).toHaveLength(japanese.documents.length);
  for (const document of result.docs) {
    expect([document.title, document.narrative].filter(Boolean).join('\n')).toBe(translated.get(document.key)!);
  }
});

test.each([0, 7])('the resource benchmark preserves a port collision without a registry (child exit %s)', async code => {
  const ready = join(dir, 'fake-worker-ready');
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: () => existsSync(ready) ? Response.json({ pid: process.pid, initialized: true }) : new Response('', { status: 503 }),
  });
  try {
    const script = join(dir, 'scripts/eval/search-resource-bench.ts');
    mkdirSync(join(dir, 'scripts/eval/lib'), { recursive: true });
    mkdirSync(join(dir, 'plugin/scripts'), { recursive: true });
    copyFileSync(join(EVAL, 'search-resource-bench.ts'), script);
    copyFileSync(join(EVAL, 'lib/resource-sample.ts'), join(dir, 'scripts/eval/lib/resource-sample.ts'));
    writeFileSync(join(dir, 'plugin/scripts/worker-service.cjs'), `
      exports.WorkerService = class {
        async start() {
          process.on('SIGTERM', () => process.exit(${code}));
          setInterval(() => {}, 1000);
          require('node:fs').writeFileSync(${JSON.stringify(ready)}, '');
        }
      };
    `);
    const run = Bun.spawn([process.execPath, script, '1'], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir, CLAUDE_MEM_WORKER_PORT: String(server.port) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, errors] = await Promise.all([run.exited, new Response(run.stderr).text()]);
    expect(exit).not.toBe(0);
    expect(errors).toContain(`Another worker is using port ${server.port}`);
    expect(errors).not.toContain('ENOENT');
    if (process.platform !== 'win32' && code) expect(errors).toContain(`Benchmark worker exited with code ${code}`);
  } finally {
    server.stop(true);
  }
});

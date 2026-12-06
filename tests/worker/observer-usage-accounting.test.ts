import { expect, it, mock, spyOn } from 'bun:test';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { GeminiProvider } from '../../src/services/worker/GeminiProvider.js';
import { OpenRouterProvider } from '../../src/services/worker/OpenRouterProvider.js';
import { OpenAICompatProvider } from '../../src/services/worker/OpenAICompatProvider.js';
import { sendChatCompletion } from '../../src/services/worker/streamed-chat-completion.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { resetKeyPoolStateForTesting } from '../../src/shared/api-key-pool.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

const reply = `<observation><type>discovery</type><title>Read the file</title>
<narrative>Found the configuration.</narrative></observation>`;

function geminiReply(model: string, text: string, finishReason = 'STOP') {
  return {
    modelVersion: model,
    candidates: [{ content: { parts: [{ text }] }, finishReason }],
    usageMetadata: { promptTokenCount: 120, cachedContentTokenCount: 20, candidatesTokenCount: 12, thoughtsTokenCount: 3, totalTokenCount: 135 },
  };
}

async function runFixture(
  kind: 'gemini' | 'openrouter' | 'openai-compatible',
  responses: Response[],
  run: (fixture: {
    store: SessionStore;
    manager: SessionManager;
    sessionId: number;
    start: () => Promise<void>;
    sends: () => number;
  }) => Promise<void>,
) {
  resetKeyPoolStateForTesting();
  const mode = ModeManager.getInstance();
  mode.loadMode('code');
  const store = new SessionStore(':memory:');
  const db = {
    getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id),
    getCloudSync: () => null, getChromaSync: () => null,
  } as unknown as DatabaseManager;
  let manager = new SessionManager(db);
  const id = store.createSDKSession('owned-observed-source', 'owned-project', 'Inspect the project');
  let sends = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => {
    return responses[sends++] ?? new Response('Unexpected send', { status: 400 });
  } });
  const url = `http://127.0.0.1:${server.port}/v1/chat/completions`;
  const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
    CLAUDE_MEM_GEMINI_API_KEY: 'owned-key',
    CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: 'false',
    CLAUDE_MEM_OPENROUTER_API_KEY: 'owned-key',
    CLAUDE_MEM_OPENROUTER_BASE_URL: url,
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'owned-key',
    CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: url,
    CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'requested-compatible-model',
  }));
  const realFetch = globalThis.fetch;
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const target = String(input);
    if (!target.startsWith('https://generativelanguage.googleapis.com/') &&
        !target.startsWith(`http://127.0.0.1:${server.port}/`)) {
      throw new Error('Unexpected fixture endpoint');
    }
    return realFetch(url, init);
  });
  const start = async () => {
    const session = manager.initializeSession(id);
    const Provider = { gemini: GeminiProvider, openrouter: OpenRouterProvider, 'openai-compatible': OpenAICompatProvider }[kind];
    const provider = new Provider(db, manager);
    const iterator = manager.getMessageIterator(id);
    // Finite feed with the real buffer's claim/settlement behavior.
    const original = manager.getMessageIterator;
    manager.getMessageIterator = async function* () {
      if (manager.getTotalQueueDepth() > 0) {
        const message = await iterator.next();
        if (!message.done) yield message.value;
      }
    };
    try {
      await provider.startSession(session);
    } finally {
      await iterator.return(undefined);
      manager.getMessageIterator = original;
      manager.removeSessionImmediate(id);
      manager = new SessionManager(db);
    }
  };
  try {
    await run({ store, get manager() { return manager; }, sessionId: id, start, sends: () => sends });
  } finally {
    fetchSpy.mockRestore();
    settings.mockRestore();
    server.stop(true);
    manager.removeSessionImmediate(id);
    store.close();
    resetKeyPoolStateForTesting();
  }
}

it('stores the complete Gemini sample and gives equal-sized replies independent receipts', async () => {
  await runFixture('gemini', [
    Response.json(geminiReply('gemini-3-flash-preview', reply)),
    Response.json(geminiReply('gemini-3-flash-preview', '<skip_summary />')),
  ], async fixture => {
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await fixture.start();
    expect(fixture.store.db.query('SELECT COUNT(*) AS count FROM observations').get()).toEqual({ count: 1 });
    const rows = () => fixture.store.db.query('SELECT * FROM observer_model_calls ORDER BY rowid').all();
    expect(rows()).toEqual([expect.objectContaining({
      session_db_id: fixture.sessionId, provider: 'gemini', model: 'gemini-3-flash-preview', billing: 'api',
      input_tokens: 100, cache_read_tokens: 20, cache_creation_tokens: 0, output_tokens: 15, has_reported_usage: 1,
    })]);

    fixture.manager.queueSummarize(fixture.sessionId, 'Finished the next inspection', 2);
    await fixture.start();
    expect(new Set(rows().map(row => (row as { call_id: string }).call_id)).size).toBe(2);
    expect(fixture.sends()).toBe(2);
  });
});

it.each(['gemini', 'openrouter'] as const)('counts both billed %s replies before usage is merged', async kind => {
  const responses = kind === 'gemini' ? [
    geminiReply('first-model', '', 'MAX_TOKENS'), geminiReply('second-model', reply),
  ] : [
    { model: 'first-model', choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { prompt_tokens: 120, completion_tokens: 30 } },
    { model: 'second-model', choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 15 } },
  ];
  await runFixture(kind, responses.map(value => Response.json(value)), async fixture => {
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await fixture.start();
    expect(fixture.sends()).toBe(2);
    expect(fixture.store.db.query('SELECT model, input_tokens, output_tokens FROM observer_model_calls ORDER BY rowid').all()).toEqual([
      { model: 'first-model', input_tokens: kind === 'gemini' ? 100 : 120, output_tokens: kind === 'gemini' ? 15 : 30 },
      { model: 'second-model', input_tokens: 100, output_tokens: 15 },
    ]);
  });
});

it('keeps provider sends and discovery accounting unchanged on storage failure and quota refusal', async () => {
  await runFixture('gemini', [
    Response.json(geminiReply('gemini-3-flash-preview', reply)),
    Response.json({ error: {
      message: 'Daily quota exhausted',
      status: 'RESOURCE_EXHAUSTED',
      details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDay' }] }],
    } }, { status: 429 }),
  ], async fixture => {
    fixture.store.db.run(`CREATE TRIGGER block_usage BEFORE INSERT ON observer_model_calls
      BEGIN SELECT RAISE(ABORT, 'fixture insert failure'); END`);
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await fixture.start();
    expect(fixture.sends()).toBe(1);
    expect(fixture.store.db.query('SELECT discovery_tokens FROM observations').get()).toEqual({ discovery_tokens: 135 });
    fixture.store.db.run('DROP TRIGGER block_usage');

    fixture.manager.queueSummarize(fixture.sessionId, 'Quota refusal', 2);
    await expect(fixture.start()).rejects.toThrow();
    expect(fixture.sends()).toBe(2);
    expect(fixture.store.db.query('SELECT COUNT(*) AS count FROM observer_model_calls').get()).toEqual({ count: 0 });

    await fixture.start();
    expect(fixture.sends()).toBe(2);
  });
});

it.each([
  ['unreadable', () => new Response('broken JSON')],
  ['unusable', () => Response.json({
    error: { code: 200, message: 'Unable to get json response' },
  })],
  ['classified HTTP 422', () => Response.json({
    error: { code: 422, message: 'Unable to get json response' },
  }, { status: 422 })],
  ['early SSE error', () => new Response(
    'data: {"error":{"code":502,"message":"Unable to get json response"}}\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  )],
] as const)('records coverage for an %s billed chat completion without resending it', async (_name, response) => {
  await runFixture('openrouter', [response()], async fixture => {
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await fixture.start();
    expect(fixture.sends()).toBe(1);
    expect(fixture.store.db.query('SELECT has_reported_usage FROM observer_model_calls').all()).toEqual([
      { has_reported_usage: 0 },
    ]);
  });
});

it('leaves ambiguous HTTP 502 failures outside the billed usage ledger', async () => {
  await runFixture('openrouter', [Response.json({
    error: { code: 502, message: 'Unable to get json response' },
  }, { status: 502 })], async fixture => {
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await expect(fixture.start()).rejects.toThrow('502');
    expect(fixture.sends()).toBe(1);
    expect(fixture.store.db.query('SELECT COUNT(*) AS count FROM observer_model_calls').get()).toEqual({ count: 0 });
  });
});

it('records OpenAI-compatible usage under the selectable provider ID', async () => {
  await runFixture('openai-compatible', [Response.json({
    model: 'served-compatible-model',
    choices: [{ message: { content: reply }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 120, completion_tokens: 15 },
  })], async fixture => {
    fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
    await fixture.start();
    expect(fixture.sends()).toBe(1);
    expect(fixture.store.db.query('SELECT provider, model, input_tokens, output_tokens FROM observer_model_calls').all()).toEqual([
      { provider: 'openai-compatible', model: 'served-compatible-model', input_tokens: 120, output_tokens: 15 },
    ]);
  });
});

it('separates OpenRouter cache writes from fresh input without counting a mirrored field twice', async () => {
  await runFixture('openrouter', [Response.json({
    model: 'anthropic/claude-sonnet-4.6',
    choices: [{ message: { content: reply }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 194, completion_tokens: 10, total_tokens: 204,
      prompt_tokens_details: { cache_write_tokens: 100 },
      cache_creation_input_tokens: 100,
    },
  }), Response.json({
    model: 'anthropic/claude-sonnet-4.6',
    choices: [{ message: { content: reply }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 194, completion_tokens: 10, total_tokens: 204,
      prompt_tokens_details: { cache_write_tokens: 100, cached_tokens: 20 },
    },
  })], async fixture => {
    for (let i = 0; i < 2; i++) {
      fixture.manager.queueSummarize(fixture.sessionId, 'Finished inspection', 1);
      await fixture.start();
    }
    expect(fixture.store.db.query(`SELECT input_tokens, cache_creation_tokens, cache_read_tokens, has_reported_usage
      FROM observer_model_calls ORDER BY input_tokens DESC`).all()).toEqual([
      { input_tokens: 94, cache_creation_tokens: 100, cache_read_tokens: 0, has_reported_usage: 1 },
      { input_tokens: 74, cache_creation_tokens: 100, cache_read_tokens: 20, has_reported_usage: 1 },
    ]);
  });
});

it('records one billed failure when a successful JSON response is canceled during its body read', async () => {
  const controller = new AbortController();
  const aborted = new DOMException('Canceled', 'AbortError');
  const onBilledFailure = mock(() => {});
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({
    pull(body) {
      controller.abort(aborted);
      body.error(aborted);
    },
  }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/json' } }));
  try {
    await expect(sendChatCompletion({
      url: 'http://127.0.0.1:1/chat/completions',
      headers: {}, body: {}, maxOutputTokens: 64, signal: controller.signal,
      liveness: null, label: 'fixture', onBilledFailure,
      classify: () => { throw new Error('Unexpected classification'); },
    })).rejects.toBe(aborted);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onBilledFailure).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

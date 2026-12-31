// TITANS rides an OpenAI-compatible provider with one paid send per turn: a
// failure is not retried, and the reply comes back with the model that wrote it.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { OpenAICompatProvider } from '../../src/services/worker/OpenAICompatProvider.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { logger } from '../../src/utils/logger.js';

const ENV = {
  CLAUDE_MEM_PROVIDER: 'openai-compatible',
  CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'atlascloud',
  CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'fixture-titans-key',
  CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: '',
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: '',
  CLAUDE_MEM_OPENAI_COMPAT_MODEL: '',
} as const;

describe('OpenAI-compatible conversation observation (TITANS)', () => {
  let saved: Record<string, string | undefined>;
  let store: SessionStore;
  let spies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    saved = {};
    for (const [key, value] of Object.entries(ENV)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    store = new SessionStore(':memory:');
    spies = [
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    spies.forEach(spy => spy.mockRestore());
    store.close();
    for (const key of Object.keys(ENV)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const provider = (session?: object) => new OpenAICompatProvider(
    { getSessionStore: () => store } as never,
    { getSession: () => session } as never,
  );
  const input = {
    sessionDbId: 1, contentSessionId: 'titans-provider', project: 'p', platformSource: 'claude',
    promptNumber: 1, prompt: '<conversation_exchange>…</conversation_exchange>',
  };

  it('returns the reply and the model that wrote it', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      model: 'served-model',
      choices: [{ message: { content: '<observation><type>insight</type></observation>' } }],
    }), { status: 200 }));
    try {
      const observer = provider();
      const reply = await observer.observeConversation(input);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(reply.text).toContain('<type>insight</type>');
      expect(reply.model).toBe('served-model');
      expect(reply.provider).toBe('openai-compatible');

      fetchSpy.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'next reply' } }] }));
      const next = await observer.observeConversation(input);
      expect(next.text).toBe('next reply');
      expect(next.model).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('leaves the writer unknown when a live session receives no reply model', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: '' } }],
    }), { status: 200 }));
    try {
      const reply = await provider({ sessionDbId: 1, observerModel: undefined }).observeConversation(input);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).model).toBeTruthy();
      expect(reply.model).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('sends once and does not retry a server error', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ error: { message: 'upstream overloaded' } }), { status: 503 }));
    try {
      await expect(provider().observeConversation(input)).rejects.toBeTruthy();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

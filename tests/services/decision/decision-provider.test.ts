import { describe, expect, it } from 'bun:test';
import {
  decisionProviderFromSettings,
  DrexDecisionProvider,
  GeminiDecisionProvider,
  JevDecisionProvider,
  normalizeDecisionProviderName,
  OpenAICompatibleDecisionProvider,
  scoreYesNoLogprobs,
} from '../../../src/services/decision/DecisionProvider.js';
import type { DecisionClient } from '../../../src/services/work-view/request-judge.mjs';

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, instructions: `question ${i}` }));
const lp = (token: string, p: number) => ({ token, logprob: Math.log(p) });

function stubFetch(reply: (url: string, body: any) => unknown, status = 200) {
  const sent: { url: string; headers: Record<string, string>; body: any; redirect?: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ url: String(url), headers: init.headers as Record<string, string>, body, redirect: init.redirect });
    return new Response(JSON.stringify(reply(String(url), body)), { status: typeof status === 'number' ? status : 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, sent };
}

describe('normalizeDecisionProviderName', () => {
  it('accepts the four names and the local alias only', () => {
    expect(normalizeDecisionProviderName(' Gemini ')).toBe('gemini');
    expect(normalizeDecisionProviderName('local')).toBe('openai-logprobs');
    expect(normalizeDecisionProviderName('decision')).toBeNull();
    expect(normalizeDecisionProviderName(undefined)).toBeNull();
  });
});

describe('scoreYesNoLogprobs', () => {
  it('normalizes when both sides are present, summing spellings', () => {
    expect(scoreYesNoLogprobs([lp('Yes', 0.5), lp(' true', 0.1), lp('No', 0.2)])).toBeCloseTo(0.75);
  });
  it('takes one side alone only when it is at least 0.9', () => {
    expect(scoreYesNoLogprobs([lp('yes', 0.95), lp('maybe', 0.01)])).toBeCloseTo(0.95);
    expect(scoreYesNoLogprobs([lp('No', 0.95)])).toBeCloseTo(0.05);
    expect(() => scoreYesNoLogprobs([lp('yes', 0.6)])).toThrow('Indeterminate');
    expect(() => scoreYesNoLogprobs([lp('no', 0.6)])).toThrow('Indeterminate');
  });
  it('rejects low combined mass, no answer token, and invalid logprobs', () => {
    expect(() => scoreYesNoLogprobs([lp('yes', 0.2), lp('no', 0.1)])).toThrow('Indeterminate');
    expect(() => scoreYesNoLogprobs([lp('the', 0.9)])).toThrow('Indeterminate');
    for (const logprob of [0.5, Number.NaN, -Infinity]) {
      expect(() => scoreYesNoLogprobs([{ token: 'yes', logprob }])).toThrow('Indeterminate');
    }
    expect(scoreYesNoLogprobs([{ token: 'yes', logprob: 1e-7 }])).toBe(1);
  });
});

describe('Drex and Jev providers', () => {
  const client = (noul: unknown) => ({
    model: 'm',
    decide: async (_state: unknown, questions: Record<string, unknown>) =>
      ({ answers: Object.fromEntries(Object.keys(questions).map(id => [id, { noul }])) }),
  }) as unknown as DecisionClient;

  it('returns the probabilities', async () => {
    expect(await new DrexDecisionProvider(client(0.4)).scoreBinary({}, items(2))).toEqual({ m0: 0.4, m1: 0.4 });
    expect(await new JevDecisionProvider(client(1)).scoreBinary({}, items(1))).toEqual({ m0: 1 });
  });
  it.each([[1.2], [-0.1], [Number.NaN], ['0.5'], [undefined]])('rejects a noul of %p', async noul => {
    await expect(new DrexDecisionProvider(client(noul)).scoreBinary({}, items(1))).rejects.toThrow('without a probability');
    await expect(new JevDecisionProvider(client(noul)).scoreBinary({}, items(1))).rejects.toThrow('without a probability');
  });
});

describe('GeminiDecisionProvider', () => {
  it('asks the Decisions API with the Google key header and reads noul, not confidence', async () => {
    const { fetchImpl, sent } = stubFetch(() => ({ answers: { m0: { noul: 0.3, confidence: 0.99 } } }));
    const provider = new GeminiDecisionProvider({ apiKey: 'g-key', fetchImpl });
    expect(await provider.scoreBinary({ query: 'q' }, items(1))).toEqual({ m0: 0.3 });
    expect(sent[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions');
    expect(sent[0].headers['x-goog-api-key']).toBe('g-key');
    expect(sent[0].headers.Authorization).toBeUndefined();
    expect(sent[0].redirect).toBe('manual');
    expect(sent[0].body).toEqual({ model: 'gemini-decision-1', input: '{"query":"q"}', questions: { m0: { type: 'noul', instructions: 'question 0' } } });
  });

  const generated = { candidates: [{ logprobsResult: { topCandidates: [{ candidates: [
    { token: 'Yes', logProbability: Math.log(0.8) }, { token: 'No', logProbability: Math.log(0.2) }] }] } }] };

  it('scores a generative model from generateContent logprobs', async () => {
    const { fetchImpl, sent } = stubFetch(() => generated);
    const provider = new GeminiDecisionProvider({ apiKey: 'g-key', model: 'gemini-2.5-flash', fetchImpl });
    expect(provider.limits.supportsBatch).toBe(false);
    expect((await provider.scoreBinary('state', items(1))).m0).toBeCloseTo(0.8);
    expect(sent[0].url).toEndWith('/v1beta/models/gemini-2.5-flash:generateContent');
    expect(sent[0].body.generationConfig).toMatchObject({ maxOutputTokens: 1, responseLogprobs: true, logprobs: 5 });
  });

  it('refuses a plain-HTTP remote base URL', () => {
    expect(() => new GeminiDecisionProvider({ apiKey: 'g', baseUrl: 'http://example.com' })).toThrow('https');
  });
});

describe('OpenAICompatibleDecisionProvider', () => {
  const reply = () => ({ choices: [{ logprobs: { content: [{ top_logprobs: [
    { token: 'No', logprob: Math.log(0.9) }, { token: 'Yes', logprob: Math.log(0.1) }] }] } }] });

  it('parses logprobs and needs no key on loopback', async () => {
    const { fetchImpl, sent } = stubFetch(reply);
    const provider = new OpenAICompatibleDecisionProvider({ baseUrl: 'http://localhost:8080', model: 'm', fetchImpl });
    expect((await provider.scoreBinary('s', items(1))).m0).toBeCloseTo(0.1);
    expect(sent[0].url).toBe('http://localhost:8080/v1/chat/completions');
    expect(sent[0].headers.Authorization).toBeUndefined();
    expect(sent[0].body).toMatchObject({ max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 5 });
  });

  it.each(['https://host.example/v1', 'https://host.example/v1/', 'https://host.example/v1/chat/completions'])('normalizes %s', async baseUrl => {
    const { fetchImpl, sent } = stubFetch(reply);
    await new OpenAICompatibleDecisionProvider({ baseUrl, model: 'm', apiKey: 'k', fetchImpl }).scoreBinary('s', items(1));
    expect(sent[0].url).toBe('https://host.example/v1/chat/completions');
    expect(sent[0].headers.Authorization).toBe('Bearer k');
  });

  it('refuses unsafe URLs and a CMEM key sent elsewhere', () => {
    for (const baseUrl of ['http://example.com/v1', 'https://user@example.com', 'ftp://127.0.0.1']) {
      expect(() => new OpenAICompatibleDecisionProvider({ baseUrl, model: 'm' })).toThrow();
    }
    expect(() => new OpenAICompatibleDecisionProvider({ baseUrl: 'https://example.com', model: 'm', apiKey: 'cm_pro_abc' })).toThrow('may not be sent');
  });

  it('runs at most four requests at once and stops after the first failure', async () => {
    let running = 0, peak = 0, calls = 0;
    const fetchImpl = (async () => {
      calls++;
      peak = Math.max(peak, ++running);
      await Bun.sleep(2);
      running--;
      return new Response(JSON.stringify(reply()), { status: calls === 5 ? 500 : 200 });
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleDecisionProvider({ baseUrl: 'http://127.0.0.1:1', model: 'm', fetchImpl });
    await expect(provider.scoreBinary('s', items(30))).rejects.toThrow('500');
    await Bun.sleep(20);
    expect(peak).toBe(4);
    expect(calls).toBeLessThan(12);
  });
});

describe('decisionProviderFromSettings', () => {
  const build = (settings: Record<string, string>, selector?: string, env: NodeJS.ProcessEnv = {}) =>
    decisionProviderFromSettings(settings, { selector, env });

  it('is null without a named or configured provider', () => {
    expect(build({})).toBeNull();
    expect(build({}, 'drex')).toBeNull();
    expect(build({}, 'gemini')).toBeNull();
    expect(build({ CLAUDE_MEM_DECISION_BASE_URL: 'http://127.0.0.1:1' }, 'local')).toBeNull();
  });

  it('resolves `decision` through CLAUDE_MEM_DECISION_PROVIDER and falls back through the keys', () => {
    expect(build({ CLAUDE_MEM_DECISION_PROVIDER: 'gemini' }, 'decision', { GEMINI_API_KEY: 'env' })?.name).toBe('gemini');
    expect(build({ CLAUDE_MEM_GEMINI_API_KEY: 'k' }, 'gemini')?.name).toBe('gemini');
    expect(build({ CLAUDE_MEM_DECISION_API_KEY: 'k' }, 'drex')?.name).toBe('drex');
    const local = { CLAUDE_MEM_DECISION_BASE_URL: 'http://127.0.0.1:1', CLAUDE_MEM_DECISION_MODEL: 'm', CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'cm_pro_x' };
    expect(build(local, 'local')?.name).toBe('openai-logprobs');
  });

  it('guards Drex URL/key safety and never sends borrowed observer keys to foreign decision hosts', async () => {
    expect(() => build({ CLAUDE_MEM_DECISION_API_KEY: 'cm_pro_secret' }, 'drex')).toThrow('may not be sent');
    expect(() => build({ CLAUDE_MEM_DREX_API_KEY: 'k', CLAUDE_MEM_DREX_BASE_URL: 'http://console.nace.ai/v1' }, 'drex')).toThrow();
    expect(build({ CLAUDE_MEM_GEMINI_API_KEY: 'k', CLAUDE_MEM_DECISION_BASE_URL: 'https://custom.example' }, 'gemini')).toBeNull();

    const { fetchImpl, sent } = stubFetch(() => ({ choices: [{ logprobs: { content: [{ top_logprobs: [
      { token: 'Yes', logprob: Math.log(0.9) }, { token: 'No', logprob: Math.log(0.1) }] }] } }] }));
    const foreignLocal = decisionProviderFromSettings({
      CLAUDE_MEM_DECISION_BASE_URL: 'http://127.0.0.1:8080/v1',
      CLAUDE_MEM_DECISION_MODEL: 'm',
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://observer.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'obs-secret',
    }, { selector: 'local', env: {}, fetchImpl })!;
    await foreignLocal.scoreBinary('s', items(1));
    expect(sent[0].headers.Authorization).toBeUndefined();
  });

  it('never leaks CLAUDE_MEM_DECISION_* keys across mismatched providers', () => {
    expect(build({
      CLAUDE_MEM_DECISION_PROVIDER: 'gemini',
      CLAUDE_MEM_DECISION_API_KEY: 'gemini-secret',
    }, 'drex')).toBeNull();
    expect(build({
      CLAUDE_MEM_DECISION_PROVIDER: 'drex',
      CLAUDE_MEM_DECISION_API_KEY: 'drex-secret',
    }, 'gemini')).toBeNull();
    expect(build({
      CLAUDE_MEM_DECISION_PROVIDER: 'gemini',
      CLAUDE_MEM_DECISION_API_KEY: 'gemini-secret',
      CLAUDE_MEM_DECISION_BASE_URL: 'https://custom.example',
      CLAUDE_MEM_DECISION_MODEL: 'gemini-decision',
    }, 'local')).toBeNull();
  });

  it('never sends the shared key to Drex when CLAUDE_MEM_DECISION_PROVIDER is misspelled', () => {
    expect(build({ CLAUDE_MEM_DECISION_PROVIDER: 'openai', CLAUDE_MEM_DECISION_API_KEY: 'openai-secret' }, 'drex')).toBeNull();
    expect(build({ CLAUDE_MEM_DECISION_PROVIDER: 'openai', CLAUDE_MEM_DECISION_API_KEY: 'openai-secret' })).toBeNull();
  });

  it.each(['drex', ''])('sends the shared key to the decision base URL, not to Nace, with the provider set to "%s"', async configured => {
    const { fetchImpl, sent } = stubFetch(() => ({ answers: { m0: { noul: 0.5 } } }));
    const provider = decisionProviderFromSettings({
      CLAUDE_MEM_DECISION_PROVIDER: configured,
      CLAUDE_MEM_DECISION_API_KEY: 'proxy-secret',
      CLAUDE_MEM_DECISION_BASE_URL: 'https://proxy.example/v1',
      CLAUDE_MEM_DECISION_MODEL: 'drex-max-v1.2',
      CLAUDE_MEM_DREX_MODEL: 'drex-latest',
    }, { selector: 'drex', env: {}, fetchImpl })!;
    await provider.scoreBinary({ query: 'q' }, items(1));
    expect(sent.map(({ url, body }) => [url, body.model])).toEqual([['https://proxy.example/v1/systemone', 'drex-max-v1.2']]);
  });

  it('asks Drex every batch at once, as before this interface', async () => {
    let running = 0;
    let most = 0;
    const client = { model: 'drex-latest', decide: async (_state: unknown, questions: Record<string, unknown>) => {
      most = Math.max(most, ++running);
      await Bun.sleep(5);
      running--;
      return { answers: Object.fromEntries(Object.keys(questions).map(id => [id, { noul: 0.5 }])) };
    } } as unknown as DecisionClient;
    await new DrexDecisionProvider(client).scoreBinary({ query: 'q' }, items(512 * 12));
    expect(most).toBeGreaterThanOrEqual(12);
  });

  it('enforces single-item request cap even on direct scoreBinary calls', async () => {
    const { fetchImpl } = stubFetch(() => ({}));
    const provider = new OpenAICompatibleDecisionProvider({ baseUrl: 'http://127.0.0.1:1', model: 'm', fetchImpl });
    await expect(provider.scoreBinary('s', items(31))).rejects.toThrow('at most 30');
  });
});

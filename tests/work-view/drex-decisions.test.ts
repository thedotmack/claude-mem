import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bandFor, decisionClientFromSettings, decisionJudge, DREX_BASE_URL, DREX_CLIENT_NAME, DREX_JOIN_THRESHOLD, DREX_MODEL,
  DREX_SUGGEST_THRESHOLD, drexClient, drexClientFromSettings, drexClientHeader, jevClient, JOIN_THRESHOLD, judgeConversation,
  OPENROUTER_DECISIONS_URL, packageVersion, SUGGEST_THRESHOLD,
} from '../../src/services/work-view/request-judge.mjs';

const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')) as { name: string; version: string };

type Sent = { url: string; body: any; headers: Record<string, string> };
function recordingFetch(answer: unknown, status = 200) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify(answer), { status });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}
const question = { q: { type: 'noul', instructions: 'x', criteria: { true: 'y', false: 'n' } } };

describe('Drex as the decision model', () => {
  it('names claude-mem and its package.json version on every call', async () => {
    expect(DREX_CLIENT_NAME).toBe(manifest.name);
    expect(packageVersion()).toBe(manifest.version);
    const header = drexClientHeader();
    expect(header).toBe(`${manifest.name}/${manifest.version}`);
    // Drex drops a malformed declaration whole: at most 64 characters of letters, digits, spaces and ._@+-.
    expect(header.length).toBeLessThanOrEqual(64);
    expect(header).toMatch(/^[A-Za-z0-9 ._@+-]+\/[A-Za-z0-9 ._@+-]+$/);

    const { sent, fetchImpl } = recordingFetch({ answers: { q: { type: 'noul', noul: 0.7, confidence: 0.7 } }, model: 'drex-max-v1.2' });
    const client = drexClient({ apiKey: 'drex-key', fetchImpl });
    expect((await client.decide({ a: 1 }, question)).answers.q.noul).toBe(0.7);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${DREX_BASE_URL}/systemone`);
    expect(sent[0].body).toEqual({ model: DREX_MODEL, state: { a: 1 }, questions: question });
    expect(sent[0].headers).toMatchObject({ Authorization: 'Bearer drex-key', 'Content-Type': 'application/json', 'X-Nace-Client': header, 'User-Agent': header });
  });

  it('comes from settings only with a key, whatever the observer provider, and only when selected', () => {
    const { fetchImpl } = recordingFetch({ answers: {} });
    expect(drexClientFromSettings({})).toBeNull();
    expect(drexClientFromSettings({ CLAUDE_MEM_DREX_API_KEY: '  ' })).toBeNull();
    const pinned = drexClientFromSettings({ CLAUDE_MEM_DREX_API_KEY: 'k', CLAUDE_MEM_DREX_MODEL: 'drex-max-v1.2', CLAUDE_MEM_DREX_BASE_URL: 'https://drex.example/v1/' }, { fetchImpl });
    expect(pinned).toMatchObject({ name: 'drex', label: 'Drex', url: 'https://drex.example/v1/systemone', model: 'drex-max-v1.2' });

    // Selected: Drex, on a Claude observer install too, where Jev never runs.
    const drex = decisionClientFromSettings({ CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: 'drex', CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_DREX_API_KEY: 'k' });
    expect(drex).toMatchObject({ name: 'drex', url: `${DREX_BASE_URL}/systemone`, model: DREX_MODEL });
    // Selected without a key: no decision model, not a silent fall back to Jev.
    expect(decisionClientFromSettings({ CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: 'drex', CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-1' }, { credential: () => undefined })).toBeNull();
    // Not selected: Jev exactly as before, and a Drex key alone changes nothing.
    expect(decisionClientFromSettings({ CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-1', CLAUDE_MEM_DREX_API_KEY: 'k' }, { credential: () => undefined }))
      .toMatchObject({ name: 'jev', url: OPENROUTER_DECISIONS_URL });
    expect(decisionClientFromSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_DREX_API_KEY: 'k' }, { credential: () => undefined })).toBeNull();
  });

  it('judges with the same questions as Jev and names Drex in its evidence and errors', async () => {
    const requests = [{ groupId: 'g1', title: 'Release cards', context: { title: 'Release cards', asks: ['Build the release cards'] } }];
    const conversation = { context: { asks: ['Continue the release cards: fix the spacing'] } };
    const answers = [
      { answers: { pick: { type: 'choice', choice: 'g1', confidence: 0.9, probabilities: { g1: 0.9, none: 0.1 } } }, model: 'drex-max-v1.2' },
      { answers: { same: { type: 'noul', noul: 0.93, confidence: 0.93 } }, model: 'drex-max-v1.2' },
    ];
    const sent: Sent[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify(answers[sent.length - 1]));
    }) as unknown as typeof fetch;
    const judge = decisionJudge(drexClient({ apiKey: 'k', fetchImpl }));
    expect(judge.name).toBe('drex');
    const verdict = await judge.judge(conversation, requests);
    expect(verdict).toMatchObject({ requestId: 'g1', confidence: 0.93 });
    expect(verdict.evidence).toStartWith('Judge drex (drex-max-v1.2): picked "Release cards"');
    expect(Object.keys(sent[0].body.questions)).toEqual(['pick']);
    expect(Object.keys(sent[1].body.questions)).toEqual(['same']);

    const refused = recordingFetch({ error: { code: 'rate_limited', message: 'Too many requests' } }, 429);
    await expect(decisionJudge(drexClient({ apiKey: 'k', fetchImpl: refused.fetchImpl })).judge(conversation, requests))
      .rejects.toThrow('Drex answered 429 rate_limited: Too many requests');
  });

  it('bands its check on its own lines: a score Jev joins on is a suggestion from Drex', async () => {
    expect(JOIN_THRESHOLD).toBe(0.8);
    expect(SUGGEST_THRESHOLD).toBe(0.5);
    expect(DREX_JOIN_THRESHOLD).toBe(0.93);
    expect(DREX_SUGGEST_THRESHOLD).toBe(0.5);
    expect(bandFor(0.9)).toBe('join');
    expect(bandFor(0.9, { join: DREX_JOIN_THRESHOLD, suggest: DREX_SUGGEST_THRESHOLD })).toBe('suggest');

    const requests = [{ groupId: 'g1', title: 'Release cards', anchor: 'a', context: { title: 'Release cards', worktree: null, started: null, asks: ['Build the release cards'], agent_recorded: [] } }];
    const conversation = { conversationKey: 'c1', context: { worktree: null, started: null, asks: ['Continue the release cards'], agent_recorded: [] } };
    const scoring = (score: number) => {
      let call = 0;
      return (async () => new Response(JSON.stringify(call++ === 0
        ? { answers: { pick: { type: 'choice', choice: 'g1', confidence: 0.9, probabilities: { g1: 0.9, none: 0.1 } } } }
        : { answers: { same: { type: 'noul', noul: score, confidence: score } } }))) as unknown as typeof fetch;
    };
    const jev = (score: number) => decisionJudge(jevClient({ url: OPENROUTER_DECISIONS_URL, apiKey: 'k', model: 'typesafe/jev-1.14', fetchImpl: scoring(score) }));
    const drex = (score: number) => decisionJudge(drexClient({ apiKey: 'k', fetchImpl: scoring(score) }));
    expect(await judgeConversation(conversation, requests, jev(0.9))).toMatchObject({ band: 'join', requestId: 'g1', judge: 'jev' });
    expect(await judgeConversation(conversation, requests, drex(0.9))).toMatchObject({ band: 'suggest', requestId: 'g1', judge: 'drex' });
    expect(await judgeConversation(conversation, requests, drex(0.93))).toMatchObject({ band: 'join', requestId: 'g1' });
    expect(await judgeConversation(conversation, requests, drex(0.49))).toMatchObject({ band: 'new', requestId: null, rejected: 'g1' });
  });
});

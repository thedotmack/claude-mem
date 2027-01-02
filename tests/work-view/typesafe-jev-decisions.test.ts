import { describe, expect, it } from 'bun:test';
import {
  decisionClientFromSettings, decisionJudge, JOIN_THRESHOLD, judgeConversation, OPENROUTER_DECISIONS_URL,
  SUGGEST_THRESHOLD, TYPESAFE_BASE_URL, TYPESAFE_JEV_MODEL, typesafeJevClientFromSettings,
} from '../../src/services/work-view/request-judge.mjs';
import { decisionProviderFromSettings } from '../../src/services/decision/DecisionProvider.js';

const selected = { CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: 'typesafe', CLAUDE_MEM_TYPESAFE_API_KEY: 'ts-key' };
const openRouter = { CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-1' };
const noCredential = { credential: () => undefined };

type Sent = { url: string; body: any; headers: Record<string, string> };
function replying(...replies: Array<{ body: unknown; status?: number }>) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    const { body, status = 200 } = replies[sent.length - 1];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

const requests = [{ groupId: 'g1', title: 'Release cards', anchor: 'a', context: { title: 'Release cards', worktree: null, started: null, asks: ['Build the release cards'], agent_recorded: [] } }];
const conversation = { conversationKey: 'c1', context: { worktree: null, started: null, asks: ['Continue the release cards'], agent_recorded: [] } };

describe("Jev on TypeSafe's own API", () => {
  it('runs with any observer provider once selected with a key', () => {
    for (const provider of ['claude', 'gemini', 'openai-compatible', 'openrouter']) {
      expect(decisionClientFromSettings({ ...selected, CLAUDE_MEM_PROVIDER: provider }, noCredential))
        .toMatchObject({ name: 'jev', label: 'Jev', url: `${TYPESAFE_BASE_URL}/systemone`, model: TYPESAFE_JEV_MODEL });
    }
    expect(typesafeJevClientFromSettings({ ...selected, CLAUDE_MEM_TYPESAFE_BASE_URL: 'https://api.us.typesafe.ai/v1/' }))
      .toMatchObject({ url: 'https://api.us.typesafe.ai/v1/systemone' });
  });

  it('changes nothing until it is selected, and never falls back to another route', () => {
    const key = { CLAUDE_MEM_TYPESAFE_API_KEY: 'ts-key' };
    expect(decisionClientFromSettings({ ...key, CLAUDE_MEM_PROVIDER: 'claude' }, noCredential)).toBeNull();
    expect(decisionClientFromSettings({ ...key, ...openRouter }, noCredential)).toMatchObject({ url: OPENROUTER_DECISIONS_URL });
    // Selected without a key, on an install where OpenRouter could serve Jev.
    expect(decisionClientFromSettings({ ...openRouter, CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: 'typesafe', CLAUDE_MEM_TYPESAFE_API_KEY: '  ' }, noCredential)).toBeNull();
  });

  it('never sends a CMEM Pro key to TypeSafe', () => {
    expect(typesafeJevClientFromSettings({ ...selected, CLAUDE_MEM_TYPESAFE_API_KEY: 'cm_pro_test_key' })).toBeNull();
  });

  it("leaves memory search's jev provider on its own CMEM Pro or OpenRouter setup", () => {
    expect(decisionProviderFromSettings({ ...selected, CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_DECISION_PROVIDER: 'jev' }, { env: {} })).toBeNull();
  });

  it("asks the judge's two questions and bands the score on Jev's lines", async () => {
    // The answer shapes documented at docs.typesafe.ai/api/system-one.
    const scoring = (noul: number) => replying(
      { body: { model: TYPESAFE_JEV_MODEL, answers: { pick: { type: 'choice', choice: 'g1', confidence: 0.8, probabilities: { g1: 0.9, none: 0.1 } } }, usage: { input_tokens: 120, output_tokens: 12 } } },
      { body: { model: TYPESAFE_JEV_MODEL, answers: { same: { type: 'noul', noul } }, usage: { input_tokens: 120, output_tokens: 12 } } },
    );
    const judged = async (noul: number) => {
      const { sent, fetchImpl } = scoring(noul);
      return { sent, verdict: await judgeConversation(conversation, requests, decisionJudge(typesafeJevClientFromSettings(selected, { fetchImpl })!)) };
    };
    const { sent, verdict } = await judged(JOIN_THRESHOLD);
    expect(verdict).toMatchObject({ band: 'join', requestId: 'g1', judge: 'jev' });
    expect(verdict!.evidence).toStartWith(`Judge jev (${TYPESAFE_JEV_MODEL}): picked "Release cards"`);
    expect(sent.map(({ body }) => Object.keys(body.questions))).toEqual([['pick'], ['same']]);
    for (const { url, body, headers } of sent) {
      expect(url).toBe('https://api.typesafe.ai/v1/systemone');
      expect(body.model).toBe('jev-1.14.0');
      expect(headers.Authorization).toBe('Bearer ts-key');
    }
    expect((await judged(SUGGEST_THRESHOLD)).verdict).toMatchObject({ band: 'suggest', requestId: 'g1' });
    expect((await judged(SUGGEST_THRESHOLD - 0.01)).verdict).toMatchObject({ band: 'new', requestId: null, rejected: 'g1' });
  });

  it('reports a refusal as Jev and sends it once', async () => {
    const { sent, fetchImpl } = replying({ body: { detail: { message: 'Overloaded' } }, status: 529 });
    await expect(decisionJudge(typesafeJevClientFromSettings(selected, { fetchImpl })!).judge(conversation, requests)).rejects.toThrow('Jev answered 529');
    expect(sent).toHaveLength(1);
  });
});

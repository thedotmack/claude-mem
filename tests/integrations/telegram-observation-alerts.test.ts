import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { ParsedObservation } from '../../src/sdk/parser.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import { notifyTelegram } from '../../src/services/integrations/TelegramNotifier.js';

const originalFetch = global.fetch;

function matchingObservation(): ParsedObservation {
  return {
    type: 'security_alert',
    title: 'Matching security alert',
    subtitle: 'Should only notify when alerts are enabled',
    facts: [],
    narrative: null,
    concepts: [],
    files_read: [],
    files_modified: [],
  };
}

function settings(overrides: Partial<SettingsDefaults> = {}): SettingsDefaults {
  return {
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_TELEGRAM_ENABLED: 'true',
    CLAUDE_MEM_TELEGRAM_BOT_TOKEN: 'bot-token',
    CLAUDE_MEM_TELEGRAM_CHAT_ID: 'chat-id',
    CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES: 'security_alert',
    CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS: '',
    ...overrides,
  };
}

async function notifyMatchingObservation(): Promise<void> {
  await notifyTelegram({
    observations: [matchingObservation()],
    observationIds: [42],
    project: 'project-a',
    memorySessionId: 'memory-a',
  });
}

describe('Telegram observation alerts', () => {
  afterEach(() => {
    mock.restore();
    global.fetch = originalFetch;
  });

  it('finishes a rate-limited alert before sending the next stored observation', async () => {
    const bodies: string[] = [];
    global.fetch = (async (_url, init) => {
      bodies.push(String(init?.body));
      return bodies.length === 1
        ? Response.json({ ok: false, parameters: { retry_after: 0 } }, { status: 429 })
        : new Response(null, { status: 200 });
    }) as typeof fetch;
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue(settings({
      CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: 'true',
    }));

    await notifyTelegram({
      observations: [matchingObservation(), matchingObservation()],
      observationIds: [42, 43], project: 'project-a', memorySessionId: 'memory-a',
    });

    expect(bodies).toHaveLength(3);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[1]).text).toContain('obs \\#42');
    expect(JSON.parse(bodies[2]).text).toContain('obs \\#43');
  });

  it.each([[undefined, 0], ['false', 0], ['true', 1]] as const)(
    'with observation alerts set to %s, sends %i time(s)', async (enabled, expectedCalls) => {
      const configured = settings();
      if (enabled === undefined) delete (configured as Partial<SettingsDefaults>).CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED;
      else configured.CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED = enabled;
      const fetchMock = mock((_url: string | URL | Request, _init?: RequestInit) => (
        Promise.resolve(new Response('', { status: 200 }))
      )) as unknown as typeof fetch;
      global.fetch = fetchMock;
      spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue(configured);

      await notifyMatchingObservation();

      expect(fetchMock).toHaveBeenCalledTimes(expectedCalls);
    });

  it('uses MarkdownV2 code-span escaping for project names inside inline backticks', async () => {
    const texts: string[] = [];
    global.fetch = (async (_url, init) => {
      texts.push(JSON.parse(String(init?.body)).text);
      return new Response('', { status: 200 });
    }) as typeof fetch;
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue(settings({
      CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: 'true',
    }));

    await notifyTelegram({
      observations: [matchingObservation()],
      observationIds: [42],
      project: 'claude-mem_v1.0',
      memorySessionId: 'memory-a',
    });
    await notifyTelegram({
      observations: [matchingObservation()],
      observationIds: [43],
      project: 'foo`bar\\baz',
      memorySessionId: 'memory-a',
    });

    expect(texts[0]).toContain('Project: `claude-mem_v1.0` · obs \\#42');
    expect(texts[1]).toContain('Project: `foo\\`bar\\\\baz` · obs \\#43');
  });
});

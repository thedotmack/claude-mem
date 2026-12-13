// #6503: every Observer query sets a fixed session title, so the Claude Code
// CLI skips the extra /v1/messages request it would make to generate one.
// Drives the three Observer paths over a scripted SDK and reads the options
// each one passes to query(). No Claude process or paid request runs.
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createScriptedSession, installScriptedClaudeSdk } from '../fixtures/worker/scripted-claude-sdk.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

const sdkFixture = installScriptedClaudeSdk();
afterAll(() => sdkFixture.restore());

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');
const { SettingsDefaultsManager } = await import('../../src/shared/SettingsDefaultsManager.js');

const OBSERVER_TITLE = 'claude-mem observer';

function textTurn(text: string) {
  return [
    { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } },
  ];
}

function makeProvider() {
  const sessionManager = {
    confirmClaimedMessages: async () => 0,
    resetProcessingToPending: async () => 0,
    getClaimedMessages: () => [],
    getMessageIterator: async function* () {},
  };
  const dbManager = {
    getSessionStore: () => ({
      updateMemorySessionId: () => {},
      ensureMemorySessionIdRegistered: () => {},
      getSessionById: () => ({ memory_session_id: null }),
      storeObservations: () => ({ observationIds: [], summaryId: null, createdAtEpoch: 0 }),
    }),
    getChromaSync: () => null,
    getCloudSync: () => null,
  };
  return new ClaudeProvider(dbManager as never, sessionManager as never);
}

type Compressor = {
  compressField(
    text: string, budgetChars: number, session: ActiveSession, modelId: string, claudePath: string, signal: AbortSignal,
  ): Promise<{ text: string; truncated: boolean } | null>;
};

// Replaced in beforeEach, so Bun's between-test restore does not reach it: a
// spy created outside an `it` stays installed for the rest of the process and
// every later test file reads pure defaults instead of its own settings.json.
let loadSettingsSpy: ReturnType<typeof spyOn<typeof SettingsDefaultsManager, 'loadFromFile'>>;

beforeEach(() => {
  sdkFixture.messages = [];
  sdkFixture.capturedOptions.length = 0;
  loadSettingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile')
    .mockImplementation(() => SettingsDefaultsManager.getAllDefaults());
});

afterEach(() => { loadSettingsSpy?.mockRestore(); });

describe('Observer SDK sessions carry a fixed title (#6503)', () => {
  it('sets the title on the generation session', async () => {
    const session = createScriptedSession(6503);
    // Only the options handed to query() matter here, not how the empty turn ends.
    await makeProvider().startSession(session).catch(() => {});
    expect(sdkFixture.capturedOptions.length).toBeGreaterThan(0);
    expect(sdkFixture.capturedOptions[0].title).toBe(OBSERVER_TITLE);
  });

  it('sets the title on the field condense call', async () => {
    const session = createScriptedSession(6504);
    sdkFixture.messages = textTurn('condensed');
    const provider = makeProvider() as unknown as Compressor;
    await expect(
      provider.compressField('x'.repeat(20_000), 6_400, session, 'haiku', '/mock/claude', new AbortController().signal),
    ).resolves.toEqual({ text: 'condensed', truncated: false });
    expect(sdkFixture.capturedOptions).toHaveLength(1);
    expect(sdkFixture.capturedOptions[0].title).toBe(OBSERVER_TITLE);
  });

  it('sets the title on the Telegram wrap-up call', async () => {
    sdkFixture.messages = textTurn('wrap-up');
    await expect(makeProvider().formatTelegramWrapup({
      sessionDbId: 6505, contentSessionId: 'content-6505', project: 'observer-project',
      platformSource: 'claude', summaryText: 'summary',
    }, 'haiku')).resolves.toBe('wrap-up');
    expect(sdkFixture.capturedOptions).toHaveLength(1);
    expect(sdkFixture.capturedOptions[0].title).toBe(OBSERVER_TITLE);
  });
});

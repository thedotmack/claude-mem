import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAICompatProvider, resetRefusedHostModelsForTesting, resetServedModelsForTesting } from '../../src/services/worker/OpenAICompatProvider.js';
import { resetFailoverTargetCooldownsForTesting } from '../../src/services/worker/openai-compat-failover.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const XML = '<observation><type>change</type><title>Updated the file</title></observation>';
const PRIMARY = 'primary-key:primary-model:200';
const FALLBACK = 'fallback-key:fallback-model:200';

/** A live observer session on two real local endpoints, each key serving only its own model. */
function startHarness(options: { sharedUrl?: boolean; settings?: Record<string, string>; cwd?: string } = {}) {
  const wire: string[] = [];
  const state = { primaryDown: false, served: { 'primary-key': 'primary-model', 'fallback-key': 'fallback-model' } as Record<string, string> };
  const serve = () => Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const key = request.headers.get('authorization')!.replace('Bearer ', '');
      const { model } = await request.json() as { model: string };
      const status = key === 'primary-key' && state.primaryDown ? 401 : model === state.served[key] ? 200 : 400;
      wire.push(`${key}:${model}:${status}`);
      return status === 200
        ? Response.json({ model, choices: [{ message: { role: 'assistant', content: XML }, finish_reason: 'stop' }] })
        : Response.json({ error: { message: status === 400 ? `Model ${model} is not included` : 'bad key' } }, { status });
    },
  });
  const first = serve();
  const second = serve();
  const fallbackPort = options.sharedUrl ? first.port : second.port;
  const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_PROVIDER: 'openai-compatible',
    CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'custom',
    CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: `http://127.0.0.1:${first.port}/v1`,
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'primary-key',
    CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'primary-model',
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: `http://127.0.0.1:${fallbackPort}/v1`,
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'fallback-key',
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'fallback-model',
    CLAUDE_MEM_OBSERVER_ENABLED: 'true',
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    ...options.settings,
  }) as never);

  const store = new SessionStore(':memory:');
  const db = { getSessionById: (id: number) => store.getSessionById(id), getSessionStore: () => store, getCloudSync: () => null } as never;
  const manager = new SessionManager(db);
  const provider = new OpenAICompatProvider(db, manager);
  const unused = {} as never;
  const routes = new SessionRoutes(manager, db, unused, unused, unused, unused, unused, unused, unused, provider);

  const id = store.createSDKSession('content', 'project', 'Record the edit');
  const session = manager.initializeSession(id, 'Record the edit', 1);
  session.currentProvider = 'openai-compatible';
  let edits = 0;
  const observe = async () => {
    manager.queueObservation(id, {
      tool_name: 'Write', tool_input: { file_path: `src/${++edits}.ts` }, tool_response: `Written ${edits}`, prompt_number: 1, cwd: options.cwd,
    });
    const deadline = Date.now() + 5000;
    while (manager.getTotalQueueDepth() > 0 && Date.now() < deadline) await Bun.sleep(5);
  };
  let running: Promise<unknown> | undefined;
  return {
    state,
    session,
    /** Start the session's observer and let it finish one real turn. */
    async start() {
      const turn = observe();
      running = provider.startSession(session, { broadcastProcessingStatus() {} } as never).catch(error => error);
      await turn;
      await observe();
    },
    observe,
    /** What one standalone request puts on the wire. */
    async send(kind: 'conversation observation' | 'Telegram wrap-up') {
      const from = wire.length;
      const input = { sessionDbId: id, contentSessionId: 'content', project: 'project', platformSource: 'claude' };
      const request = kind === 'conversation observation'
        ? (routes as any).observeConversation({ ...input, promptNumber: 1, prompt: 'exchange' })
        : (routes as any).formatTelegramWrapup({ ...input, summaryText: 'summary' });
      await request.catch(() => undefined);
      return wire.slice(from);
    },
    async stop() {
      session.abortController.abort();
      await running;
      settings.mockRestore();
      store.close();
      first.stop(true);
      second.stop(true);
    },
  };
}

let harness: ReturnType<typeof startHarness> | undefined;
beforeEach(() => { ModeManager.getInstance().loadMode('code'); });
afterEach(async () => {
  await harness?.stop();
  harness = undefined;
  resetRefusedHostModelsForTesting();
  resetServedModelsForTesting();
  resetFailoverTargetCooldownsForTesting();
});

for (const kind of ['conversation observation', 'Telegram wrap-up'] as const) {
  describe(`${kind} after the observer changed endpoint`, () => {
    for (const sharedUrl of [false, true]) {
      const where = sharedUrl ? 'two keys on one URL' : 'two URLs';

      it(`sends the fallback its own model once the primary is down (${where})`, async () => {
        harness = startHarness({ sharedUrl });
        await harness.start();
        harness.state.primaryDown = true;
        await harness.observe();
        expect(await harness.send(kind)).toEqual([FALLBACK]);
      });

      it(`sends the primary its own model once it is back (${where})`, async () => {
        harness = startHarness({ sharedUrl });
        harness.state.primaryDown = true;
        await harness.start();
        harness.state.primaryDown = false;
        resetFailoverTargetCooldownsForTesting();
        expect(await harness.send(kind)).toEqual([PRIMARY]);
      });
    }

    it('sends the fallback its own model, not the one the session chose for the primary', async () => {
      harness = startHarness({
        settings: { CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'configured-model', CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true' },
      });
      harness.session.observerModel = 'primary-model';
      await harness.start();
      expect(await harness.send(kind)).toEqual([PRIMARY]);
      harness.state.primaryDown = true;
      await harness.observe();
      expect(await harness.send(kind)).toEqual([FALLBACK]);
      // An ending session has no provider left, yet its wrap-up is still to be sent.
      harness.session.currentProvider = null;
      expect(await harness.send(kind)).toEqual([FALLBACK]);
    });

    describe('with a model the project chose in its own OpenCode config', () => {
      let cwd: string;
      beforeEach(() => {
        cwd = mkdtempSync(join(tmpdir(), 'standalone-host-model-'));
        writeFileSync(join(cwd, 'opencode.json'), JSON.stringify({
          model: 'host/main', provider: { host: { models: { main: { modelID: 'project-model' } } } },
        }));
        harness = startHarness({
          cwd,
          settings: { CLAUDE_MEM_OPENAI_COMPAT_MODEL: '', CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: 'true' },
        });
        harness.state.served['primary-key'] = 'project-model';
      });
      afterEach(() => { rmSync(cwd, { recursive: true, force: true }); });

      it('keeps that model', async () => {
        await harness!.start();
        // The endpoint's last served model can be another project's, so it must not be what decides here.
        resetServedModelsForTesting();
        expect(await harness!.send(kind)).toEqual(['primary-key:project-model:200']);
      });

      it('sends the fallback its own model once the primary is down', async () => {
        await harness!.start();
        harness!.state.primaryDown = true;
        await harness!.observe();
        expect(await harness!.send(kind)).toEqual([FALLBACK]);
      });
    });
  });
}

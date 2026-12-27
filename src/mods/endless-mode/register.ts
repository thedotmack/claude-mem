/**
 * The Endless Mode mod's hooks (controller.ts says what it does). They are
 * registered by src/mods/hooks-module.ts, claude-mem's one hooks module, which
 * also says why every hook and every `$` call below is spelled out.
 */
import { defaultDataDir, joinPath, parseSettingsJson, redirectedDataDir } from '../settings-file.js';
import { isClaudeCodeAtLeast } from '../claude-code-version.js';
import { EndlessModeController, type EndlessModeHost } from './controller.js';
import type { CompactResult, On } from './mod-api.js';
import { ENDLESS_MODE_MINIMUM_VERSION, isEndlessModeEnabled, localWorker } from './settings.js';

/** Every way a turn ends. auto-clear has the event's one hook without a matcher. */
const TURN_END_REASONS = ['answer', 'aborted', 'refusal', 'error'] as const;
const SESSION_START_SOURCES = ['startup', 'resume', 'clear', 'compact', 'fork'] as const;

const LOOKUP_TIMEOUT_MS = 5_000;

/** Shown by Claude Code when its compaction ends with the conversation as it was. */
const NOTHING_TO_FOLD: CompactResult = { skip: 'claude-mem Endless Mode found nothing to fold' };

export function registerEndlessMode(on: On): void {
  const controller = new EndlessModeController();

  on('turn.complete', { reason: TURN_END_REASONS }, async ($, e, next) => {
    const result = await next(e);
    if (e.agentId !== undefined) return result;

    const readText = async (path: string) => ((await $.fs.exists(path)) ? $.fs.read(path) : null);
    const readSettingsFile = async (dataDir: string) => {
      const text = await readText(joinPath(dataDir, 'settings.json'));
      if (text === null) return null;
      const document = parseSettingsJson(text);
      if (!document) throw new Error(`settings.json in ${dataDir} is not a JSON object`);
      return document;
    };
    const host: EndlessModeHost = {
      worker: async () => {
        const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || undefined;
        const envDataDir = (await $.env.get('CLAUDE_MEM_DATA_DIR')) || undefined;
        let dataDir = defaultDataDir(envDataDir, home);
        if (!dataDir) return null;
        let document = await readSettingsFile(dataDir);
        const redirected = redirectedDataDir(document, envDataDir, home);
        if (redirected) {
          dataDir = redirected;
          document = await readSettingsFile(redirected);
        }
        const env = {
          CLAUDE_MEM_ENDLESS_MODE_ENABLED: await $.env.get('CLAUDE_MEM_ENDLESS_MODE_ENABLED'),
          CLAUDE_MEM_WORKER_URL: await $.env.get('CLAUDE_MEM_WORKER_URL'),
          CLAUDE_MEM_WORKER_HOST: await $.env.get('CLAUDE_MEM_WORKER_HOST'),
          CLAUDE_MEM_WORKER_PORT: await $.env.get('CLAUDE_MEM_WORKER_PORT'),
          ANTHROPIC_BASE_URL: await $.env.get('ANTHROPIC_BASE_URL'),
        };
        if (!isEndlessModeEnabled({ env, document })) return null;
        const engine = await $.session.version();
        if (!isClaudeCodeAtLeast(engine.base ?? engine.version, ENDLESS_MODE_MINIMUM_VERSION)) return null;
        return localWorker({ env, document, workerPidFile: await readText(joinPath(dataDir, 'worker.pid')) });
      },
      isInteractive: async () => (await $.session.surfaces()).length > 0,
      sessionId: () => $.session.id(),
      messages: () => $.session.messages(),
      apiMessages: () => $.session.messages({ as: 'api' }),
      compact: () => $.session.compact(),
      append: async text => {
        await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } });
      },
      lookUpObservations: (worker, body) => $.http.fetch(`http://127.0.0.1:${worker.port}/api/wire/tool-observations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...worker.headers },
        body,
        timeoutMs: LOOKUP_TIMEOUT_MS,
      }),
      after: (ms, task) => {
        $.clock.after(ms, () => {
          task().catch(() => {});
        });
      },
      debug: text => {
        $.ui.log(text, { to: 'debug' });
      },
      warn: text => {
        $.ui.log(text);
      },
    };
    try {
      await controller.onTurnFinished(host, e.reason === 'answer' && !e.isAborted);
    } catch (error) {
      $.ui.log(`claude-mem Endless Mode is off for this turn: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' });
    }
    return result;
  }).catch(async ($, e, next) => next(e));

  // Its own compaction is answered here and goes no further: past this hook, Claude Code would summarize the conversation with a model.
  // It hears no other compaction, so `/compact` and the automatic one run as if this mod were not there.
  on('session.compact', { trigger: 'plugin' }, async ($, e, next) => {
    if (!controller.isFolding || e.agentId !== undefined) return next(e);
    const fold = controller.answerOwnCompaction(e.messages);
    return fold ? { messages: fold.messages } : NOTHING_TO_FOLD;
  }).catch(async ($, e, next) => (controller.isFolding ? NOTHING_TO_FOLD : next(e)));

  // After a compaction Claude Code runs every plugin's SessionStart hooks, which put
  // their context back. A fold took none of it away, so for a fold they are not run:
  // each one would add its text again after every turn.
  on('classic.SessionStart', { source: SESSION_START_SOURCES }, async ($, e, next) =>
    (controller.onSessionStart(e.source) ? {} : next(e))).catch(async ($, e, next) => next(e));
}

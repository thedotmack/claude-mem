import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGY_ISOLATION_UNATTESTED_CODE,
  AGY_MALFORMED_OUTPUT_CODE,
  AGY_NO_RESPONSE_CODE,
  AgyCliProvider,
  buildAgyCliArgs,
  classifyAgyCliError,
  formatAgyStdinEvent,
} from '../../src/services/worker/AgyCliProvider.js';
import {
  isAgyCliExecutableAvailable,
  resetAgyExecutableCacheForTesting,
  resolveAgyExecutable,
} from '../../src/services/worker/agy-executable.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { validateSettings } from '../../src/services/worker/http/routes/settings-validation.js';
import { getSelectedProvider, selectProviderForGenerator } from '../../src/services/worker/provider-dispatch.js';
import {
  AGY_LOGIN_REQUIRED_CODE,
  ClassifiedProviderError,
  DEADLINE_EXCEEDED_CODE,
} from '../../src/services/worker/provider-errors.js';
import { describeObserverAuthMethod } from '../../src/services/worker/observer-auth-method.js';
import { processAgentResponse } from '../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SETTINGS_SCHEMA } from '../../src/shared/settings-schema.js';
import { OBSERVER_SESSIONS_DIR } from '../../src/shared/paths.js';
import {
  AGY_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  recordAgyCliSetupRequired,
} from '../../src/shared/dependency-health.js';
import {
  getQuotaCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';
import { observerProviderCheck } from '../../src/npx-cli/commands/doctor.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { sessionDbWithoutMedia } from '../fixtures/worker/session-db-without-media.js';

function createFakeAgyScript(dir: string, body: string): string {
  const scriptPath = join(dir, 'fake-agy');
  const script = `#!/usr/bin/env node\n${body}\n`;
  writeFileSync(scriptPath, script, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

let savedEnv: Record<string, string | undefined>;
const ENV_KEYS = [
  'CLAUDE_MEM_PROVIDER',
  'CLAUDE_MEM_AGY_CLI_PATH',
  'CLAUDE_MEM_AGY_CLI_MODEL',
  'CLAUDE_MEM_AGY_CLI_REASONING_EFFORT',
  'CLAUDE_MEM_AGY_CLI_MAX_CONCURRENT_AGENTS',
  'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'MCP_SESSION_ID',
] as const;

let tempRoot: string;

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  process.env.CLAUDE_MEM_PROVIDER = 'agy-cli';
  process.env.CLAUDE_MEM_AGY_CLI_MAX_CONCURRENT_AGENTS = '2';
  delete process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER;
  resetQuotaCooldownsForTesting();
  clearDependencyStatus('agy_cli');
  resetAgyExecutableCacheForTesting();
  tempRoot = mkdtempSync(join(tmpdir(), 'claude-mem-agy-test-'));
});

afterEach(() => {
  resetQuotaCooldownsForTesting();
  clearDependencyStatus('agy_cli');
  resetAgyExecutableCacheForTesting();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  try {
    rmSync(tempRoot, { recursive: true, force: true });
  } catch { /* best effort */ }
});

let nextSessionId = 910;
function makeSession(): ActiveSession {
  const id = nextSessionId++;
  return {
    sessionDbId: id,
    contentSessionId: `agy-test-${id}`,
    memorySessionId: `agy-test-${id}`,
    project: 'test',
    platformSource: 'claude',
    userPrompt: 'Remember the change',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: 1,
    claimedMessageIds: [1],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
  } as ActiveSession;
}

describe('AgyCliProvider subprocess transport', () => {
  it('delivers prompt via stdin NDJSON (never argv), isolates workspace/env/settings, and extracts usage', async () => {
    const capturePath = join(tempRoot, 'capture.json');
    const fakeAgy = createFakeAgyScript(tempRoot, `
      const fs = require('node:fs');
      const chunks = [];
      process.stdin.on('data', c => chunks.push(c));
      process.stdin.on('end', () => {
        const stdinText = Buffer.concat(chunks).toString('utf8');
        const settingsIdx = process.argv.indexOf('--settings');
        const settingsPath = settingsIdx >= 0 ? process.argv[settingsIdx + 1] : null;
        const settingsMode = settingsPath ? (fs.statSync(settingsPath).mode & 0o777) : null;
        const settingsJson = settingsPath ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : null;
        fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({
          argv: process.argv.slice(2),
          cwd: process.cwd(),
          stdinText,
          settingsPath,
          settingsMode,
          settingsJson,
          env: {
            disableHooks: process.env.CLAUDE_MEM_DISABLE_TOOL_HOOKS,
            disableObs: process.env.CLAUDE_MEM_DISABLE_OBSERVATION,
            disableSummary: process.env.CLAUDE_MEM_DISABLE_SUMMARY,
            leakedEffort: process.env.CLAUDE_CODE_EFFORT_LEVEL,
            leakedMcpSession: process.env.MCP_SESSION_ID,
          },
        }));
        process.stdout.write(JSON.stringify({ event: 'init', init: { model: 'gemini-helium-low', cwd: process.cwd() } }) + '\\n');
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE' } }) + '\\n');
        process.stdout.write(JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'conv-123',
            status: 'SUCCESS',
            response: '<observations></observations>',
            usage: { input_tokens: 420, output_tokens: 35, cache_read_tokens: 100, total_tokens: 455 },
          },
        }) + '\\n');
      });
    `);

    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'max';
    process.env.MCP_SESSION_ID = 'nested-mcp-session';

    const provider = new AgyCliProvider(null as any, null as any) as any;
    const onUsage = mock(() => {});
    const secretPrompt = 'SECRET_PROMPT_SENTINEL_NEVER_IN_ARGV';

    const result = await provider.query(
      [{ role: 'user', content: secretPrompt }],
      {
        apiKey: 'agy-cli-subscription',
        model: 'gemini-helium-low',
        agyPath: fakeAgy,
        reasoningEffort: 'low',
      },
      undefined,
      15_000,
      undefined,
      { kind: 'observation', sessionId: 'test', onUsage },
    );

    await provider.close();

    expect(result.content).toBe('<observations></observations>');
    expect(result.inputTokens).toBe(420);
    expect(result.outputTokens).toBe(35);
    expect(result.tokensUsed).toBe(455);
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage.mock.calls[0]).toEqual([
      { inputTokens: 420, outputTokens: 35, cachedInputTokens: 100 },
      'gemini-helium-low',
    ]);

    const captured = JSON.parse(readFileSync(capturePath, 'utf8'));
    expect(captured.argv).toContain('--input-format');
    expect(captured.argv).toContain('stream-json');
    expect(captured.argv).toContain('--output-format');
    expect(captured.argv).toContain('--disable-slash-commands');
    expect(captured.argv).toContain('--no-server');
    expect(captured.argv).toContain('--model');
    expect(captured.argv).toContain('gemini-helium-low');
    expect(captured.argv).toContain('--effort');
    expect(captured.argv).toContain('low');
    expect(captured.argv.join(' ')).not.toContain(secretPrompt);

    const stdinEvent = JSON.parse(captured.stdinText.trim());
    expect(stdinEvent.event).toBe('user');
    expect(stdinEvent.message.content).toContain(secretPrompt);

    const expectedAgyRoot = realpathSync(join(OBSERVER_SESSIONS_DIR, 'agy-cli'));
    expect(captured.cwd.startsWith(expectedAgyRoot)).toBe(true);
    expect(captured.settingsJson.toolPermission).toBe('strict');
    expect(captured.settingsJson.disableSlashCommands).toBe(true);
    expect(captured.settingsJson.permissions.deny).toContain('run_command');
    expect(captured.settingsJson.permissions.deny).toContain('mcp_*');
    if (process.platform !== 'win32') {
      expect(captured.settingsMode).toBe(0o600);
    }
    // Temporary turn directory and settings file must be cleaned up after exit.
    expect(existsSync(captured.settingsPath)).toBe(false);
    expect(existsSync(captured.cwd)).toBe(false);

    // Hook disable flags set; host bleed-through stripped by sanitizeEnv.
    expect(captured.env.disableHooks).toBe('1');
    expect(captured.env.disableObs).toBe('1');
    expect(captured.env.disableSummary).toBe('1');
    expect(captured.env.leakedEffort).toBeUndefined();
    expect(captured.env.leakedMcpSession).toBeUndefined();
  });

  it('rejects disallowed tool execution step_update and arms agy_cli setup gate', async () => {
    const fakeAgy = createFakeAgyScript(tempRoot, `
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_type: 'run_command', state: 'ACTIVE' } }) + '\\n');
        setTimeout(() => {}, 10000);
      });
    `);

    const provider = new AgyCliProvider(null as any, null as any) as any;
    let caught: unknown;
    try {
      await provider.query(
        [{ role: 'user', content: 'test' }],
        { apiKey: 'agy-cli-subscription', model: '', agyPath: fakeAgy, reasoningEffort: null },
        undefined,
        10_000,
      );
    } catch (error) {
      caught = error;
    } finally {
      await provider.close();
    }

    expect(caught).toBeInstanceOf(ClassifiedProviderError);
    expect((caught as ClassifiedProviderError).kind).toBe('setup_required');
    expect((caught as ClassifiedProviderError).code).toBe(AGY_ISOLATION_UNATTESTED_CODE);
    expect(getDependencyStatus('agy_cli')?.kind).toBe('setup_required');
  });

  it('kills subprocess and cleans up temp workspace on abort', async () => {
    const pidFile = join(tempRoot, 'child.pid');
    const dirFile = join(tempRoot, 'child.cwd');
    const fakeAgy = createFakeAgyScript(tempRoot, `
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      fs.writeFileSync(${JSON.stringify(dirFile)}, process.cwd());
      setInterval(() => {}, 1000);
    `);

    const provider = new AgyCliProvider(null as any, null as any) as any;
    const controller = new AbortController();
    const pending = provider.query(
      [{ role: 'user', content: 'hang' }],
      { apiKey: 'agy-cli-subscription', model: '', agyPath: fakeAgy, reasoningEffort: null },
      controller.signal,
      30_000,
    );

    const deadline = Date.now() + 5_000;
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(existsSync(pidFile)).toBe(true);
    const childPid = Number(readFileSync(pidFile, 'utf8'));
    const turnDir = readFileSync(dirFile, 'utf8');

    controller.abort(new Error('cancelled-by-test'));
    await expect(pending).rejects.toThrow();
    await provider.close();

    // Verify child process is dead and temp turn directory was removed.
    let alive = true;
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
    expect(existsSync(turnDir)).toBe(false);
  });

  it('classifies result status ERROR for login required and arms agy_cli setup status', async () => {
    const fakeAgy = createFakeAgyScript(tempRoot, `
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({
          event: 'result',
          result: { status: 'ERROR', error: 'Not logged in. Run agy login first.' },
        }) + '\\n');
      });
    `);

    const provider = new AgyCliProvider(null as any, null as any) as any;
    let caught: unknown;
    try {
      await provider.query(
        [{ role: 'user', content: 'hello' }],
        { apiKey: 'agy-cli-subscription', model: '', agyPath: fakeAgy, reasoningEffort: null },
        undefined,
        10_000,
      );
    } catch (error) {
      caught = error;
    } finally {
      await provider.close();
    }

    expect(caught).toBeInstanceOf(ClassifiedProviderError);
    expect((caught as ClassifiedProviderError).kind).toBe('setup_required');
    expect((caught as ClassifiedProviderError).code).toBe(AGY_LOGIN_REQUIRED_CODE);
    expect(getDependencyStatus('agy_cli')?.loginRequired).toBe(true);
  });

  it('classifies clean exit without result event as unrecoverable output_failure (never retried)', async () => {
    const fakeAgy = createFakeAgyScript(tempRoot, `
      process.stdin.resume();
      process.stdin.on('end', () => {
        process.stdout.write('{"event":"init","init":{"model":"x"}}\\n');
      });
    `);

    const provider = new AgyCliProvider(null as any, null as any) as any;
    let caught: unknown;
    try {
      await provider.query(
        [{ role: 'user', content: 'hello' }],
        { apiKey: 'agy-cli-subscription', model: '', agyPath: fakeAgy, reasoningEffort: null },
        undefined,
        10_000,
      );
    } catch (error) {
      caught = error;
    } finally {
      await provider.close();
    }

    expect(caught).toBeInstanceOf(ClassifiedProviderError);
    expect((caught as ClassifiedProviderError).kind).toBe('unrecoverable');
    expect((caught as ClassifiedProviderError).paidSendOutcome).toBe('output_failure');
    expect((caught as ClassifiedProviderError).code).toBe(AGY_NO_RESPONSE_CODE);
  });
});

describe('classifyAgyCliError', () => {
  it('maps error families to the expected provider error classes', () => {
    expect(classifyAgyCliError(Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' })).kind).toBe('setup_required');
    const loginErr = classifyAgyCliError(new Error('Not logged in; run `agy login`'));
    expect(loginErr.kind).toBe('setup_required');
    expect(loginErr.code).toBe(AGY_LOGIN_REQUIRED_CODE);
    expect(classifyAgyCliError(new Error('401 Unauthorized: token expired')).kind).toBe('auth_invalid');
    expect(classifyAgyCliError(new Error('Quota exceeded for this billing plan')).kind).toBe('quota_exhausted');
    expect(classifyAgyCliError(new Error('429 Too Many Requests: rate limit')).kind).toBe('rate_limit');
    expect(classifyAgyCliError(new Error('Prompt is too long for context window')).kind).toBe('context_overflow');
    expect(classifyAgyCliError(new Error('unknown flag: --effort')).kind).toBe('setup_required');
    const malformed = classifyAgyCliError(Object.assign(new Error('bad json'), { code: AGY_MALFORMED_OUTPUT_CODE }));
    expect(malformed.kind).toBe('unrecoverable');
    expect(malformed.paidSendOutcome).toBe('output_failure');
    expect(classifyAgyCliError(Object.assign(new Error('timeout'), { code: DEADLINE_EXCEEDED_CODE })).code).toBe(DEADLINE_EXCEEDED_CODE);
  });
});

describe('agy-cli wiring, security, dispatch, and lifecycle', () => {
  it('keeps CLAUDE_MEM_AGY_CLI_PATH file-only and validates effort + provider settings', () => {
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_AGY_CLI_PATH.fileOnly).toBe(true);
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_AGY_CLI_PATH.kind).toBe('readonly');
    expect(SETTINGS_SCHEMA.CLAUDE_MEM_AGY_CLI_PATH.restart).toBe(true);

    expect(validateSettings({ CLAUDE_MEM_PROVIDER: 'agy-cli' })).toEqual({ valid: true });
    expect(validateSettings({ CLAUDE_MEM_AGY_CLI_REASONING_EFFORT: '' })).toEqual({ valid: true });
    expect(validateSettings({ CLAUDE_MEM_AGY_CLI_REASONING_EFFORT: 'high' })).toEqual({ valid: true });
    const badEffort = validateSettings({ CLAUDE_MEM_AGY_CLI_REASONING_EFFORT: 'invalid-effort' });
    expect(badEffort.valid).toBe(false);
    if (!badEffort.valid) {
      expect(badEffort.error).toContain('CLAUDE_MEM_AGY_CLI_REASONING_EFFORT');
    }
    expect(describeObserverAuthMethod('agy-cli')).toBe('Antigravity CLI login');
  });

  it('never silently falls back to Claude when CLAUDE_MEM_PROVIDER=agy-cli', () => {
    process.env.CLAUDE_MEM_PROVIDER = 'agy-cli';
    process.env.CLAUDE_MEM_AGY_CLI_PATH = '/nonexistent/path/to/agy';
    expect(getSelectedProvider()).toBe('agy-cli');
    expect(selectProviderForGenerator().provider).toBe('agy-cli');
  });

  it('discards buffered work when agy_cli setup gate holds with loginRequired (no backlog replay)', async () => {
    recordAgyCliSetupRequired('Sign in with agy login', undefined, true);
    expect(getDependencyStatus('agy_cli')?.loginRequired).toBe(true);
    expect(AGY_CLI_SETUP_RECHECK_COOLDOWN_MS).toBe(5 * 60_000);

    const s = makeSession();
    const discard = mock(() => 1);
    const agyStart = mock(async () => {});
    const otherStart = mock(async () => {});
    const manager = {
      getSession: () => s,
      resetProcessingToPending: mock(async () => 0),
      discardBufferedWork: discard,
      getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
      clearTransportResume: mock(() => {}),
      scheduleTransportResume: mock(() => {}),
      removeSessionImmediate: mock(() => {}),
    };
    const routes = new SessionRoutes(
      manager as any,
      {} as any,
      { startSession: otherStart } as any,
      { startSession: otherStart } as any,
      { startSession: otherStart } as any,
      {} as any,
      {} as any,
      { finalizeSession: mock(async () => {}) } as any,
      undefined,
      undefined,
      { startSession: agyStart } as any,
    );

    await routes.ensureGeneratorRunning(s.sessionDbId, 'test');
    expect(agyStart).toHaveBeenCalledTimes(0);
    expect(otherStart).toHaveBeenCalledTimes(0);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('routes observeConversation and formatTelegramWrapup to agyCliAgent when agy-cli is selected', async () => {
    const observeConversation = mock(async () => ({ text: 'signal', model: 'gemini-helium-low' }));
    const formatTelegramWrapup = mock(async () => 'wrapup-text');
    const s = makeSession();
    s.currentProvider = 'agy-cli';
    s.lastModelId = 'agy-default';

    const routes = new SessionRoutes(
      { getSession: () => s, setTelegramWrapupFormatter: mock(() => {}), setConversationObserver: mock(() => {}) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      undefined,
      { observeConversation, formatTelegramWrapup } as any,
    ) as any;

    const obs = await routes.observeConversation({
      sessionDbId: s.sessionDbId,
      contentSessionId: s.contentSessionId,
      platformSource: 'claude',
      prompt: 'check',
    });
    expect(obs.text).toBe('signal');
    expect(observeConversation).toHaveBeenCalledTimes(1);
    expect(observeConversation.mock.calls[0][1]).toBeUndefined();

    const wrap = await routes.formatTelegramWrapup({
      sessionDbId: s.sessionDbId,
      contentSessionId: s.contentSessionId,
      platformSource: 'claude',
      summaryText: 'summary',
    });
    expect(wrap).toBe('wrapup-text');
    expect(formatTelegramWrapup).toHaveBeenCalledTimes(1);
    expect(formatTelegramWrapup.mock.calls[0][1]).toBeUndefined();
  });

  it('preserves concurrent agy-cli quota cooldown through observation storage', async () => {
    ModeManager.getInstance().loadMode('code');
    const observation = `<observation><type>bugfix</type><title>Preserve agy quota pause</title>
      <subtitle>Concurrent storage</subtitle><narrative>Storage preserves newer agy-cli quota failures.</narrative>
      <facts><fact>Two turns can finish out of order.</fact></facts>
      <concepts><concept>problem-solution</concept></concepts>
      <files_read></files_read><files_modified></files_modified></observation>`;

    recordQuotaExhausted('agy-cli', 'usage limit reached');
    const armed = getQuotaCooldown('agy-cli');
    expect(armed).not.toBeNull();

    const store = mock(() => ({ observationIds: [1], summaryId: null, createdAtEpoch: 1 }));
    const confirm = mock(async () => 1);
    const db = {
      getSessionStore: () => ({
        storeObservations: store,
        db: sessionDbWithoutMedia(),
        ensureMemorySessionIdRegistered: () => 'agy-test',
      }),
      getCloudSync: () => null,
    };
    const manager = { getClaimedMessages: () => [], confirmClaimedMessages: confirm };
    const s = { ...makeSession(), currentProvider: 'agy-cli' as const };
    await processAgentResponse(observation, s, db as any, manager as any, undefined, 0, 1, 'Antigravity CLI');

    expect(store).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(getQuotaCooldown('agy-cli')).toBe(armed);
    expect(tryAdmitQuotaProbe('agy-cli').admitted).toBe(false);
  });

  it('resolves agy executable from PATH and POSIX fallbacks, and caches availability', () => {
    expect(resolveAgyExecutable('agy', {
      platform: 'darwin',
      env: { PATH: '/usr/bin:/custom/bin' },
      home: '/Users/tester',
      isExecutable: candidate => candidate === '/custom/bin/agy',
    })).toBe('/custom/bin/agy');

    expect(resolveAgyExecutable('agy', {
      platform: 'darwin',
      env: { PATH: '/usr/bin' },
      home: '/Users/tester',
      isExecutable: candidate => candidate === '/Users/tester/.local/bin/agy',
    })).toBe('/Users/tester/.local/bin/agy');

    // Negative lookup stays false for nonexistent explicit path and caches.
    const missing = join(tempRoot, 'missing-agy');
    expect(isAgyCliExecutableAvailable(missing, { nowMs: 1_000 })).toBe(false);
    expect(isAgyCliExecutableAvailable(missing, { nowMs: 2_000 })).toBe(false);
  });

  it('builds args without prompt and formats stdin NDJSON cleanly', () => {
    const args = buildAgyCliArgs({ settingsFilePath: '/tmp/s.json', model: 'claude-sonnet-4-6', reasoningEffort: 'medium' });
    expect(args).toEqual([
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--disable-slash-commands',
      '--no-server',
      '--settings', '/tmp/s.json',
      '--model', 'claude-sonnet-4-6',
      '--effort', 'medium',
    ]);
    expect(JSON.parse(formatAgyStdinEvent('hello\nworld'))).toEqual({
      event: 'user',
      message: { content: 'hello\nworld' },
    });
  });

  it('reports agy-cli health accurately in doctor observerProviderCheck', () => {
    expect(observerProviderCheck({
      provider: 'agy-cli',
      claudeDetected: false,
      codexDetected: false,
      agyDetected: true,
      agyPath: '/Users/me/.local/bin/agy',
      configuredAgyPath: 'agy',
    }).status).toBe('ok');

    const tildeWarn = observerProviderCheck({
      provider: 'agy-cli',
      claudeDetected: false,
      codexDetected: false,
      agyDetected: false,
      configuredAgyPath: '~/.local/bin/agy',
    });
    expect(tildeWarn.status).toBe('warn');
    expect(tildeWarn.detail).toContain('starts with ~');
  });
});

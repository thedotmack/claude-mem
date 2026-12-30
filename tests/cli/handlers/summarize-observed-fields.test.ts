import { describe, it, expect, beforeEach, afterEach, afterAll, spyOn, mock } from 'bun:test';
import { homedir } from 'os';
import { join } from 'path';

// Capture real exports before mock.module mutates the live namespace, then
// re-register the snapshots in afterAll so these mocks do not leak into later
// test files (bun's mock.module is process-global; mock.restore() does NOT undo it).
import * as realSettingsDefaultsManager from '../../../src/shared/SettingsDefaultsManager.js';
import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realTranscriptParser from '../../../src/shared/transcript-parser.js';
import * as realObservedBilling from '../../../src/shared/observed-billing.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
const realSettingsSnapshot = { ...realSettingsDefaultsManager };
const realHookSettingsSnapshot = { ...realHookSettings };
const realTranscriptParserSnapshot = { ...realTranscriptParser };
const realObservedBillingSnapshot = { ...realObservedBilling };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

mock.module('../../../src/shared/SettingsDefaultsManager.js', () => ({
  SettingsDefaultsManager: {
    getAllDefaults: () => realSettingsSnapshot.SettingsDefaultsManager.getAllDefaults(),
    get: (key: string) => {
      if (key === 'CLAUDE_MEM_DATA_DIR') return join(homedir(), '.claude-mem');
      return '';
    },
    getInt: () => 0,
    loadFromFile: () => ({ CLAUDE_MEM_EXCLUDED_PROJECTS: '' }),
  },
}));

mock.module('../../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => ({ CLAUDE_MEM_EXCLUDED_PROJECTS: '' }),
}));

// Count model lookups across all transcript parsers.
let modelExtractCallCount = 0;
mock.module('../../../src/shared/transcript-parser.js', () => ({
  extractLastMessage: () => 'A normal assistant turn.',
  extractCodexAssistantTurn: () => {
    modelExtractCallCount += 1;
    return { text: 'Transcript answer', model: 'codex-test-model' };
  },
  extractLastAssistantTurn: () => {
    modelExtractCallCount += 1;
    return { text: 'A normal assistant turn.', model: 'claude-test-model' };
  },
  extractLastAssistantModel: () => {
    modelExtractCallCount += 1;
    return 'claude-test-model';
  },
}));

let billingDetectCallCount = 0;
mock.module('../../../src/shared/observed-billing.js', () => ({
  claudeJsonPath: () => '/tmp/fake/.claude.json',
  detectObservedBilling: () => {
    billingDetectCallCount += 1;
    return 'max';
  },
}));

// Awaited worker calls must stay empty (Stop spools and exits); the spool
// nudge is fire-and-forget.
const awaitedWorkerCallLog: string[] = [];
const nudgeLog: string[] = [];
mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  ensureWorkerRunning: () => {
    awaitedWorkerCallLog.push('ensureWorkerRunning');
    return Promise.resolve(true);
  },
  workerHttpRequest: (apiPath: string) => {
    nudgeLog.push(apiPath);
    return Promise.resolve(new Response('{"status":"draining"}', { status: 202 }));
  },
  executeWithWorkerFallback: async (apiPath: string) => {
    awaitedWorkerCallLog.push(apiPath);
    return { status: 'queued' };
  },
}));

import { logger } from '../../../src/utils/logger.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;

beforeEach(() => {
  tempSpool = useTempHookSpoolDataDir();
  awaitedWorkerCallLog.length = 0;
  nudgeLog.length = 0;
  modelExtractCallCount = 0;
  billingDetectCallCount = 0;
  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
    spyOn(logger, 'failure').mockImplementation(() => {}),
    spyOn(logger, 'dataIn').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  tempSpool.restore();
});

afterAll(() => {
  mock.module('../../../src/shared/SettingsDefaultsManager.js', () => realSettingsSnapshot);
  mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../../src/shared/transcript-parser.js', () => realTranscriptParserSnapshot);
  mock.module('../../../src/shared/observed-billing.js', () => realObservedBillingSnapshot);
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  // It cached settings read through the partial stub above.
  realWorkerUtilsSnapshot.clearPortCache();
});

async function postedBody(): Promise<any> {
  expect(awaitedWorkerCallLog).toHaveLength(0);
  expect(nudgeLog).toEqual([]);
  const entries = (await spooledEntries('summarize'));
  expect(entries).toHaveLength(1);
  return entries[0].payload;
}

describe('summarizeHandler — observed model + billing in the spooled summarize payload', () => {
  it('sends observedModel and observedBilling for a claude-code Stop hook', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    const result = await summarizeHandler.execute({
      sessionId: 'sess-observed',
      cwd: '/tmp',
      platform: 'claude-code',
      transcriptPath: '/tmp/fake.jsonl',
    });

    expect(result.continue).toBe(true);
    const body = (await postedBody());
    expect(body.observedModel).toBe('claude-test-model');
    expect(typeof body.observedBilling).toBe('string');
    expect(body.observedBilling).toBe('max');
    expect(modelExtractCallCount).toBe(1);
    expect(billingDetectCallCount).toBe(1);
  });

  it('names the project of the turn on a Stop and a tool use, for Claude Code alone', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const named: Record<string, unknown> = {};
    for (const platform of ['claude-code', 'cursor']) {
      const event = { sessionId: `sess-project-${platform}`, cwd: '/tmp', platform };
      await summarizeHandler.execute({ ...event, lastAssistantMessage: 'Answer' });
      await observationHandler.execute({ ...event, toolName: 'Read', toolInput: { file_path: 'a.ts' }, toolResponse: 'x', toolUseId: `toolu_${platform}` });
      for (const kind of ['summarize', 'observation'] as const) {
        const entry = (await spooledEntries(kind)).find(({ payload }) => payload.contentSessionId === event.sessionId);
        named[`${platform} ${kind}`] = entry && (entry.payload.turnProject ?? 'none');
      }
    }
    expect(named).toEqual({
      'claude-code summarize': 'tmp', 'claude-code observation': 'tmp', 'cursor summarize': 'none', 'cursor observation': 'none',
    });
  });

  it('skips billing detection on non-claude-code platforms but still sends observedModel', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute({
      sessionId: 'sess-cursor',
      cwd: '/tmp',
      platform: 'cursor',
      transcriptPath: '/tmp/cursor.jsonl',
    });

    const body = (await postedBody());
    expect(body.observedModel).toBe('claude-test-model');
    expect(body.observedBilling).toBeUndefined();
    expect(billingDetectCallCount).toBe(0);
    expect(modelExtractCallCount).toBe(1);
  });

  it('reads the Codex model once and keeps the inline answer', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute({
      sessionId: 'sess-inline-with-transcript',
      cwd: '/tmp',
      platform: 'codex',
      transcriptPath: '/tmp/codex.jsonl',
      lastAssistantMessage: 'Codex answer',
    });

    const body = (await postedBody());
    expect(body.lastAssistantMessage).toBe('Codex answer');
    expect(body.observedModel).toBe('codex-test-model');
    expect(modelExtractCallCount).toBe(1);
  });

  it('falls back to the transcript when Claude Code sends an empty last_assistant_message (session ended mid-tool-call)', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute({
      sessionId: 'sess-empty-inline',
      cwd: '/tmp',
      platform: 'claude-code',
      transcriptPath: '/tmp/fake.jsonl',
      lastAssistantMessage: '',
    });

    const body = (await postedBody());
    expect(body.lastAssistantMessage).toBe('A normal assistant turn.');
    expect(body.observedModel).toBe('claude-test-model');
    expect(modelExtractCallCount).toBe(1);
  });

  it('treats a whitespace-only last_assistant_message as missing too', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute({
      sessionId: 'sess-whitespace-inline',
      cwd: '/tmp',
      platform: 'claude-code',
      transcriptPath: '/tmp/fake.jsonl',
      lastAssistantMessage: '  \n\t ',
    });

    const body = (await postedBody());
    expect(body.lastAssistantMessage).toBe('A normal assistant turn.');
    expect(modelExtractCallCount).toBe(1);
  });

  it('omits observedModel when there is no transcript (Codex inline message path)', async () => {
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute({
      sessionId: 'sess-codex',
      cwd: '/tmp',
      platform: 'codex',
      lastAssistantMessage: 'Codex answer',
    });

    const body = (await postedBody());
    expect(body.observedModel).toBeUndefined();
    expect(body.observedBilling).toBeUndefined();
    expect(modelExtractCallCount).toBe(0);
    expect(billingDetectCallCount).toBe(0);
  });
});

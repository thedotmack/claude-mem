import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kiroAdapter } from '../../../src/cli/adapters/kiro.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { settleHookSpoolNudges } from '../../../src/cli/spool-hook-event.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { resetHookSettingsCacheForTesting } from '../../../src/shared/hook-settings.js';

let workspace: string;
let store: SessionStore;
let manager: SessionManager;
let sessionId: number;
let settings: ReturnType<typeof spyOn>;
let handoffs: Array<{ name: string; nativeName?: string; outcome: Awaited<ReturnType<typeof ingestObservation>> }>;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'kiro-mcp-'));
  settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false',
    CLAUDE_MEM_GROK_BOT_INJECT_ENABLED: 'false',
  });
  resetHookSettingsCacheForTesting();
  store = new SessionStore(new Database(':memory:'), { syncOpsEnabled: false });
  sessionId = store.createSDKSession('kiro-session', 'project', 'Check build notes.', undefined, 'kiro');
  store.saveUserPrompt('kiro-session', 1, 'Check build notes.', sessionId);
  const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) };
  manager = new SessionManager(dbManager as never);
  setIngestContext({ dbManager: dbManager as never, sessionManager: manager,
    eventBroadcaster: { broadcastObservationQueued() {} } as never, ensureGeneratorRunning: async () => {},
  });
  handoffs = [];
  // Replace only the HTTP transport and generator launch; use the real worker ingest and buffer.
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    expect(new URL(String(url)).pathname).toBe('/api/sessions/observations');
    const body = JSON.parse(String(init?.body));
    const outcome = await ingestObservation({ contentSessionId: body.contentSessionId,
      platformSource: body.platformSource, cwd: body.cwd, toolName: body.tool_name,
      nativeToolName: body.native_tool_name, toolInput: body.tool_input, toolResponse: body.tool_response,
    });
    handoffs.push({ name: body.tool_name, nativeName: body.native_tool_name, outcome });
    return Response.json(outcome);
  }) as typeof fetch;
});

afterEach(async () => {
  await settleHookSpoolNudges();
  globalThis.fetch = originalFetch;
  manager.discardBufferedWork(sessionId);
  store.close();
  settings.mockRestore();
  resetHookSettingsCacheForTesting();
  rmSync(workspace, { recursive: true, force: true });
});

async function capture(tool_name: string, tool_input: object = { query: 'build notes' }) {
  // Constructed from the PostToolUse contract and Kiro's documented sanitized
  // MCP tool ID format, not a captured Kiro MCP payload.
  const input = kiroAdapter.normalizeInput({
    session_id: 'kiro-session', hook_event_name: 'PostToolUse', cwd: workspace,
    tool_name, tool_input, tool_response: 'Build notes.',
  });
  await observationHandler.execute({ ...input, platform: 'kiro' });
  await settleHookSpoolNudges();
}

it.each(['mcp_claude_mem_search', 'mcp_claude_mem_get_observations', 'mcp_claude_mem_timeline'])(
  'keeps Kiro recall %s out of the observation handoff', async name => {
    await capture(name);
    expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
    expect(handoffs).toEqual([]);
  },
);

it('delivers the Kiro save echo with its native name without queuing an observation', async () => {
  await capture('mcp_claude_mem_save_memory', { text: 'Build notes.', project: 'project' });
  expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(0);
  expect(handoffs).toEqual([{
    name: 'mcp__claude_mem__save_memory', nativeName: 'mcp_claude_mem_save_memory',
    outcome: { ok: true, status: 'skipped', reason: 'explicit_memory_write' },
  }]);
});

it('still queues unrelated MCP tools with their original names', async () => {
  const names = ['mcp_github_search', 'mcp_grafana_lab_list_datasources'];
  for (const name of names) await capture(name);
  expect(manager.getMessageBuffer().getPendingCount(sessionId)).toBe(2);
  expect(names.map(() => manager.getMessageBuffer().claimNextMatching(sessionId, () => true)?.tool_name)).toEqual(names);
});

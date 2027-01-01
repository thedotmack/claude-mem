import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const TOKEN = 'k3Jx9QpLm2VbN7tRzW4yHc8D';

describe('credential-reader output at the capture choke point', () => {
  let store: SessionStore;
  let queued: Array<{ tool_response: string }>;
  let loadSpy: ReturnType<typeof spyOn>;

  function useSettings(overrides: Record<string, string>): void {
    loadSpy?.mockRestore();
    loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      ...overrides,
    }));
    _resetRedactionConfigCache();
  }

  beforeEach(() => {
    store = new SessionStore(':memory:');
    queued = [];
    setIngestContext({
      dbManager: { getSessionStore: () => store } as never,
      sessionManager: { queueObservation: (_id: number, message: { tool_response: string }) => { queued.push(message); } } as never,
      eventBroadcaster: { broadcastObservationQueued: () => {} } as never,
    });
    useSettings({});
  });

  afterEach(() => {
    loadSpy.mockRestore();
    _resetRedactionConfigCache();
    store.close();
  });

  async function capture(toolName: string, toolInput: Record<string, unknown>, toolResponse: unknown, id: string) {
    const result = await ingestObservation({
      contentSessionId: 'cred-session', toolUseId: id, platformSource: 'claude',
      toolName, cwd: '/workspace/cred-project', toolInput, toolResponse,
    });
    expect(result.ok).toBe(true);
  }

  function storedResponse(id: string): string {
    return store.getToolUsesByIds([id], { contentSessionId: 'cred-session' })[0].tool_response;
  }

  it('stores a marker instead of the token a credential reader printed, and queues the marker', async () => {
    await capture('Bash', { command: 'gh auth token' }, { stdout: TOKEN }, 'reader');
    expect(storedResponse('reader')).toBe(`"<redacted type='credential_reader_output'/>"`);
    expect(queued[0].tool_response).toBe(`"<redacted type='credential_reader_output'/>"`);
    expect(JSON.stringify(queued)).not.toContain(TOKEN);
    const row = store.getToolUsesByIds(['reader'], { contentSessionId: 'cred-session' })[0];
    expect(row.tool_input).toContain('gh auth token');
  });

  it('covers the other shell tools', async () => {
    await capture('PowerShell', { command: 'gh auth token' }, TOKEN, 'ps');
    await capture('exec_command', { cmd: 'op read op://vault/item/password' }, TOKEN, 'codex');
    await capture('execute_pwsh', { command: 'gh auth token' }, TOKEN, 'kiro');
    await capture('exec', { command: 'gh auth token' }, TOKEN, 'openclaw');
    await capture('run_shell_command', { command: 'gh auth token' }, TOKEN, 'qwen');
    expect(storedResponse('openclaw')).toContain('credential_reader_output');
    expect(storedResponse('qwen')).toContain('credential_reader_output');
    expect(storedResponse('kiro')).toContain('credential_reader_output');
    expect(storedResponse('ps')).toContain('credential_reader_output');
    expect(storedResponse('codex')).toContain('credential_reader_output');
  });

  it('leaves the output of a normal command untouched', async () => {
    await capture('Bash', { command: 'git status' }, { stdout: 'On branch main' }, 'plain');
    expect(storedResponse('plain')).toContain('On branch main');
  });

  it('keeps a non-shell tool response even when its input mentions a reader command', async () => {
    await capture('Read', { file_path: 'notes.txt' }, 'run gh auth token to log in', 'read');
    expect(storedResponse('read')).toContain('run gh auth token to log in');
  });

  it('does not drop the response when redaction is switched off', async () => {
    useSettings({ CLAUDE_MEM_REDACT_ENABLED: 'false' });
    await capture('Bash', { command: 'gh auth token' }, TOKEN, 'off');
    expect(storedResponse('off')).toContain(TOKEN);
  });
});

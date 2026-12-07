import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  setupV2,
  type V2ToolExecuteAfterEvent,
} from '../../src/integrations/opencode-plugin/v2.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const SESSION_ID = 'opencode-enrich';
const SHELL_ORIGINAL = [
  'Invalid arguments for tool "shell":',
  '- command: Missing key',
  '',
  'Arguments provided:',
  '{',
  '  "cmd": "ls"',
  '}',
  '',
  'Update the arguments and call the tool again.',
].join('\n');
const WORK_STATE_ORIGINAL = [
  'Invalid arguments for tool "claude-mem_work_state_write":',
  '- fields: Missing key',
  '',
  'Arguments provided:',
  '{"list":"x"}',
  '',
  'Update the arguments and call the tool again.',
].join('\n');
// The installed host (2.4.4) hands `info.input` to `execute.after` as an
// Effect Schema constructor, not a JSON Schema: the literal shape lives under
// `ast.propertySignatures` and `ast.indexSignatures`, with the real `Objects`
// tag. This fixture mirrors that real shape.
const SHELL_SCHEMA = Object.assign(() => {}, {
  ast: {
    _tag: 'Objects',
    propertySignatures: [
      { name: 'command', type: { _tag: 'String', annotations: { description: 'Shell command string to execute' } } },
      { name: 'workdir', type: { _tag: 'String', annotations: { description: 'Working directory to execute the command in.' } } },
      { name: 'timeout', type: { _tag: 'Number', annotations: null } },
      { name: 'background', type: { _tag: 'Boolean', annotations: null } },
    ],
    indexSignatures: [],
  },
});
const RECORD_SCHEMA = Object.assign(() => {}, {
  ast: {
    _tag: 'Objects',
    propertySignatures: [],
    indexSignatures: [{ parameter: { _tag: 'String' }, type: { _tag: 'String' } }],
  },
});
const OPEN_JSON_SCHEMA = {
  type: 'object',
  properties: { command: { type: 'string' } },
  additionalProperties: true,
};
const NESTED_SCHEMA = Object.assign(() => {}, {
  ast: {
    _tag: 'Objects',
    propertySignatures: [
      {
        name: 'fields',
        type: {
          _tag: 'Objects',
          propertySignatures: [{ name: 'task', type: { _tag: 'String' } }],
          indexSignatures: [],
        },
      },
    ],
    indexSignatures: [],
  },
});
const WORK_STATE_SCHEMA = {
  type: 'object',
  properties: { fields: { type: 'object' }, list: { type: 'string' } },
  required: ['fields'],
};

const shellEvent = (error: { message: string }): V2ToolExecuteAfterEvent => ({
  sessionID: SESSION_ID,
  tool: 'shell',
  status: 'error',
  error,
  info: { name: 'shell', input: SHELL_SCHEMA },
  input: { cmd: 'ls' },
});

const workStateEvent = (error: { message: string }): V2ToolExecuteAfterEvent => ({
  sessionID: SESSION_ID,
  tool: 'claude-mem_work_state_write',
  status: 'error',
  error,
  info: { name: 'claude-mem_work_state_write', input: WORK_STATE_SCHEMA },
  input: { list: 'x' },
});

const recordEvent = (error: { message: string }): V2ToolExecuteAfterEvent => ({
  sessionID: SESSION_ID,
  tool: 'shell',
  status: 'error',
  error,
  info: { name: 'shell', input: RECORD_SCHEMA },
  input: { a: 1 },
});

const openJsonEvent = (error: { message: string }): V2ToolExecuteAfterEvent => ({
  ...shellEvent(error),
  info: { name: 'shell', input: OPEN_JSON_SCHEMA },
});

const nestedEvent = (error: { message: string }): V2ToolExecuteAfterEvent => ({
  sessionID: SESSION_ID,
  tool: 'shell',
  status: 'error',
  error,
  info: { name: 'shell', input: NESTED_SCHEMA },
  input: { fields: {} },
});

describe('OpenCode V2 opt-in third-party validation enrichment', () => {
  let store: SessionStore;
  let manager: SessionManager;
  let sessionId: number;
  let settings: ReturnType<typeof spyOn>;
  let cleanup: () => Promise<void>;
  let capture: (event: V2ToolExecuteAfterEvent) => Promise<void>;
  let enrichSetting: string;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    enrichSetting = 'false';
    settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false',
      CLAUDE_MEM_ENRICH_ALL_TOOLS: enrichSetting,
    }));
    store = new SessionStore(new Database(':memory:'), { syncOpsEnabled: false });
    sessionId = store.createSDKSession('opencode-enrich', 'project', 'Update the config.', undefined, 'opencode');
    store.saveUserPrompt('opencode-enrich', 1, 'Update the config.', sessionId);
    const dbManager = {
      getSessionStore: () => store,
      getSessionById: (id: number) => store.getSessionById(id),
    };
    manager = new SessionManager(dbManager as never);
    setIngestContext({
      dbManager: dbManager as never,
      sessionManager: manager,
      eventBroadcaster: { broadcastObservationQueued: () => {} } as never,
      ensureGeneratorRunning: async () => {},
    });
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(new URL(String(url)).pathname).toBe('/api/sessions/observations');
      const body = JSON.parse(String(init?.body));
      const result = await ingestObservation({
        contentSessionId: body.contentSessionId,
        platformSource: body.platform_source,
        cwd: body.cwd,
        toolName: body.tool_name,
        toolInput: body.tool_input,
        toolResponse: body.tool_response,
      });
      expect(result.ok).toBe(true);
      return Response.json(result);
    }) as typeof fetch;
    cleanup = await setupV2({
      directory: process.cwd(),
      tool: {
        hook: async (name, callback) => {
          if (name === 'execute.after') capture = callback as typeof capture;
          return { dispose: async () => {} };
        },
      },
    });
  });

  afterEach(async () => {
    await cleanup();
    globalThis.fetch = originalFetch;
    manager.discardBufferedWork(sessionId);
    store.close();
    settings.mockRestore();
  });

  it('keeps third-party errors unchanged by default and still enriches claude-mem errors', async () => {
    const thirdParty = { message: SHELL_ORIGINAL };
    await capture(shellEvent(thirdParty));
    expect(thirdParty.message).toBe(SHELL_ORIGINAL);

    const ownTool = { message: WORK_STATE_ORIGINAL };
    await capture(workStateEvent(ownTool));
    expect(ownTool.message).toContain('Reissue claude-mem_work_state_write with fields: object');
  });

  it('enriches a third-party validation error only when the setting is true', async () => {
    enrichSetting = 'true';
    const error = { message: SHELL_ORIGINAL };
    await capture(shellEvent(error));
    expect(error.message).toContain('Reissue shell with command: string');
    expect(error.message).toContain('undeclared: cmd');
    expect(error.message.slice(SHELL_ORIGINAL.length)).not.toContain('ls');
  });

  it('does not rewrite a policy refusal', async () => {
    enrichSetting = 'true';
    const original = 'Permission denied <private>secret</private>';
    const error = { message: original };
    await capture(shellEvent(error));
    expect(error.message).toBe(original);
  });

  it('does not throw when the host error is frozen', async () => {
    enrichSetting = 'true';
    const error = Object.freeze({ message: SHELL_ORIGINAL });
    await expect(capture(shellEvent(error))).resolves.toBeUndefined();
    expect(error.message).toBe(SHELL_ORIGINAL);
  });

  it('adds no schema guidance when info is missing', async () => {
    enrichSetting = 'true';
    const error = { message: SHELL_ORIGINAL };
    const { info: _info, ...event } = shellEvent(error);
    await expect(capture(event)).resolves.toBeUndefined();
    expect(error.message).not.toContain('Reissue');
  });

  it('keeps the original host error in the observation after enriching the event', async () => {
    enrichSetting = 'true';
    const error = { message: SHELL_ORIGINAL };
    await capture(shellEvent(error));
    expect(error.message).toContain('Reissue shell with command: string');

    const message = manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!;
    expect(JSON.parse(message.tool_response!)).toEqual({ is_error: true, error: SHELL_ORIGINAL });
  });

  it('treats Code Mode events through the same filter', async () => {
    enrichSetting = 'true';
    const error = { message: SHELL_ORIGINAL };
    const event = { ...shellEvent(error), codemode: true } as V2ToolExecuteAfterEvent & { codemode: boolean };
    await expect(capture(event)).resolves.toBeUndefined();
    expect(error.message).toContain('Reissue shell with command: string');
  });

  it('leaves non-validation execution errors untouched with the setting on', async () => {
    enrichSetting = 'true';
    const original = 'ENOENT: no such file or directory';
    const error = { message: original };
    await capture(shellEvent(error));
    expect(error.message).toBe(original);

    const message = manager.getMessageBuffer().claimNextMatching(sessionId, () => true)!;
    expect(JSON.parse(message.tool_response!)).toEqual({ is_error: true, error: original });
  });

  it('does not call a valid record key undeclared', async () => {
    enrichSetting = 'true';
    const original = [
      'Invalid arguments for tool "shell":',
      '- a: Expected string, received number',
      '',
      'Arguments provided:',
      '{"a":1}',
      '',
      'Update the arguments and call the tool again.',
    ].join('\n');
    const error = { message: original };
    await capture(recordEvent(error));
    expect(error.message).not.toContain('undeclared: a');
  });

  it('does not call a valid key undeclared on an open JSON schema', async () => {
    enrichSetting = 'true';
    const error = { message: SHELL_ORIGINAL };
    await capture(openJsonEvent(error));
    expect(error.message).not.toContain('undeclared: cmd');
  });

  it('guides a nested Effect property path', async () => {
    enrichSetting = 'true';
    const original = [
      'Invalid arguments for tool "shell":',
      '- fields.task: Missing key',
      '',
      'Arguments provided:',
      '{"fields":{}}',
      '',
      'Update the arguments and call the tool again.',
    ].join('\n');
    const error = { message: original };
    await capture(nestedEvent(error));
    expect(error.message).toContain('Reissue shell with fields.task: string');
    expect(error.message).toContain('(string)');
  });
});

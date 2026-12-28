import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cursorAdapter } from '../../../src/cli/adapters/cursor.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { extractToolErrorQualificationFromToolResponse } from '../../../src/shared/tool-error-qualification.js';
import { buildAgentView, readAgentRecords } from '../../../src/services/work-view/agent-view.mjs';
import { groupIdFor } from '../../../src/services/work-view/request-groups.mjs';
import { conversationKey } from '../../../src/services/work-view/request-projection.mjs';
import { buildSharedProjectionUpdates } from '../../../src/services/work-view/shared-projection.mjs';
import { reduceWorkState } from '../../../src/services/work-view/work-state-reduce.mjs';
import { productsFromToolUse } from '../../../src/services/work-view/work-product.mjs';

const URL = 'https://example.com/published-report';
const PUBLISHERS = ['Artifact', 'mcp__claude_ai_Notion__notion-create-pages',
  'mcp__claude_ai_Claude_Docs__create', 'mcp__claude_ai_Claude_Docs__batch',
  'mcp__chatgpt_space__create_page', 'mcp__sites__save_version_and_deploy'];
const call = (tool: string, response: unknown) => ({
  id: 1, tool_name: tool, tool_input: JSON.stringify({ title: 'Report' }),
  tool_response: JSON.stringify(response), created_at_epoch: 100,
});

test('explicit tool failures cannot turn returned links into published work', () => {
  for (const tool of PUBLISHERS) for (const marker of ['isError', 'is_error']) {
    const response = { [marker]: true, structuredContent: { url: URL } };
    expect(extractToolErrorQualificationFromToolResponse(response).hasToolError).toBe(true);
    expect(productsFromToolUse(call(tool, response))).toEqual([]);
  }
});

test('successful and unmarked publisher results retain their existing link semantics', () => {
  for (const tool of PUBLISHERS) for (const flags of [{}, { isError: false }, { is_error: false }]) {
    expect(productsFromToolUse(call(tool, { ...flags, structuredContent: { url: URL } })))
      .toEqual([expect.objectContaining({ url: URL, title: 'Report', sourceRef: { kind: 'tool-use', id: 1 } })]);
  }
  // A report about errors is still a successful publication. Only the capture
  // envelope's boolean failure marker qualifies the call as failed.
  expect(productsFromToolUse(call('Artifact', { url: URL, error: null,
    report: { isError: true }, title: 'Error analysis' }))).toHaveLength(1);
});

let store: SessionStore;
let manager: SessionManager;
let sessionId: number;
let settings: ReturnType<typeof spyOn>;

beforeEach(() => {
  settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false',
  });
  store = new SessionStore(new Database(':memory:'), { syncOpsEnabled: false });
  sessionId = store.createSDKSession('publisher-errors', 'repo', 'Publish a report', undefined, 'cursor');
  store.saveUserPrompt('publisher-errors', 1, 'Publish a report', sessionId);
  const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) };
  manager = new SessionManager(dbManager as never);
  setIngestContext({ dbManager: dbManager as never, sessionManager: manager,
    eventBroadcaster: { broadcastObservationQueued() {} } as never,
    ensureGeneratorRunning: async () => {},
  });
});

afterEach(() => {
  manager.discardBufferedWork(sessionId);
  store.close();
  settings.mockRestore();
});

async function capture(id: string, failed: boolean, url: string) {
  // Cursor's supported afterMCPExecution payload stores a JSON result envelope.
  // This is a contract fixture, not a recorded failed third-party publication.
  const response = { isError: failed, content: [{ type: 'text', text: failed ? 'Publication failed' : 'Published' }],
    structuredContent: { url } };
  const input = cursorAdapter.normalizeInput({
    conversation_id: 'publisher-errors', cwd: process.cwd(), hook_event_name: 'afterMCPExecution',
    tool_name: 'mcp__claude_ai_Notion__notion-create-pages', mcp_server_name: 'Notion', tool_use_id: id,
    tool_input: JSON.stringify({ title: 'Report' }), result_json: JSON.stringify(response),
  });
  expect((await ingestObservation({ contentSessionId: input.sessionId, platformSource: 'cursor',
    cwd: input.cwd, toolName: input.toolName!, toolInput: input.toolInput,
    toolResponse: input.toolResponse, toolUseId: input.toolUseId,
  })).ok).toBe(true);
  const receipt = store.db.query('SELECT * FROM tool_uses WHERE tool_use_id = ?').get(id) as any;
  expect(JSON.parse(receipt.tool_response)).toEqual(response);
  expect(extractToolErrorQualificationFromToolResponse(receipt.tool_response).hasToolError).toBe(failed);
  return receipt;
}

function projection() {
  const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'], localDeviceId: 'origin' });
  const records = readAgentRecords(store.db, { workState: state });
  const key = conversationKey(records.sessions.find((session: any) => session.id === sessionId));
  const id = groupIdFor(key);
  const ledger = { groups: { groups: { [id]: { title: 'Publish a report', anchor: key, projectRoot: 'repo' } }, conversations: { [key]: id } } };
  const view = buildAgentView(state, records, { ledger });
  return { records, view, updates: buildSharedProjectionUpdates(store.db, { ledger, records, view, deviceId: 'origin' }) };
}

test('a failed native MCP capture remains evidence without becoming a local or shared work product', async () => {
  const receipt = await capture('failed-publication', true, URL);
  const { records, view, updates } = projection();
  expect(records.productCalls.some((row: any) => row.id === receipt.id)).toBe(true);
  expect(view.humanRequests).toHaveLength(1);
  expect(view.humanRequests[0].workProduct).toEqual([]);
  expect(updates.find((update: any) => update.kind === 'provenance')!.value.products).toEqual([]);
  expect(store.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 1 });
});

test('a successful retry publishes only its completed result after the failed capture', async () => {
  await capture('failed-publication', true, 'https://example.com/failed-attempt');
  const completed = await capture('successful-publication', false, URL);
  const { view, updates } = projection();
  expect(view.humanRequests[0].workProduct).toEqual([
    expect.objectContaining({ url: URL, sourceRef: { kind: 'tool-use', id: completed.id } }),
  ]);
  expect(updates.find((update: any) => update.kind === 'provenance')!.value.products.map((product: any) => product.url)).toEqual([URL]);
});

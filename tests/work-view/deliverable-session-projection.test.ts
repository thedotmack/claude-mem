import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { buildAgentView, readAgentRecords, REQUEST_WINDOW_MS } from '../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../src/services/work-view/work-state-reduce.mjs';
import { copyDeliverableIntoBucket } from '../../src/shared/deliverables.js';

const NOW = Date.UTC(2026, 11, 9);
const BEFORE_REQUEST_WINDOW = NOW - REQUEST_WINDOW_MS - 86400000;
const fixtures: Array<{ store: SessionStore; directory: string }> = [];
afterEach(() => {
  for (const { store, directory } of fixtures.splice(0)) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function fixture() {
  const store = new SessionStore(':memory:');
  const directory = mkdtempSync(join(tmpdir(), 'deliverable-session-'));
  fixtures.push({ store, directory });
  const state = reduceWorkState([], { currentProject: 'repo' });
  return {
    store,
    session(content: string, platform = 'claude', at = BEFORE_REQUEST_WINDOW) {
      const text = `Make a launch report for ${platform} ${content}.`;
      const id = store.createSDKSession(content, 'repo', text, undefined, platform, at);
      store.db.prepare('UPDATE sdk_sessions SET started_at = ?, started_at_epoch = ? WHERE id = ?')
        .run(new Date(at).toISOString(), at, id);
      store.updateMemorySessionId(id, `memory-${platform}-${content}`);
      store.saveUserPrompt(content, 1, text, id, undefined, undefined, at);
      return id;
    },
    copy(content: string, platform = 'claude', suffix = '') {
      const sourcePath = join(directory, `report${suffix}.html`);
      writeFileSync(sourcePath, `<h1>Launch report ${platform} ${content}${suffix}</h1>`);
      const copy = copyDeliverableIntoBucket(sourcePath, 'repo', join(directory, 'bucket'));
      const recorded = store.recordDeliverable({
        project: 'repo', contentSessionId: content, platformSource: platform,
        title: `Launch report ${content}${suffix}`, kind: 'page', sourcePath,
        bucketPath: copy.bucketPath, bytes: copy.bytes, sha256: copy.sha256,
        declared: false, occurredAtEpoch: NOW - 1000, createdAtEpoch: NOW - 500,
      });
      // The request must link the durable bucket after its scratch source goes away.
      unlinkSync(sourcePath);
      return { id: recorded.id, url: `/api/deliverables/${recorded.id}/${encodeURIComponent(basename(copy.bucketPath))}` };
    },
    read(options = {}) {
      const records = readAgentRecords(store.db, { workState: state, now: NOW, ...options });
      return { records, view: buildAgentView(state, records, { now: NOW, ...options }) };
    },
  };
}

test('a saved bucket copy loads its native request beyond the recent-prompt window', () => {
  const f = fixture();
  const sessionId = f.session('older-request');
  const copy = f.copy('older-request');
  const { records, view } = f.read();

  expect(records.productCalls).toEqual([]);
  expect(records.observations).toEqual([]);
  expect(records.productDeliverables).toHaveLength(1);
  expect(records.sessions.map((session: any) => session.id)).toEqual([sessionId]);
  expect(records.prompts.map((prompt: any) => prompt.session_db_id)).toEqual([sessionId]);
  expect(view.humanRequests).toHaveLength(1);
  expect(view.humanRequests[0].original.text).toBe('Make a launch report for claude older-request.');
  expect(view.humanRequests[0].workProduct).toMatchObject([
    { title: 'Launch report older-request', url: copy.url, deliverable: true, available: true },
  ]);
});

test('deliverable ownership remains independent of the recent-conversation cap', () => {
  const f = fixture();
  const owner = f.session('report-owner', 'claude', NOW - 2000);
  const latest = f.session('latest-ask', 'claude', NOW - 1000);
  const copy = f.copy('report-owner');
  const { records, view } = f.read({ requestSessionLimit: 1 });

  expect(new Set(records.sessions.map((session: any) => session.id))).toEqual(new Set([owner, latest]));
  expect(view.humanRequests).toHaveLength(2);
  const request = view.humanRequests.find((request: any) => request.original.text.includes('report-owner'));
  expect(request?.workProduct).toMatchObject([{ url: copy.url, available: true }]);
  expect(view.humanRequests.find((request: any) => request.original.text.includes('latest-ask'))?.workProduct).toEqual([]);
});

test('copied files load only the matching platform and never fabricate a missing conversation', () => {
  const f = fixture();
  f.session('same-native-id', 'claude');
  const codexId = f.session('same-native-id', 'codex');
  const copy = f.copy('same-native-id', 'codex');
  f.copy('missing-session', 'claude', '-orphan');
  const { records, view } = f.read();

  expect(records.productDeliverables).toHaveLength(2);
  expect(records.sessions.map((session: any) => session.id)).toEqual([codexId]);
  expect(view.humanRequests).toHaveLength(1);
  expect(view.humanRequests[0].original.text).toBe('Make a launch report for codex same-native-id.');
  expect(view.humanRequests[0].workProduct).toMatchObject([{ url: copy.url, available: true }]);
});

test('a bucket copy without its source session does not invent a request', () => {
  const f = fixture();
  f.copy('missing-session');
  const { records, view } = f.read();
  expect(records.productDeliverables).toHaveLength(1);
  expect(records.sessions).toEqual([]);
  expect(records.prompts).toEqual([]);
  expect(view.humanRequests).toEqual([]);
});

test('session loading spans the existing batch size without duplicating grouped or recent owners', () => {
  const f = fixture();
  const ownerIds: number[] = [];
  f.store.db.transaction(() => {
    for (let index = 0; index < 405; index++) {
      const content = `report-${index}`;
      ownerIds.push(f.session(content, 'claude', index === 0 ? NOW - 1000 : BEFORE_REQUEST_WINDOW));
      f.copy(content);
    }
    // Multiple files from one conversation still have one native owner.
    f.copy('report-0', 'claude', '-revised');
  })();
  const key = JSON.stringify(['conversation', 'claude', 'report-0']);
  const ledger = { groups: { groups: { group: { anchor: key, projectRoot: 'repo' } }, conversations: { [key]: 'group' }, ignored: {} } };
  const { records, view } = f.read({ ledger });

  expect(records.productDeliverables).toHaveLength(406);
  expect(records.sessions).toHaveLength(405);
  expect(new Set(records.sessions.map((session: any) => session.id))).toEqual(new Set(ownerIds));
  expect(records.prompts).toHaveLength(405);
  expect(view.humanRequests).toHaveLength(405);
  expect(view.humanRequests.flatMap((request: any) => request.workProduct)).toHaveLength(406);
});

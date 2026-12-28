import { beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { buildAgentView, readAgentRecords } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/work-state-reduce.mjs';
import { projectWorkView, workViewOverview, workViewRequestDetail } from '../../../src/services/work-view/overview.js';
import { isWorkingNow } from '../../../src/ui/my-work/src/data.ts';
import { openTasksFirst } from '../../../src/ui/my-work/src/lib/tasks.ts';
import { normalizeRequestStatus, presentStatus, statusFor } from '../../../src/ui/my-work/src/live/status-normalization.ts';
import { toWorkModel } from '../../../src/ui/my-work/src/live/to-work-model.ts';
import type { WorkViewItem, WorkViewSnapshot } from '../../../src/ui/my-work/src/live/work-view-api-types.ts';

const NOW = Date.parse('2026-10-20T12:00:00Z');
const TRIMMED_FIXTURE_URL = new URL('../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json', import.meta.url);
const readTrimmedFixture = () => JSON.parse(readFileSync(TRIMMED_FIXTURE_URL, 'utf8')) as WorkViewSnapshot;

const statusItem = (status: string, kind = 'work-state', lastUpdateEpoch = NOW) => ({ kind, status, lastUpdateEpoch });

describe('consistent task states in status normalization and public viewer', () => {
  it('recognizes completed items without completing the parent request', () => {
    for (const status of ['DONE', ' done ', 'Completed', ' completed ', '\tDone\n']) {
      expect(statusFor([statusItem(status)], NOW)).toBe('done');
    }
    const completed = [statusItem('DONE'), statusItem(' completed ')];
    expect(statusFor(completed, NOW)).toBe('done');
    expect(normalizeRequestStatus({ items: completed, lifecycle: null, checked: false }, NOW)).toBe('unknown');
    expect(statusFor([statusItem('DONE', 'session-request')], NOW)).toBe('unknown');
  });

  it('closes requests with mixed-case and padded dropped items even when stale', () => {
    for (const status of ['Dropped', ' dropped ', '\tDROPPED\n']) {
      expect(statusFor([statusItem(status)], NOW)).toBe('closed');
      expect(normalizeRequestStatus({ items: [statusItem(status)], lifecycle: null, checked: false }, NOW)).toBe('closed');
      expect(normalizeRequestStatus({ items: [statusItem(status, 'work-state', NOW - 8 * 60 * 60 * 1000)], lifecycle: null, checked: false }, NOW)).toBe('closed');
      expect(normalizeRequestStatus({ items: [statusItem(status)], lifecycle: null, checked: false, ownerMoveRecorded: true }, NOW)).toBe('closed');
    }
    expect(presentStatus('closed', true)).toEqual({ state: 'idle', stage: 'Building', who: 'bot' });
    expect(normalizeRequestStatus({
      items: [{ kind: 'work-state', status: 'doing', judgedStatus: ' Dropped ', lastUpdateEpoch: NOW - 3 * 86_400_000 }],
      lifecycle: null,
      checked: false,
    }, NOW)).toBe('closed');

    expect(normalizeRequestStatus({ items: [statusItem('Dropped'), statusItem('doing')], lifecycle: null, checked: false }, NOW)).toBe('in-progress');
    expect(statusFor([statusItem('Dropped', 'session-request')], NOW)).toBe('unknown');
  });

  function viewerRequest(snapshot: WorkViewSnapshot, id: string, now: number) {
    const raw = snapshot as unknown as Parameters<typeof workViewOverview>[0];
    const model = toWorkModel(snapshot, now);
    const overview = workViewOverview(raw, now);
    const projected = projectWorkView(raw, now);
    for (const view of [model, overview.model, projected.overview.model]) {
      expect(view.requestReadErrors).toEqual([]);
    }

    const request = model.requests.find((entry) => entry.id === id)!;
    const card = overview.model.requests.find((entry) => entry.id === id)!;
    const projectedCard = projected.overview.model.requests.find((entry) => entry.id === id)!;
    const detail = workViewRequestDetail(raw, id, now)!.request;
    expect(request.workstreams).toEqual(detail.workstreams);
    expect(projected.details.find((entry) => entry.id === id)!.detail.request.workstreams).toEqual(detail.workstreams);
    return { request, card, projectedCard, detail };
  }

  function expectClosed({ request, card, projectedCard, detail }: ReturnType<typeof viewerRequest>) {
    for (const view of [request, card, projectedCard, detail]) {
      expect(view.state).toBe('idle');
      expect(view.closed).toBe(true);
      expect(view.runningLive).toBeUndefined();
    }
    expect(isWorkingNow(request)).toBe(false);
  }

  describe('trimmed work view', () => {
    const fixture = readTrimmedFixture();
    const now = Date.parse(fixture.generatedAt);
    const baseRequest = fixture.humanRequests.find((raw) => raw.lifecycle?.status === 'needs-review')!;
    const makeItem = (id: string, title: string, status: string, kind: WorkViewItem['kind'] = 'work-state'): WorkViewItem => ({
      id,
      kind,
      title,
      status,
      nextStep: null,
      lastUpdateEpoch: now - 60_000,
      sourceRefs: [],
      url: `/api/work-view/evidence/work-state/${id}`,
    });

    const request = { ...baseRequest, lifecycle: null, completedAtEpoch: null, updatedAtEpoch: now - 60_000 };
    const droppedId = '["conversation","claude","dropped-normalized"]';
    const tasksId = '["conversation","claude","tasks-normalized"]';
    const allDoneId = '["conversation","claude","all-done-no-lifecycle"]';
    const completed = [
      makeItem('1', 'Trimmed done', ' done '),
      makeItem('2', 'Upper done', 'DONE'),
      makeItem('3', 'Title completed', 'Completed'),
    ];
    const working = makeItem('5', 'Still working', 'doing');
    const tasks = [
      ...completed,
      makeItem('4', 'Trimmed completed', ' completed '),
      working,
      makeItem('6', 'Dropped task', 'Dropped'),
      makeItem('7', 'Lifecycle-only complete', 'complete'),
      makeItem('8', 'Session item', 'DONE', 'session-request'),
    ];
    const allDone = [makeItem('9', 'Finished A', 'DONE'), makeItem('10', 'Finished B', ' completed ')];
    const snapshot: WorkViewSnapshot = {
      ...fixture,
      humanRequests: [
        {
          ...request, id: droppedId,
          items: baseRequest.items.map((entry, index) => ({
            ...entry, kind: 'work-state', status: index % 2 === 0 ? 'Dropped' : ' dropped ', lastUpdateEpoch: now - 60_000,
          })),
          workstreams: [{ id: 'ws-dropped', title: 'Dropped stream', items: [makeItem('100', 'Cancelled task', ' dropped ')] }],
        },
        {
          ...request, id: tasksId, items: [...completed, working],
          workstreams: [{ id: 'ws-tasks', title: 'Normalized workstream', items: tasks }],
        },
        { ...request, id: allDoneId, items: allDone, workstreams: [{ id: 'ws-all-done', title: 'All done stream', items: allDone }] },
      ],
    };

    it('closes a dropped request in the model, overview and detail', () => {
      const dropped = viewerRequest(snapshot, droppedId, now);
      expectClosed(dropped);
      expect(dropped.detail.workstreams).toEqual([{ title: null, tasks: [{ name: 'Cancelled task', done: false }] }]);
    });

    it('marks completed workstream tasks done and orders open tasks first', () => {
      const { request: modelTasks, detail: detailTasks } = viewerRequest(snapshot, tasksId, now);
      expect(modelTasks.state).toBe('working');
      expect(modelTasks.closed).toBeUndefined();
      expect(detailTasks.workstreams).toEqual([{
        title: null,
        tasks: [
          { name: 'Trimmed done', done: true },
          { name: 'Upper done', done: true },
          { name: 'Title completed', done: true },
          { name: 'Trimmed completed', done: true },
          { name: 'Still working', done: false },
          { name: 'Dropped task', done: false },
          { name: 'Lifecycle-only complete', done: false },
        ],
      }]);
      expect(openTasksFirst(detailTasks.workstreams[0].tasks).map((task) => task.name)).toEqual([
        'Still working',
        'Dropped task',
        'Lifecycle-only complete',
        'Trimmed done',
        'Upper done',
        'Title completed',
        'Trimmed completed',
      ]);
    });

    it('keeps the parent open when every task is done without an explicit lifecycle', () => {
      const { request: modelAllDone, detail: detailAllDone } = viewerRequest(snapshot, allDoneId, now);
      expect(modelAllDone.state).toBe('working');
      expect(modelAllDone.closed).toBeUndefined();
      expect(detailAllDone.workstreams).toEqual([{
        title: null,
        tasks: [
          { name: 'Finished A', done: true },
          { name: 'Finished B', done: true },
        ],
      }]);
    });
  });

  function readSqliteSnapshot(): WorkViewSnapshot {
    const database = new Database(':memory:');
    new SessionStore(database);
    try {
      const insertSession = database.prepare(`INSERT INTO sdk_sessions
        (id, content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch)
        VALUES (?, ?, ?, 'repo', 'codex', ?, ?, ?)`);
      const insertPrompt = database.prepare(`INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const insertWorkState = database.prepare(`INSERT INTO work_state_entries
        (project, list_name, fields, created_at, created_at_epoch)
        VALUES ('repo', ?, ?, ?, ?)`);

      const startedAt = NOW - 120_000;
      const sessions: Array<[number, string]> = [
        [1, 'Remove the obsolete migration'],
        [2, 'Ship release checklist'],
      ];
      for (const [id, text] of sessions) {
        insertSession.run(id, `session-${id}`, `memory-${id}`, text, new Date(startedAt).toISOString(), startedAt);
        insertPrompt.run(id, `session-${id}`, 1, text, new Date(startedAt).toISOString(), startedAt);
      }

      let toolSeq = 0;
      const recordWorkState = (sessionDbId: number, listName: string, fields: Record<string, string>, at: number) => {
        insertWorkState.run(listName, JSON.stringify(fields), new Date(at).toISOString(), at);
        upsertToolUse(database, {
          toolUseId: `tool-${++toolSeq}`,
          contentSessionId: `session-${sessionDbId}`,
          memorySessionId: `memory-${sessionDbId}`,
          sessionDbId,
          project: 'repo',
          platformSource: 'codex',
          promptNumber: 1,
          toolName: 'work_state_write',
          toolInput: JSON.stringify({ list: listName, fields }),
          toolResponse: JSON.stringify({ ok: true }),
          createdAtEpoch: at,
        });
      };

      recordWorkState(1, 'obsolete', { task: 'Old migration', status: ' dropped ' }, NOW - 60_000);
      recordWorkState(2, 'checklist', { task: 'Write release notes', status: 'doing' }, NOW - 60_000);
      recordWorkState(2, 'checklist', { task: 'Tag build', status: ' done ' }, NOW - 50_000);
      recordWorkState(2, 'checklist', { task: 'Verify checksums', status: ' completed ' }, NOW - 40_000);

      const rows = database.query('SELECT * FROM work_state_entries').all();
      const state = reduceWorkState(rows, { currentProject: 'repo', currentProjectScope: ['repo'] });
      const view = buildAgentView(state, readAgentRecords(database, { workState: state, now: NOW }), { now: NOW, localFiles: false });
      return {
        ...view,
        revision: '1',
        source: { kind: 'test', connected: true, error: null, lastCheckedAt: null },
      };
    } finally {
      database.close();
    }
  }

  describe('SQLite work states through reduceWorkState and buildAgentView', () => {
    let snapshot: WorkViewSnapshot;
    beforeAll(() => { snapshot = readSqliteSnapshot(); });

    it('closes a request whose recorded dropped status has padding', () => {
      const dropped = snapshot.humanRequests.find((request) => request.original.text === 'Remove the obsolete migration')!;
      expect(dropped.items[0].status).toBe(' dropped ');
      expectClosed(viewerRequest(snapshot, dropped.id, NOW));
    });

    it('marks tasks with padded done and completed statuses as done', () => {
      const checklist = snapshot.humanRequests.find((request) => request.original.text === 'Ship release checklist')!;
      const statuses = checklist.items.map((item) => item.status);
      expect(statuses).toContain(' done ');
      expect(statuses).toContain(' completed ');
      const { request: checklistModel, detail: checklistDetail } = viewerRequest(snapshot, checklist.id, NOW);
      expect(checklistModel.state).toBe('working');
      expect(checklistModel.closed).toBeUndefined();
      expect(checklistDetail.workstreams).toHaveLength(1);
      expect(checklistDetail.workstreams[0].tasks).toEqual([
        { name: 'Verify checksums', done: true },
        { name: 'Tag build', done: true },
        { name: 'Write release notes', done: false },
      ]);
      expect(openTasksFirst(checklistDetail.workstreams[0].tasks).map((task) => task.name)).toEqual([
        'Write release notes',
        'Verify checksums',
        'Tag build',
      ]);
    });
  });
});

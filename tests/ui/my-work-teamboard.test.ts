import { describe, expect, it } from 'bun:test';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createLocalSource } from '../../src/ui/my-work/src/live/local-source.ts';
import { sampleSource } from '../../src/ui/my-work/src/live/sample-source.ts';
import { toTeamBoardSnapshot } from '../../src/ui/my-work/src/live/to-work-model.ts';
import type { TeamBoardSnapshot, WorkModel } from '../../src/ui/my-work/src/live/work-data-source.ts';
import type { WorkViewOverview } from '../../src/ui/my-work/src/live/work-view-overview.ts';
import type { WorkViewSnapshot } from '../../src/ui/my-work/src/live/work-view-api-types.ts';

const SAMPLE = await sampleSource.loadWorkModel();
const FP = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

const sourceHealth = {
  kind: 'claude-mem-recorded-agent-activity',
  mode: 'read-only-sqlite',
  connected: true,
  pollIntervalMs: 1000,
  lastCheckedAt: new Date().toISOString(),
  lastUpdatedAt: null,
  error: null,
  stale: false,
};

function makeOverview(fingerprint = FP, titleSuffix = 'A'): WorkViewOverview {
  const { connection: _c, teamBoard: _tb, ...model } = SAMPLE;
  return {
    version: 1,
    revision: fingerprint,
    generatedAt: new Date().toISOString(),
    source: sourceHealth,
    model: {
      ...model,
      sourceKind: 'local',
      people: ['You'],
      requests: [{
        ...model.requests[0],
        id: `req-${titleSuffix}`,
        askedBy: 'You',
        title: `Local request ${titleSuffix}`,
        detailLoaded: false,
        detailRevision: fingerprint,
        contentFingerprint: fingerprint,
        granular: [],
        conversations: [],
        prompts: [],
        workstreams: [],
        story: [],
        evidence: [],
      }],
    },
  };
}

function makeSnapshot(fingerprint = FP): WorkViewSnapshot {
  const value: WorkViewSnapshot = JSON.parse(
    readFileSync(resolve(import.meta.dir, '../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'),
  );
  value.humanRequests = [{ ...value.humanRequests[0], id: 'snap-1', contentFingerprint: fingerprint }];
  return value;
}

class FakeStream {
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  handlers = new Map<string, (event: { data: string }) => void>();
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    this.handlers.set(type, listener);
  }
  emit(type: string, value: unknown) {
    this.handlers.get(type)?.({ data: JSON.stringify(value) });
  }
  close() {
    this.readyState = 2;
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const waitFor = async (predicate: () => boolean, timeoutMs = 1500) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  }
};

// Compile TeamBoard with React SSR (same pattern as rules-empty-state.test.ts)
const compiledTeamBoard = buildSync({
  stdin: {
    resolveDir: resolve(import.meta.dir, '../../src/ui/my-work'),
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { TooltipProvider } from './src/components/ui/tooltip';
      import { TeamBoard } from './src/pages/requests';
      import { useStore } from './src/store';
      export function renderBoard(model) {
        const initial = useStore.getInitialState();
        initial.work.load = { state: 'loaded', model };
        initial.work.connection = model.connection;
        useStore.getState().receiveWorkModel(model);
        return renderToStaticMarkup(
          <TooltipProvider>
            <TeamBoard requests={model.requests} grouped={false} onOpen={() => {}} />
          </TooltipProvider>,
        );
      }
    `,
  },
  tsconfig: resolve(import.meta.dir, '../../src/ui/my-work/tsconfig.app.json'),
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  loader: { '.webp': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;

function loadTeamBoardRenderer(): (model: WorkModel) => string {
  const mod = { exports: {} as { renderBoard: (model: WorkModel) => string } };
  const hadWindow = 'window' in globalThis;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    location: { search: '', href: 'http://localhost/', hostname: 'localhost' },
    history: { replaceState() {}, pushState() {} },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
  };
  try {
    new Function('module', 'exports', 'require', compiledTeamBoard)(mod, mod.exports, createRequire(import.meta.url));
  } finally {
    if (hadWindow) (globalThis as any).window = prevWindow;
    else delete (globalThis as any).window;
  }
  return mod.exports.renderBoard;
}

const renderBoard = loadTeamBoardRenderer();

describe('my-work TeamBoard parity', () => {
  it('maps raw /api/teambrain/board lists and findings into TeamBoardSnapshot columns', () => {
    const mapped = toTeamBoardSnapshot(
      { id: 'team-1', name: 'Acme Eng' },
      {
        lists: [
          {
            user_id: 'u-alice',
            display_name: 'Alice',
            project: 'acme/web',
            name: 'Checkout flow',
            closed: false,
            last_written_at: '2026-12-24T12:00:00Z',
            tasks: [
              { name: 'Update Stripe webhook', status: 'in_progress', updated_at: '2026-12-24T12:01:00Z', finding_ids: [7] },
            ],
          },
          {
            user_id: 'u-alice',
            display_name: 'Alice',
            project: 'acme/api',
            name: 'Old PR cleanup',
            closed: true,
            last_written_at: '2026-12-23T12:00:00Z',
            tasks: [],
          },
        ],
        findings: [
          { id: 7, type: 'collision', title: 'Overlapping webhook edit', subtitle: 'Alice and Bob', member_ids: ['u-alice', 'u-bob'] },
        ],
      },
    );

    expect(mapped.teamId).toBe('team-1');
    expect(mapped.teamName).toBe('Acme Eng');
    expect(mapped.columns).toHaveLength(1);
    expect(mapped.columns[0].displayName).toBe('Alice');
    expect(mapped.columns[0].lists).toHaveLength(2);
    expect(mapped.columns[0].lists[0].tasks[0]).toEqual({
      name: 'Update Stripe webhook',
      status: 'in_progress',
      updatedAt: '2026-12-24T12:01:00Z',
      collisionTitle: 'Overlapping webhook edit',
    });
    expect(mapped.findings).toEqual([
      { id: 7, type: 'collision', title: 'Overlapping webhook edit', subtitle: 'Alice and Bob', memberIds: ['u-alice', 'u-bob'] },
    ]);
  });

  it('merges /api/teambrain/board in local mode, preserves across SSE overview/snapshot frames, and detects remote task updates', async () => {
    const streams: FakeStream[] = [];
    let taskTitle = 'Implement TeamBoard';
    const calls: string[] = [];

    const local = createLocalSource({
      hostname: 'localhost',
      bootstrapTimeoutMs: 50,
      teamBoardOptions: { enabled: true, timeoutMs: 500, pollIntervalMs: 25 },
      fetchImpl: async (input) => {
        const url = String(input);
        calls.push(url);
        if (url === '/api/work-view/overview') return json(makeOverview());
        if (url === '/api/teambrain/status') {
          return json({
            configured: true,
            selectedTeamId: '11111111-1111-4111-8111-111111111111',
            teams: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Acme Eng' }],
          });
        }
        if (url.startsWith('/api/teambrain/board')) {
          return json({
            lists: [
              {
                user_id: 'u-priya',
                display_name: 'Priya',
                project: 'acme/web',
                name: 'Team parity',
                closed: false,
                state: [],
                state_updated_at: null,
                last_written_at: '2026-12-24T12:00:00Z',
                closed_task_count: 0,
                tasks: [
                  { name: taskTitle, status: 'doing', details: [], updated_at: '2026-12-24T12:05:00Z', latest_feed_id: 1, finding_ids: [11] },
                ],
              },
            ],
            findings: [
              { id: 11, type: 'collision', title: 'Shared file conflict', subtitle: 'requests.tsx', narrative: null, member_ids: ['u-priya'], created_at: '2026-12-24T12:05:00Z' },
            ],
          });
        }
        return json({}, 404);
      },
      eventSourceFactory: () => {
        const stream = new FakeStream();
        streams.push(stream);
        return stream as unknown as EventSource;
      },
    });

    const delivered: WorkModel[] = [];
    const stop = local.subscribeToLiveUpdates((model) => delivered.push(model), () => {});
    try {
      await local.loadWorkModel();
      streams[0].emit('work-view-overview', makeOverview(FP, 'One'));
      await waitFor(() => delivered.some((m) => (m.teamBoard?.columns.length ?? 0) > 0));

      const withBoard = delivered.at(-1)!;
      expect(withBoard.teamBoard?.teamName).toBe('Acme Eng');
      expect(withBoard.teamBoard?.columns[0].displayName).toBe('Priya');
      expect(withBoard.teamBoard?.columns[0].lists[0].tasks[0].name).toBe('Implement TeamBoard');

      // Subsequent SSE overview frame must preserve latestTeamBoard.
      streams[0].emit('work-view-overview', makeOverview(FP_B, 'Two'));
      expect(delivered.at(-1)?.requests[0].title).toBe('Local request Two');
      expect(delivered.at(-1)?.teamBoard?.columns[0].displayName).toBe('Priya');

      // Subsequent SSE legacy snapshot frame must preserve latestTeamBoard.
      streams[0].emit('work-view', makeSnapshot(FP));
      expect(delivered.at(-1)?.teamBoard?.columns[0].displayName).toBe('Priya');

      // Changing only remote teammate task must NOT be dropped by modelSignature deduplication.
      const deliveriesBeforeRemoteUpdate = delivered.length;
      taskTitle = 'Ship TeamBoard parity';
      await waitFor(() => delivered.length > deliveriesBeforeRemoteUpdate && delivered.at(-1)?.teamBoard?.columns[0].lists[0].tasks[0].name === 'Ship TeamBoard parity');
      expect(calls.some((u) => u.startsWith('/api/teambrain/board?team_id='))).toBe(true);
    } finally {
      stop();
    }
  });

  it('stays non-blocking and preserves solo mode when unconfigured or TeamBrain times out', async () => {
    const localUnconfigured = createLocalSource({
      hostname: 'localhost',
      teamBoardOptions: { enabled: true, timeoutMs: 30, pollIntervalMs: 0 },
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === '/api/work-view/overview') return json(makeOverview());
        if (url === '/api/teambrain/status') return json({ configured: false, teams: [] });
        throw new Error(`Unexpected request: ${url}`);
      },
      eventSourceFactory: () => new FakeStream() as unknown as EventSource,
    });
    const unconfiguredModel = await localUnconfigured.loadWorkModel();
    expect(unconfiguredModel.teamBoard).toBeUndefined();
    expect(unconfiguredModel.sourceHealth.connected).toBe(true);

    const localSlowTeamBrain = createLocalSource({
      hostname: 'localhost',
      teamBoardOptions: { enabled: true, timeoutMs: 20, pollIntervalMs: 0 },
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url === '/api/work-view/overview') return json(makeOverview());
        if (url === '/api/teambrain/status') {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        return json({}, 404);
      },
      eventSourceFactory: () => new FakeStream() as unknown as EventSource,
    });
    const start = Date.now();
    const slowModel = await localSlowTeamBrain.loadWorkModel();
    expect(Date.now() - start).toBeLessThan(1000);
    expect(slowModel.sourceHealth.connected).toBe(true);
    expect(slowModel.teamBoard).toBeUndefined();
  });

  it('renders solo placeholders when unconfigured and real teammate columns + collision alerts when joined', () => {
    const soloModel: WorkModel = {
      ...SAMPLE,
      sourceKind: 'local',
      people: ['You'],
      requests: [{ ...SAMPLE.requests[0], askedBy: 'You' }],
    };
    const soloHtml = renderBoard(soloModel);
    expect(soloHtml).toContain('You are the only person here.');
    expect(soloHtml).toContain('data-team-place=""');
    expect(soloHtml).toContain('data-team-column="You"');

    const teamBoard: TeamBoardSnapshot = {
      teamId: 'team-1',
      teamName: 'Acme Eng',
      columns: [
        {
          userId: 'u-priya',
          displayName: 'Priya',
          lists: [
            {
              project: 'acme/web',
              name: 'Pricing refactor',
              closed: false,
              lastWrittenAt: '2026-12-24T12:00:00Z',
              tasks: [{ name: 'Refactor pricing card', status: 'doing', updatedAt: '2026-12-24T12:05:00Z', collisionTitle: 'Shared file conflict' }],
            },
          ],
        },
        {
          userId: 'u-alex',
          displayName: 'Alex',
          lists: [
            {
              project: 'acme/api',
              name: 'Auth hardening',
              closed: true,
              lastWrittenAt: '2026-12-23T12:00:00Z',
              tasks: [{ name: 'Rotate JWT key', status: 'done', updatedAt: '2026-12-23T12:05:00Z' }],
            },
          ],
        },
      ],
      findings: [
        { id: 11, type: 'collision', title: 'Shared file conflict', subtitle: 'requests.tsx', memberIds: ['u-priya'] },
      ],
    };
    const teamHtml = renderBoard({ ...soloModel, teamBoard });
    expect(teamHtml).not.toContain('You are the only person here.');
    expect(teamHtml).not.toContain('data-team-place');
    expect(teamHtml).toContain('data-team-column="You"');
    expect(teamHtml).toContain('data-team-column="Priya"');
    expect(teamHtml).toContain('data-team-column="Alex"');
    expect(teamHtml).toContain('acme/web');
    expect(teamHtml).toContain('Refactor pricing card');
    expect(teamHtml).toContain('Shared file conflict');
    expect(teamHtml).toContain('data-team-findings=""');
  });

  it('words a task list status as a state, not as the "Open" menu action', () => {
    const list = { project: 'acme/web', lastWrittenAt: '2026-12-24T12:00:00Z', tasks: [] };
    const model: WorkModel = {
      ...SAMPLE,
      sourceKind: 'local',
      people: ['You'],
      requests: [],
      teamBoard: {
        teamId: 'team-1',
        teamName: 'Acme Eng',
        columns: [{ userId: 'u-priya', displayName: 'Priya', lists: [{ ...list, name: 'Pricing', closed: false }, { ...list, name: 'Auth', closed: true }] }],
        findings: [],
      },
    };
    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = { localStorage: { getItem: () => 'tr' } };
    try {
      const statuses = [...renderBoard(model).matchAll(/data-team-list-status=""[^>]*>([^<]*)</g)].map((match) => match[1]);
      expect(statuses).toEqual(['Hâlâ açık', 'Kapalı']);
    } finally {
      if (hadWindow) (globalThis as any).window = prevWindow;
      else delete (globalThis as any).window;
    }
  });

  it('paginates teammate columns when more than 12 columns are present', () => {
    const columns: TeamBoardSnapshot['columns'] = Array.from({ length: 14 }, (_, idx) => ({
      userId: `u-${idx + 1}`,
      displayName: `Teammate ${idx + 1}`,
      lists: [],
    }));
    const html = renderBoard({
      ...SAMPLE,
      sourceKind: 'local',
      people: ['You'],
      requests: [{ ...SAMPLE.requests[0], askedBy: 'You' }],
      teamBoard: { teamId: 'team-1', teamName: 'Big Team', columns, findings: [] },
    });
    expect(html).toContain('data-team-column="Teammate 1"');
    expect(html).toContain('data-team-column="Teammate 12"');
    expect(html).not.toContain('data-team-column="Teammate 13"');
    expect(html).toContain('data-team-pagination=""');
    expect(html).toContain('Page 1 of 2');
  });
});

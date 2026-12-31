import { permitsHistoricalSource, ruleSchema, type SavedRule } from '../../src/shared/team-guardrails.js';
/**
 * A stand-in for the TeamBrain server contract the client is built to:
 * the installer pairing (POST /api/installer/oauth/start, POST /api/pro/trial/poll),
 * the TeamBrain API (cli/status, cli/membership, cli/leave, cli/backfill, brief, search), and
 * the local worker endpoints `teambrain join` talks to (health, admin restart,
 * sync status, projects). One Bun.serve on an ephemeral loopback port serves
 * all of it, records every request, and checks the sync bearer on TeamBrain calls.
 */

export const MOCK_PAIRING_ID = 'a'.repeat(32);
export const MOCK_PAIRING_SECRET = 'b'.repeat(48);
export const MOCK_USER_CODE = 'ABCD-2345';
export const MOCK_INVITE_TOKEN = 'tb_inviteTokenFixture_0123456789';
export const MOCK_SEAT_USER_ID = 'user_seat_1';
export const MOCK_SEAT_SETUP_TOKEN = 'SEAT_SETUP_TOKEN_MUST_NOT_LEAK';
export const MOCK_HUB_URL = 'https://sync.example.test';
export const MOCK_TEAM = { id: 'team_1', name: 'Acme Eng' };

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  authorization: string | null;
  /** The local API token header (#5141) the request carried. */
  localApiToken: string | null;
  teamViewer?: boolean;
  userId: string | null;
  body: unknown;
}

export interface MockReply {
  /** Override just the next response, then resume normal replies. */
  once?: MockReply;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Send this text as the body instead of JSON. */
  raw?: string;
  /** Hold the answer this long (a server that stalls). */
  delayMs?: number;
}

export interface TeamBrainMockState {
  /** The poll's ready body; defaults to a seat holder's (no memory_* fields). */
  readyBody: Record<string, unknown>;
  oauthStart: MockReply | null;
  /** Replaces the poll's ready answer (e.g. a 410 join_failed). */
  poll: MockReply | null;
  /** Replaces the cli/status answer (e.g. a 500). */
  status: MockReply | null;
  /** Replaces the worker's /api/health answer. */
  health: MockReply | null;
  /** Replaces the worker's POST /api/admin/restart answer; the worker then does not restart. */
  restart: MockReply | null;
  /** The worker's GET /api/setup/state answer; null answers 404 (no such route). */
  setupState: MockReply | null;
  /** When set, worker routes other than GET /api/health need this local API token (#5141), as the real guard does. */
  localApiToken: string | null;
  teams: Array<Record<string, unknown>>;
  brief: MockReply;
  rejectedTeamId?: string;
  search: MockReply;
  /** The open access requests (GET cli/requests), and the answer to a POST there. */
  accessRequests: MockReply;
  accessRequestSave: MockReply;
  board: MockReply;
  memories: MockReply;
  membership: MockReply;
  leave: MockReply;
  backfill: MockReply;
  history: Array<{ id: string; environment: string | null; repository: string | null }>;
  copied: Set<string>;
  projects: string[];
  workerPid: number;
  /** The worker's GET and POST /api/teambrain/sharing; null answers 404 (a worker without the route). */
  sharing: MockReply | null;
  /** Replaces the answer to the POST. */
  sharingSave: MockReply | null;
  syncConfigured: boolean;
  /** What /api/sync/status reports after a restart. */
  syncConfiguredAfterRestart: boolean;
  /** Replaces the worker's /api/sync/status answer (e.g. a backlog or an HTTP failure). */
  syncStatus: MockReply | null;
  /** The bearer and user id TeamBrain calls must carry. */
  expectedToken: string;
  expectedUserId: string;
}

export interface TeamBrainMock {
  origin: string;
  port: number;
  state: TeamBrainMockState;
  requests: RecordedRequest[];
  requestsTo(path: string): RecordedRequest[];
  stop(): Promise<void>;
}

export function seatReadyBody(origin: string): Record<string, unknown> {
  return {
    status: 'ready',
    user_id: MOCK_SEAT_USER_ID,
    setup_token: MOCK_SEAT_SETUP_TOKEN,
    hub_url: MOCK_HUB_URL,
    plan: 'teambrain_seat',
    team: MOCK_TEAM,
    teambrain_url: origin,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function reply(answer: MockReply, fallback: unknown): Promise<Response> {
  if (answer.once) {
    const first = answer.once;
    delete answer.once;
    return reply(first, fallback);
  }
  if (answer.delayMs) await new Promise(resolve => setTimeout(resolve, answer.delayMs));
  const response = answer.raw !== undefined ? new Response(answer.raw, { status: answer.status ?? 200 })
    : json(answer.body ?? fallback, answer.status ?? 200);
  for (const [key, value] of Object.entries(answer.headers ?? {})) response.headers.set(key, value);
  return response;
}

export async function startTeamBrainMock(overrides: Partial<TeamBrainMockState> = {}): Promise<TeamBrainMock> {
  const requests: RecordedRequest[] = [];
  const state = {} as TeamBrainMockState;

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const text = await request.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
      const recorded: RecordedRequest = {
        method: request.method,
        path: url.pathname,
        query: url.searchParams,
        authorization: request.headers.get('authorization'),
        localApiToken: request.headers.get('x-claude-mem-token'),
        ...(request.headers.has('x-cmem-team-viewer') ? { teamViewer: true } : {}),
        userId: request.headers.get('x-user-id'),
        body,
      };
      requests.push(recorded);
      const route = `${request.method} ${url.pathname}`;

      if (route === 'POST /api/installer/oauth/start') {
        if (state.oauthStart) return reply(state.oauthStart, {});
        const origin = `http://127.0.0.1:${server.port}`;
        return json({
          pairing_id: MOCK_PAIRING_ID,
          secret: MOCK_PAIRING_SECRET,
          user_code: MOCK_USER_CODE,
          authorization_url: `${origin}/login?next=${encodeURIComponent(`/api/pro/trial/claim?pairing=${MOCK_PAIRING_ID}&login_only=1`)}`,
          checkout_url: `${origin}/api/pro/trial/claim?pairing=${MOCK_PAIRING_ID}&trial=7`,
          poll_interval: 1,
          expires_in: 60,
        });
      }
      if (route === 'POST /api/pro/trial/poll') return state.poll ? reply(state.poll, {}) : json(state.readyBody);

      if (url.pathname === '/api/teambrain/sharing') {
        const sharing = request.method === 'POST' && state.sharing ? state.sharingSave ?? state.sharing : state.sharing;
        return sharing ? reply(sharing, {}) : json({ error: 'Not found' }, 404);
      }
      if (url.pathname.startsWith('/api/teambrain/')) {
        if (recorded.authorization !== `Bearer ${state.expectedToken}` || recorded.userId !== state.expectedUserId) {
          return json({ error: 'unauthorized' }, 401);
        }
        if (route === 'GET /api/teambrain/cli/status') return state.status ? reply(state.status, {}) : json({ teams: state.teams });
        if (route === 'GET /api/teambrain/cli/memories') return reply(state.memories, { scopes: [], memories: [], next: null });
        if (route === 'GET /api/teambrain/cli/board') return reply(state.board, { lists: [], findings: [] });
        if (route === 'POST /api/teambrain/cli/membership') return reply(state.membership, { ok: true });
        if (route === 'POST /api/teambrain/cli/leave') {
          const leftTeamId = (body as { team_id?: unknown } | null)?.team_id;
          if (!state.leave.status) state.teams = state.teams.filter(team => team.id !== leftTeamId);
          return reply(state.leave, { ok: true });
        }
        if (route.startsWith('POST /api/teambrain/cli/guardrails')) {
          const input = body as { team_id: string; expected_revision: number; rule?: unknown };
          const seat = state.teams.find(t => t.id === input.team_id);
          if (!seat) return json({ code: 'not_a_member' }, 403);
          const current = seat.guardrails as SavedRule | null;
          if (route === 'POST /api/teambrain/cli/guardrails') {
            const rule = ruleSchema.safeParse(input.rule);
            if (!rule.success || (current?.revision ?? 0) !== input.expected_revision) return json({}, 409);
            seat.guardrails = { revision: input.expected_revision + 1, since: Date.now(), rule: rule.data };
            return json({ ok: true, team_id: seat.id, guardrails: seat.guardrails });
          }
          if (state.backfill.status || state.backfill.body || state.backfill.delayMs) return reply(state.backfill, {});
          if (!seat.broadcasting || !current || current.revision !== input.expected_revision) return json({}, 409);
          const before = state.copied.size;
          for (const row of state.history) {
            if (permitsHistoricalSource(current, input.expected_revision, row)) state.copied.add(row.id);
          }
          return reply(state.backfill, {
            ok: true,
            run_id: 1, team_id: seat.id, applied_revision: current.revision,
            copied: state.copied.size - before,
            truncated: false,
            since: '2026-11-01T00:00:00.000Z',
            until: '2026-12-01T00:00:00.000Z',
          });
        }
        if (route === 'GET /api/teambrain/brief') {
          if (state.rejectedTeamId && url.searchParams.get('team_id') === state.rejectedTeamId) {
            return json({ error: 'not_a_member' }, 404);
          }
          return reply(state.brief, { team: MOCK_TEAM, text: `Brief for ${url.searchParams.get('project')}` });
        }
        if (route === 'GET /api/teambrain/cli/requests') return reply(state.accessRequests, { requests: [] });
        if (route === 'POST /api/teambrain/cli/requests') return reply(state.accessRequestSave, { ok: true, raised: true, for_you: true });
        if (route === 'POST /api/teambrain/search') return reply(state.search, { results: [], text: '' });
      }

      if (route === 'GET /api/health') return state.health ? reply(state.health, {}) : json({ status: 'ok', pid: state.workerPid });
      if (state.localApiToken && !url.pathname.startsWith('/api/teambrain/') && !url.pathname.startsWith('/api/pro/')
        && !url.pathname.startsWith('/api/installer/') && recorded.localApiToken !== state.localApiToken) {
        return json({ error: 'Unauthorized', message: 'Missing or invalid local API token' }, 401);
      }
      if (route === 'GET /api/setup/state' && state.setupState) return reply(state.setupState, {});
      if (route === 'POST /api/admin/restart' && state.restart) return reply(state.restart, {});
      if (route === 'POST /api/admin/restart') {
        state.workerPid += 1;
        state.syncConfigured = state.syncConfiguredAfterRestart;
        return json({ status: 'restarting' });
      }
      if (route === 'POST /api/sync/setup/verify') {
        const expected = (body as { expectedAccount?: unknown } | null)?.expectedAccount;
        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (typeof expected !== 'string' || !uuidPattern.test(expected)) {
          return json({ error: 'The approved Cloud Sync account ID is required.' }, 400);
        }
        if (state.syncStatus) return reply(state.syncStatus, {});
        if (!state.syncConfigured) return json({ configured: false });
        if (expected !== state.expectedUserId) {
          return json({ error: 'The active connection does not match this account.' }, 409);
        }
        return json({ configured: true, hub: { reachable: true } });
      }
      if (route === 'GET /api/sync/status') {
        if (state.syncStatus) return reply(state.syncStatus, {});
        return json(state.syncConfigured
          ? {
            configured: true,
            pending: { observations: 0, summaries: 0, prompts: 0, workState: 0, mutations: 0, tombstones: 0 },
            lastFlushAt: null,
            health: { state: 'ok', message: null },
            hub: { reachable: true, error: null },
            // The worker always adds the composed state (ViewerSyncService.statusWithProbe).
            sync: {
              configured: true,
              state: 'current',
              message: 'Shared records are current with the last confirmed cloud check.',
              upload: { pending: 0, lastSuccessAt: null, error: null },
            },
          }
          : { configured: false });
      }
      if (route === 'GET /api/projects') return json({ projects: state.projects, sources: [], projectsBySource: {} });

      return json({ error: `no mock for ${route}` }, 404);
    },
  });

  const origin = `http://127.0.0.1:${server.port}`;
  Object.assign(state, {
    readyBody: seatReadyBody(origin),
    oauthStart: null,
    poll: null,
    status: null,
    health: null,
    restart: null,
    setupState: null,
    localApiToken: null,
    teams: [{ ...MOCK_TEAM, role: 'member', broadcasting: false, projects: null, seats_used: 2, seat_limit: 5 }],
    brief: {},
    search: {},
    accessRequests: {},
    accessRequestSave: {},
    board: {},
    memories: {},
    membership: {},
    leave: {},
    backfill: {}, history: [], copied: new Set<string>(),
    projects: ['proj-a', 'proj-b'],
    workerPid: 100,
    sharing: null,
    sharingSave: null,
    syncConfigured: false,
    syncConfiguredAfterRestart: true,
    syncStatus: null,
    expectedToken: MOCK_SEAT_SETUP_TOKEN,
    expectedUserId: MOCK_SEAT_USER_ID,
    ...overrides,
  } satisfies TeamBrainMockState);

  return {
    origin,
    port: server.port,
    state,
    requests,
    requestsTo: (path: string) => requests.filter(request => request.path === path),
    stop: async () => {
      server.stop(true);
    },
  };
}

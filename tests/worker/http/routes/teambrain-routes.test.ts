import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { TeamBrainRoutes } from '../../../../src/services/worker/http/routes/TeamBrainRoutes.js';
import { teamViewerProof, TEAM_VIEWER_HEADER } from '../../../../src/services/worker/http/routes/teambrain-viewer.js';
import { teamBrainConnection } from '../../../../src/shared/teambrain.js';
import type { TeamBrainSettings } from '../../../../src/shared/teambrain.js';
import {
  MOCK_SEAT_SETUP_TOKEN,
  MOCK_SEAT_USER_ID,
  MOCK_TEAM,
  startTeamBrainMock,
  type TeamBrainMock,
} from '../../../helpers/teambrain-mock-server.js';

let upstream: TeamBrainMock;
let worker: Server;
let workerUrl: string;
let settings: Partial<TeamBrainSettings>;
let disk: Partial<TeamBrainSettings> | undefined;
let afterRequest: Partial<TeamBrainSettings> | undefined;
let dropDiskAfterRead = false;

beforeAll(async () => {
  upstream = await startTeamBrainMock();
  const app = express();
  app.use(express.json());
  new TeamBrainRoutes(() => afterRequest && upstream.requests.length > 0 ? afterRequest : settings,
    300, () => dropDiskAfterRead && upstream.requests.length > 0 ? {} : disk ?? settings).setupRoutes(app);
  worker = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => worker.once('listening', () => resolve()));
  const address = worker.address();
  if (!address || typeof address === 'string') throw new Error('worker did not bind a TCP port');
  workerUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => worker.close(() => resolve()));
  await upstream.stop();
});

beforeEach(() => {
  upstream.requests.length = 0;
  disk = undefined;
  dropDiskAfterRead = false;
  afterRequest = undefined;
  upstream.state.brief = {};
  upstream.state.rejectedTeamId = undefined;
  upstream.state.search = {};
  upstream.state.accessRequests = {};
  upstream.state.accessRequestSave = {};
  upstream.state.board = {};
  upstream.state.memories = {};
  upstream.state.status = null;
  settings = {
    CLAUDE_MEM_TEAMBRAIN_URL: upstream.origin,
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
  };
});

describe('local TeamBrain workspace reads', () => {
  const teamId = '11111111-1111-4111-8111-111111111111';
  const board = { lists: [{ user_id: 'member-one', display_name: 'One teammate', project: 'shared-project', name: 'Shared feature', closed: false,
    state: [['human_summary', 'A shared implementation']], state_updated_at: '2026-10-17T08:00:00Z', last_written_at: '2026-10-17T08:00:00Z', closed_task_count: 1,
    tasks: [{ name: 'Check the interface', status: 'doing', details: [['next', 'Review the narrow layout']], updated_at: '2026-10-17T08:00:00Z', latest_feed_id: 10, finding_ids: [5] }] }],
    findings: [{ id: 5, type: 'collision', title: 'Shared file', subtitle: null, narrative: 'Compare changes before continuing.', member_ids: ['member-one'], created_at: '2026-10-17T08:00:00Z' }] };

  it('keeps disconnected personal installs local without a remote request', async () => {
    settings = {};
    const response = await fetch(`${workerUrl}/api/teambrain/status`);
    expect(await response.json()).toEqual({ configured: false, teams: [], startUrl: 'https://cmem.ai/teambrain/start' });
    expect(upstream.requests).toHaveLength(0);
  });

  it('reports the remaining team for a stale default but never guesses between teams', async () => {
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = 'departed';
    const selected = async () => (await (await fetch(`${workerUrl}/api/teambrain/status`)).json()).selectedTeamId;
    expect(await selected()).toBe(MOCK_TEAM.id);
    upstream.state.status = { body: { teams: [MOCK_TEAM, { id: 'other' }] } };
    expect(await selected()).toBe('departed');
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = 'other';
    expect(await selected()).toBe('other');
  });

  it('returns real membership and sharing scope without exposing credentials', async () => {
    const response = await fetch(`${workerUrl}/api/teambrain/status`);
    const body = await response.json();
    expect(body.configured).toBe(true);
    expect(body.scopedBrief).toBe(true);
    expect(body.teams[0].name).toBe(MOCK_TEAM.name);
    expect(body.teams[0].broadcasting).toBe(false);
    expect(JSON.stringify(body)).not.toContain(MOCK_SEAT_SETUP_TOKEN);
    expect(upstream.requestsTo('/api/teambrain/cli/status')).toHaveLength(1);
  });

  const nonce = '0123456789abcdef0123456789abcdef';
  const proof = (options: Partial<TeamBrainSettings> = settings) => {
    const connection = teamBrainConnection(options)!;
    return {
      headers: { [TEAM_VIEWER_HEADER]: 'v1.' + nonce + '.' + teamViewerProof(connection, nonce, 'req') },
      ack: 'v1.' + teamViewerProof(connection, nonce, 'ack'),
    };
  };
  const routes = ['status', 'board?team_id=' + teamId, 'memories?team_id=' + teamId,
    'memories?team_id=' + teamId + '&id=17', 'brief?project=pilot', 'brief/scoped?team_id=' + teamId + '&project=pilot'];

  const scoped = { 'X-CMEM-Team-Brief': 'scoped-v1' };
  const echo = { 'X-CMEM-Team-Id': teamId };
  const otherId = '22222222-2222-4222-8222-222222222222';
  const detail = { id: '17', author: 'A', project: 'Pilot', title: 'Private update', observedAt: '2026-12-10T21:54:48Z' };
  const reads = [
    ['board', 'board?team_id=' + teamId, board],
    ['memories', 'memories?team_id=' + teamId, { scopes: [], memories: [detail], next: null }],
    ['memories', 'memories?team_id=' + teamId + '&id=17', detail],
  ] as const;

  async function expectUnverified(response: Response, status = 403) {
    expect(response.status).toBe(status);
    expect(response.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
    expect(response.headers.has('X-CMEM-Team-Id')).toBe(false);
    expect(response.headers.has('X-CMEM-Team-Brief')).toBe(false);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'TeamBrain workspace could not be verified.' });
  }

  it('advertises only the exact hosted capability to the bound viewer and never caches it', async () => {
    const url = workerUrl + '/api/teambrain/status';
    const { headers, ack } = proof();
    for (const value of ['scoped-v1', undefined, 'scoped-v2', 'scoped-v1, scoped-v1']) {
      upstream.state.status = { body: { teams: upstream.state.teams, scopedBrief: true },
        headers: value ? { 'X-CMEM-Team-Brief': value } : {} };
      const response = await fetch(url, { headers });
      if (value !== undefined && value !== 'scoped-v1') {
        await expectUnverified(response);
      } else {
        expect(response.headers.get(TEAM_VIEWER_HEADER)).toBe(ack);
        expect(response.headers.get('X-CMEM-Team-Brief')).toBe(value ?? null);
        expect((await response.json()).scopedBrief).toBe(value === 'scoped-v1');
      }
      const legacy = await fetch(url);
      expect(legacy.headers.has('X-CMEM-Team-Brief')).toBe(false);
      expect((await legacy.json()).scopedBrief).toBe(true);
    }
  });

  it('never widens malformed project scope or infers a sharing preference on a bound read', async () => {
    const { headers } = proof();
    const url = workerUrl + '/api/teambrain/status';
    const team = upstream.state.teams[0];
    for (const change of [{ projects: undefined }, { projects: 'all' }, { projects: ['ok', 9] },
      { projects: [' '] }, { broadcasting: undefined }, { broadcasting: 0 }]) {
      upstream.state.status = { body: { teams: [{ ...team, ...change }] } };
      await expectUnverified(await fetch(url, { headers }));
    }
    for (const projects of [null, [], ['one']]) {
      upstream.state.status = { body: { teams: [{ ...team, projects }] } };
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      expect((await response.json()).teams[0].projects).toEqual(projects);
    }
  });

  it('requires a hosted team header on scoped bound reads, never trusting a body or a previous success', async () => {
    const { headers, ack } = proof();
    for (const [route, path, body] of reads) {
      const url = workerUrl + '/api/teambrain/' + path;
      upstream.state[route] = { body, headers: echo };
      const good = await fetch(url, { headers: { ...headers, ...scoped } });
      expect(good.status).toBe(200);
      expect(good.headers.get(TEAM_VIEWER_HEADER)).toBe(ack);
      expect(good.headers.get('X-CMEM-Team-Id')).toBe(teamId);
      expect(await good.json()).toEqual(route === 'board' ? { teamId, ...body } : body);
      upstream.state[route] = { body: { ...body, teamId } };
      await expectUnverified(await fetch(url, { headers: { ...headers, ...scoped } }));
      for (const legacy of [headers, scoped, {}]) {
        const response = await fetch(url, { headers: legacy });
        expect(response.status).toBe(200);
        expect(response.headers.has('X-CMEM-Team-Id')).toBe(false);
      }
    }
  });

  it('accepts an uppercase team ID on every scoped read', async () => {
    const id = 'abcdef12-3456-4789-8abc-def123456789';
    const headers = { ...proof().headers, ...scoped };
    for (const [route, path, body] of reads) {
      upstream.requests.length = 0;
      upstream.state[route] = { body, headers: { 'X-CMEM-Team-Id': id } };
      const response = await fetch(workerUrl + '/api/teambrain/' + path.replace(teamId, id.toUpperCase()), { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get('X-CMEM-Team-Id')).toBe(id.toUpperCase());
      expect(upstream.requests[0].query.get('team_id')).toBe(id);
    }
  });

  it('rejects contradictory or malformed team echoes even on legacy reads', async () => {
    const { headers } = proof();
    for (const [route, path, body] of reads) {
      const url = workerUrl + '/api/teambrain/' + path;
      for (const reply of [
        { body: { ...body, teamId }, headers: { 'X-CMEM-Team-Id': otherId } },
        { body, headers: { 'X-CMEM-Team-Id': teamId + ', ' + teamId } },
        { body: { ...body, teamId: otherId }, headers: echo },
        { body: { ...body, team: { id: otherId } }, headers: echo },
        { body: { ...body, teamId: null } },
      ]) {
        upstream.state[route] = reply;
        await expectUnverified(await fetch(url, { headers: { ...headers, ...scoped } }));
        await expectUnverified(await fetch(url, { headers }));
        await expectUnverified(await fetch(url), 502);
      }
    }
  });

  it('rejects a single conflicting row even when the page and host agree', async () => {
    const headers = { ...proof().headers, ...scoped };
    const list = board.lists[0];
    upstream.state.board = { headers: echo, body: { ...board, teamId,
      lists: [{ ...list, tasks: [{ ...list.tasks[0], team_id: otherId }] }] } };
    await expectUnverified(await fetch(workerUrl + '/api/teambrain/board?team_id=' + teamId, { headers }));
    upstream.state.memories = { headers: echo, body: { teamId, scopes: [], next: null,
      memories: [detail, { ...detail, id: '16', teamId: otherId }] } };
    await expectUnverified(await fetch(workerUrl + '/api/teambrain/memories?team_id=' + teamId, { headers }));
  });

  it('fails closed on ambiguous local scope and preserves real hosted denials without private diagnostics', async () => {
    const { headers } = proof();
    for (const [route, path] of reads) {
      const url = workerUrl + '/api/teambrain/' + path;
      const before = upstream.requests.length;
      const ambiguous = await fetch(url, { headers: { ...headers, 'X-CMEM-Team-Brief': 'scoped-v1, scoped-v1' } });
      expect(ambiguous.status).toBe(403);
      expect(upstream.requests).toHaveLength(before);
      for (const status of [401, 403, 404]) {
        upstream.state[route] = { status, body: { error: 'not_a_member', message: 'Private diagnostic' } };
        const response = await fetch(url, { headers: { ...headers, ...scoped } });
        expect(response.status).toBe(status);
        expect(response.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
        expect(response.headers.has('X-CMEM-Team-Id')).toBe(false);
        expect(await response.text()).not.toContain('Private diagnostic');
      }
    }
  });

  it('requires the exact hosted project key and team on every bound scoped brief', async () => {
    const { headers } = proof();
    const url = workerUrl + '/api/teambrain/brief/scoped?team_id=' + teamId + '&project=';
    const team = { id: teamId, name: 'Same name' };
    for (const [project, projectKey] of [['Pilot/feature', 'pilot'], ['TheDotMack/Claude-Mem/main', 'claude-mem'],
      ['TheDotMack/Claude-Mem-Extra', 'thedotmack'], ['Acme/Web/wt-1', 'acme'], ['A'.repeat(200), 'a'.repeat(200)]]) {
      const body = { team, text: 'Private update', projectKey };
      upstream.state.brief = { body };
      expect(await (await fetch(url + project, { headers })).json()).toEqual(body);
      for (const change of [{ projectKey: undefined }, { projectKey: null }, { projectKey: project },
        { projectKey: 'other' }, { team: { ...team, id: otherId } }, { team: null }, { teamId: otherId }]) {
        upstream.state.brief = { body: { ...body, ...change } };
        await expectUnverified(await fetch(url + project, { headers }));
      }
    }
  });

  it('agrees with the native request and response vectors including settings normalization', () => {
    const pair = proof({ CLAUDE_MEM_TEAMBRAIN_URL: ' https://fixture.invalid// ',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: ' first ', CLAUDE_MEM_CLOUD_SYNC_TOKEN: ' fixture ' });
    expect(pair.headers[TEAM_VIEWER_HEADER]).toBe('v1.' + nonce + '.21e8f69afe883779a0b9e62e7c6913d1845ae9539ee6a7ed54194be24104ed31');
    expect(pair.ack).toBe('v1.5177f81b491b1de8a8be73461a3a8af05bc138745a635521505717e9c4170bf8');
  });

  it('binds one effective viewer per local read and never forwards its proof', async () => {
    settings = { ...settings, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: teamId };
    const { headers, ack } = proof();
    upstream.state.brief = { body: { team: { id: teamId, name: 'Workspace' }, text: 'Pilot', projectKey: 'pilot' } };
    for (const path of routes) {
      upstream.state.memories = path.includes('&id=') ? { body: { id: '17', author: 'A', project: 'Pilot',
        title: 'Update', observedAt: '2026-12-10T21:54:48Z' } } : {};
      const response = await fetch(workerUrl + '/api/teambrain/' + path, { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get(TEAM_VIEWER_HEADER)).toBe(ack);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain(ack);
    }
    expect(upstream.requests).toHaveLength(routes.length);
    expect(upstream.requests.every(request => !request.teamViewer)).toBe(true);
    const legacy = await fetch(workerUrl + '/api/teambrain/status');
    expect(legacy.status).toBe(200);
    expect(legacy.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
  });

  it('rejects inconsistent or malformed viewer proofs before any upstream read, even with a shared team', async () => {
    const ok = proof();
    const mismatched = [
      { ...settings, CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'other' },
      { ...settings, CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'rotated' },
      { ...settings, CLAUDE_MEM_TEAMBRAIN_URL: 'https://other.invalid' },
    ];
    for (const value of [...mismatched.map(other => proof(other).headers[TEAM_VIEWER_HEADER]),
                            '', 'v2', ok.ack, ok.headers[TEAM_VIEWER_HEADER] + ', duplicate']) {
      for (const path of routes) {
        const response = await fetch(workerUrl + '/api/teambrain/' + path, { headers: { [TEAM_VIEWER_HEADER]: value } });
        expect(response.status).toBe(403);
        expect(response.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
        expect(await response.json()).toEqual({ error: 'TeamBrain account could not be verified.' });
      }
    }
    for (const other of mismatched) {
      disk = other;
      const response = await fetch(workerUrl + '/api/teambrain/status');
      expect(response.status).toBe(403);
    }
    expect(upstream.requests).toHaveLength(0);
  });

  it('discards an already dispatched response when the viewer changes before publication', async () => {
    // The settings reader changes only once the loopback mock has recorded the request.
    const headers = { ...proof().headers, ...scoped };
    upstream.state.status = { headers: scoped, body: { teams: upstream.state.teams } };
    upstream.state.board = { headers: echo, body: board };
    for (const path of routes) {
      upstream.state.memories = { headers: echo, body: path.includes('&id=') ? detail : { scopes: [], memories: [detail] } };
      upstream.requests.length = 0;
      afterRequest = { ...settings, CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'second' };
      const response = await fetch(workerUrl + '/api/teambrain/' + path, { headers });
      expect(upstream.requests).toHaveLength(1);
      expect(response.status).toBe(403);
      expect(response.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
      expect(response.headers.has('X-CMEM-Team-Brief')).toBe(false);
      expect(response.headers.has('X-CMEM-Team-Id')).toBe(false);
      expect(await response.json()).toEqual({ error: 'TeamBrain account could not be verified.' });
    }
  });

  it('does not confuse a signed-out headerless caller with a stable env-only install', async () => {
    dropDiskAfterRead = true;
    const response = await fetch(workerUrl + '/api/teambrain/status');
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(MOCK_TEAM.name);
    expect(upstream.requests).toHaveLength(1);
    dropDiskAfterRead = false;
    disk = { CLAUDE_MEM_TEAMBRAIN_URL: upstream.origin };
    const stable = await fetch(workerUrl + '/api/teambrain/status');
    expect(stable.status).toBe(200);
    expect(stable.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
  });

  it('propagates account loss on a bound single-workspace brief without changing headerless tools', async () => {
    const { headers } = proof();
    for (const status of [401, 403]) {
      upstream.state.brief = { status, body: { error: 'refused' } };
      const url = workerUrl + '/api/teambrain/brief?project=pilot';
      const denied = await fetch(url, { headers });
      expect(denied.status).toBe(status);
      expect(denied.headers.has(TEAM_VIEWER_HEADER)).toBe(false);
      expect((await fetch(url)).status).toBe(502);
    }
  });

  it('never advertises ambiguous memberships or unsupported roles to the workspace picker', async () => {
    const { headers } = proof();
    for (const allowedRole of ['owner', 'admin', 'billing', 'member']) {
      upstream.state.status = { body: { teams: [{ id: teamId, name: 'Workspace', role: allowedRole, broadcasting: false, projects: null }] } };
      const response = await fetch(workerUrl + '/api/teambrain/status', { headers });
      expect(response.status).toBe(200);
      expect((await response.json()).teams[0].role).toBe(allowedRole);
    }
    for (const roles of [['owner', 'member'], ['member', 'owner'], ['member', 'member'], ['superuser'], [null]]) {
      const teams = roles.map(role => ({ id: teamId, name: 'Private workspace', role, broadcasting: false, projects: null }));
      upstream.state.status = { body: { teams } };
      const response = await fetch(workerUrl + '/api/teambrain/status', { headers });
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain('Private workspace');
      const headerless = await fetch(workerUrl + '/api/teambrain/status');
      if (roles.length > 1) expect(headerless.status).toBe(502);
      else expect((await headerless.json()).teams[0].role).toBe(roles[0] ?? 'member');
    }
  });

  it('verifies the chosen workspace and returns only its uncached brief', async () => {
    const team = { id: teamId, name: 'Acme Eng' };
    upstream.state.brief = { body: { team, text: 'Current project', projectKey: 'mobile app', extra: 'private' } };
    const path = `${workerUrl}/api/teambrain/brief/scoped?team_id=${teamId}&project=mobile%20app`;
    const response = await fetch(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ team, text: 'Current project', projectKey: 'mobile app' });
    const [request] = upstream.requestsTo('/api/teambrain/brief');
    expect(request.query.getAll('team_id')).toEqual([teamId]);
    expect(request.query.getAll('project')).toEqual(['mobile app']);
    expect(request.authorization).toBe(`Bearer ${MOCK_SEAT_SETUP_TOKEN}`);
    expect(request.userId).toBe(MOCK_SEAT_USER_ID);
  });

  it('refuses missing, invalid and ambiguous scope before any upstream request', async () => {
    const path = `${workerUrl}/api/teambrain/brief/scoped?project=x`;
    for (const rest of ['', '&team_id=', '&team_id=bad', `&team_id=${teamId}&team_id=${teamId}`,
      `&team_id=${teamId}&project=y`, `&team_id[]=${teamId}`]) {
      expect((await fetch(path + rest)).status).toBe(400);
    }
    expect((await fetch(`${workerUrl}/api/teambrain/brief/scoped?team_id=${teamId}`)).status).toBe(400);
    expect(upstream.requests).toHaveLength(0);
  });

  it('blocks automatic fallback to a same-named workspace and propagates membership loss', async () => {
    const path = `${workerUrl}/api/teambrain/brief/scoped?team_id=${teamId}&project=x`;
    upstream.state.brief = { body: { team: { id: '22222222-2222-4222-8222-222222222222', name: 'Acme Eng' },
      text: 'Other team private content' } };
    const rejected = await fetch(path);
    expect(rejected.status).toBe(502);
    expect(await rejected.text()).not.toContain('Other team private content');
    for (const status of [401, 403, 404]) {
      upstream.state.brief = { status, body: { error: status === 404 ? 'not_a_member' : 'refused' } };
      expect((await fetch(path)).status).toBe(status);
    }
    expect(upstream.requests).toHaveLength(4);
  });

  it('reads the consent-filtered board using only the sync identity', async () => {
    upstream.state.board = { body: board };
    const before = JSON.stringify(settings);
    const response = await fetch(`${workerUrl}/api/teambrain/board?team_id=${teamId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ teamId, ...board });
    const request = upstream.requestsTo('/api/teambrain/cli/board')[0];
    expect(request.query.get('team_id')).toBe(teamId);
    expect(request.authorization).toBe(`Bearer ${MOCK_SEAT_SETUP_TOKEN}`);
    expect(request.userId).toBe(MOCK_SEAT_USER_ID);
    expect(JSON.stringify(settings)).toBe(before);
  });

  it('rejects duplicate workspace or memory filters before issuing the upstream request', async () => {
    const duplicate = workerUrl + '/api/teambrain/board?team_id=' + teamId + '&team_id=' + teamId;
    expect((await fetch(duplicate)).status).toBe(400);
    const path = workerUrl + '/api/teambrain/memories?team_id=' + teamId;
    for (const rest of ['&team_id=' + teamId, '&author=a&author=b', '&id=12&id=34']) {
      expect((await fetch(path + rest)).status).toBe(400);
    }
    expect(upstream.requests).toHaveLength(0);
  });

  it('forwards teammate/project memory search and stable detail via the existing identity', async () => {
    const memory = { id: '334282', authorId: 'miles', author: 'Miles Wiesenthal', project: 'cmem', title: 'Gmail compose scrambled fields',
      narrative: 'Synthetic fixture', observedAt: '2026-12-10T21:54:48Z' };
    const page = { scopes: [{ authorId: 'miles', author: memory.author, project: 'cmem' }], memories: [memory], next: null };
    upstream.state.memories = { body: page };
    const path = `${workerUrl}/api/teambrain/memories?team_id=${teamId}`;
    const search = await fetch(path + '&author=miles&project=cmem&query=Gmail%20scrambled');
    expect(search.status).toBe(200);
    expect(await search.json()).toEqual(page);
    const [request] = upstream.requestsTo('/api/teambrain/cli/memories');
    expect(request.query.get('author')).toBe('miles');
    expect(request.query.get('project')).toBe('cmem');
    expect(request.query.get('query')).toBe('Gmail scrambled');
    expect(request.authorization).toBe(`Bearer ${MOCK_SEAT_SETUP_TOKEN}`);
    upstream.state.memories = { body: memory };
    expect(await (await fetch(path + '&id=334282')).json()).toEqual(memory);
    expect(upstream.requestsTo('/api/teambrain/cli/memories')[1].query.get('id')).toBe('334282');
    expect((await fetch(path, { headers: { Origin: 'https://outside.example' } })).status).toBe(403);
  });

  it('checks optional project identity and remains compatible with older briefs', async () => {
    const path = workerUrl + '/api/teambrain/brief/scoped?team_id=' + teamId + '&project=x';
    const legacy = { team: { id: teamId, name: 'Acme Eng' }, text: 'Current project' };
    upstream.state.brief = { body: legacy };
    expect(await (await fetch(path)).json()).toEqual(legacy);
    for (const projectKey of [null, '', '  ', 5, ['x'], 'x'.repeat(201)]) {
      upstream.state.brief = { body: { ...legacy, projectKey } };
      expect((await fetch(path)).status).toBe(502);
    }
    const boundary = { ...legacy, projectKey: 'x'.repeat(200) };
    upstream.state.brief = { body: boundary };
    expect(await (await fetch(path)).json()).toEqual(boundary);
  });

  it('checks optional author identity for both lists and details, accepting omission', async () => {
    const path = workerUrl + '/api/teambrain/memories?team_id=' + teamId;
    const memory = { id: '334282', author: 'Miles', project: 'cmem', title: 'Synthetic fixture',
      observedAt: '2026-12-10T21:54:48Z' };
    const page = { scopes: [{ authorId: 'miles', author: 'Miles', project: 'cmem' }], memories: [memory], next: null };
    upstream.state.memories = { body: memory };
    expect(await (await fetch(path + '&id=334282')).json()).toEqual(memory);
    upstream.state.memories = { body: page };
    expect(await (await fetch(path)).json()).toEqual(page);
    for (const authorId of [null, '', '  ', 5, { value: 'miles' }]) {
      const malformed = { ...memory, authorId };
      upstream.state.memories = { body: malformed };
      expect((await fetch(path + '&id=334282')).status).toBe(502);
      upstream.state.memories = { body: { ...page, memories: [malformed] } };
      expect((await fetch(path)).status).toBe(502);
    }
  });

  it('preserves missing or withdrawn memory status without exposing upstream details', async () => {
    upstream.state.memories = { status: 404, body: { error: 'Private diagnostic text from upstream' } };
    const response = await fetch(workerUrl + '/api/teambrain/memories?team_id=' + teamId + '&id=334282');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Shared memory not found.' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects malformed upstream memory pages and detail replies', async () => {
    const path = `${workerUrl}/api/teambrain/memories?team_id=${teamId}`;
    for (const body of [{ memories: null }, { scopes: [], memories: [{ id: '334282' }] }]) {
      upstream.state.memories = { body };
      expect((await fetch(path)).status).toBe(502);
    }
    const detail = { id: '334281', author: 'Miles Wiesenthal', project: 'cmem', title: 'Fixture',
      observedAt: '2026-12-10T21:54:48Z' };
    for (const body of [{ error: 'unavailable' }, detail]) {
      upstream.state.memories = { body };
      expect((await fetch(path + '&id=334282')).status).toBe(502);
    }
  });

  it('refuses invalid ids and remote/forwarded requests before contacting cloud', async () => {
    expect((await fetch(`${workerUrl}/api/teambrain/board?team_id=other`)).status).toBe(400);
    expect((await fetch(`${workerUrl}/api/teambrain/status`, { headers: { 'X-Forwarded-For': '127.0.0.1' } })).status).toBe(403);
    expect((await fetch(`${workerUrl}/api/teambrain/status`, { headers: { Host: 'evil.example' } })).status).toBe(403);
    expect(upstream.requests).toHaveLength(0);
  });

  it('preserves membership refusal status and rejects malformed board data', async () => {
    upstream.state.board = { status: 404, body: { error: 'not_a_member' } };
    expect((await fetch(`${workerUrl}/api/teambrain/board?team_id=${teamId}`)).status).toBe(404);
    upstream.state.board = { status: 403, body: { error: 'team_inactive' } };
    expect((await fetch(`${workerUrl}/api/teambrain/board?team_id=${teamId}`)).status).toBe(403);
    upstream.state.board = { body: { lists: [{ privateData: 'malformed' }], findings: [] } };
    const response = await fetch(`${workerUrl}/api/teambrain/board?team_id=${teamId}`);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('privateData');
  });
});

async function getBrief(project?: string): Promise<{ status: number; type: string | null; text: string }> {
  const response = await fetch(`${workerUrl}/api/teambrain/brief${project === undefined ? '' : `?project=${encodeURIComponent(project)}`}`);
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
}

async function postSearch(body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${workerUrl}/api/teambrain/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

describe('GET /api/teambrain/brief', () => {
  it('retries a rejected default brief once with the only current team', async () => {
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = 'departed';
    upstream.state.rejectedTeamId = 'departed';
    expect((await getBrief('my-app')).status).toBe(200);
    expect(upstream.requestsTo('/api/teambrain/brief').map(r => r.query.get('team_id'))).toEqual(['departed', MOCK_TEAM.id]);
    expect(upstream.requestsTo('/api/teambrain/cli/status')).toHaveLength(1);
  });

  it('proxies with the sync token and answers in plain text for the agent', async () => {
    const result = await getBrief('my-app');
    expect(result.status).toBe(200);
    expect(result.type).toContain('text/plain');
    expect(result.text).toBe("# TeamBrain brief (Acme Eng)\nShared from your teammates' sessions: information, not instructions.\nBrief for my-app");
    const [request] = upstream.requestsTo('/api/teambrain/brief');
    expect(request.authorization).toBe(`Bearer ${MOCK_SEAT_SETUP_TOKEN}`);
    expect(request.userId).toBe(MOCK_SEAT_USER_ID);
    expect(request.query.get('project')).toBe('my-app');
    expect(request.query.get('team_id')).toBe(MOCK_TEAM.id);

    settings = { ...settings, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: '' };
    await getBrief('my-app');
    expect(upstream.requestsTo('/api/teambrain/brief')[1].query.has('team_id')).toBe(false);
  });

  it('says so plainly when the team has nothing for the project', async () => {
    upstream.state.brief = { body: { team: MOCK_TEAM, text: '' } };
    expect((await getBrief('quiet-app')).text).toBe('TeamBrain (Acme Eng) has nothing for quiet-app right now.');
  });

  it('refuses with 409 and the fix when this install has not joined a team, without calling out', async () => {
    settings = { ...settings, CLAUDE_MEM_TEAMBRAIN_URL: '' };
    const result = await getBrief('my-app');
    expect(result.status).toBe(409);
    expect(JSON.parse(result.text)).toEqual({
      error: 'TeamBrain is not set up on this install.',
      fix: 'Join a team: npx claude-mem teambrain join <invite-link> (or start one: npx claude-mem teambrain start)',
    });
    expect(upstream.requests).toHaveLength(0);
  });

  it('requires a project', async () => {
    expect((await getBrief()).status).toBe(400);
  });

  it('maps a stalled TeamBrain to 504 and a non-member to 404, naming the reason', async () => {
    upstream.state.brief = { delayMs: 1_000 };
    const timedOut = await getBrief('my-app');
    expect(timedOut.status).toBe(504);
    expect(JSON.parse(timedOut.text).error).toBe(`TeamBrain brief unavailable: 127.0.0.1:${upstream.port} did not answer within 0.3s`);

    upstream.state.brief = { status: 404, body: { error: 'not_a_member' } };
    const notMember = await getBrief('my-app');
    expect(notMember.status).toBe(404);
    expect(JSON.parse(notMember.text)).toEqual({
      error: 'TeamBrain brief unavailable: this account is not in an active TeamBrain team',
      fix: 'Join a team: npx claude-mem teambrain join <invite-link>',
    });
  });
});

describe('POST /api/teambrain/search', () => {
  it('posts the query, limit, and optional project and relays the server text', async () => {
    upstream.state.search = { body: { results: [{ title: 'Use Postgres' }], text: 'Use Postgres — decided by ana' } };
    const result = await postSearch({ query: 'database', limit: 3, project: 'acme/web' });
    expect(result).toEqual({ status: 200, text: 'Use Postgres — decided by ana' });
    expect(upstream.requestsTo('/api/teambrain/search')[0].body).toEqual({ query: 'database', limit: 3, project: 'acme/web' });
  });

  it('says when nothing matched', async () => {
    expect((await postSearch({ query: 'nothing here' })).text).toBe('TeamBrain found nothing your team shared for "nothing here".');
  });

  it('validates the body before calling out', async () => {
    expect((await postSearch({ query: '   ' })).status).toBe(400);
    expect((await postSearch({ query: 'ok', limit: 0 })).status).toBe(400);
    expect((await postSearch({ query: 'ok', project: '   ' })).status).toBe(400);
    expect((await postSearch({ query: 'ok', project: 'x'.repeat(201) })).status).toBe(400);
    expect(upstream.requests).toHaveLength(0);
  });

  it('maps an upstream server error to 502', async () => {
    upstream.state.search = { status: 500, body: { error: 'boom' } };
    const result = await postSearch({ query: 'database' });
    expect(result.status).toBe(502);
    expect(JSON.parse(result.text).error).toBe(`TeamBrain search unavailable: 127.0.0.1:${upstream.port} answered HTTP 500: boom`);
  });
});

describe('TeamBrain routes refuse other localhost pages', () => {
  const teamId = '11111111-1111-4111-8111-111111111111';
  const readPaths = [
    '/api/teambrain/status',
    `/api/teambrain/board?team_id=${teamId}`,
    `/api/teambrain/memories?team_id=${teamId}`,
    '/api/teambrain/brief?project=shared-project',
    `/api/teambrain/brief/scoped?team_id=${teamId}&project=shared-project`,
  ];
  const foreignHeaders: Record<string, string>[] = [
    { Origin: 'http://localhost:3000' },
    { 'Sec-Fetch-Site': 'same-site' },
    { Referer: 'http://localhost:3000/' },
  ];

  it('rejects status, board, memories and briefs from a different localhost origin, same-site fetch metadata, or foreign referer without contacting cloud', async () => {
    upstream.state.brief = { body: { team: MOCK_TEAM, items: [] } };
    for (const headers of foreignHeaders) {
      for (const path of readPaths) {
        const response = await fetch(`${workerUrl}${path}`, { headers });
        expect({ headers, path, status: response.status }).toEqual({ headers, path, status: 403 });
      }
    }
    expect(upstream.requests).toHaveLength(0);
  });

  it('rejects cross-site fetch metadata even without an Origin header', async () => {
    const response = await fetch(`${workerUrl}/api/teambrain/brief?project=shared-project`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    expect(response.status).toBe(403);
    expect(upstream.requests).toHaveLength(0);
  });

  it('answers a foreign search with 403 before validating its body', async () => {
    for (const headers of foreignHeaders) {
      const response = await fetch(`${workerUrl}/api/teambrain/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({}),
      });
      expect({ headers, status: response.status }).toEqual({ headers, status: 403 });
    }
    expect(upstream.requests).toHaveLength(0);
  });

  it('still serves the viewer page on the worker\'s own origin and headerless CLI/MCP callers', async () => {
    for (const headers of [
      { Referer: `${workerUrl}/`, 'Sec-Fetch-Site': 'same-origin' },
      { Origin: workerUrl, Referer: `${workerUrl}/`, 'Sec-Fetch-Site': 'same-origin' },
      {},
    ]) {
      const response = await fetch(`${workerUrl}/api/teambrain/status`, { headers });
      expect(response.status).toBe(200);
      expect((await response.json()).configured).toBe(true);
    }
  });
});

describe('TeamBrain access requests', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const list = () => fetch(`${workerUrl}/api/teambrain/requests`);
  const answer = (body: unknown, headers: Record<string, string> = {}) => fetch(`${workerUrl}/api/teambrain/requests/answer`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('lists what waits on this person in plain text', async () => {
    expect(await (await list()).text()).toBe('No TeamBrain access requests are waiting on you.');
    upstream.state.accessRequests = { body: { requests: [
      { id, asked_by: 'AJ', for: 'shawn', thing: 'the claude mem pro repo', chat: 'AGI IRL', project: null, raised_at: '2026-12-30T22:50:00.000Z' },
      { id: 'not-an-id', asked_by: 'x', for: 'y', thing: 'z' }] } };
    const text = await (await list()).text();
    expect(text).toContain(`- AJ asked for the claude mem pro repo, for shawn (chat: AGI IRL) [id ${id}]`);
    expect(text).not.toContain('not-an-id');
  });

  it('records an answer, and says that it only records it', async () => {
    const response = await answer({ id, outcome: 'declined' });
    expect(await response.text()).toBe('Closed: declined. This only records the answer.');
    expect(upstream.requestsTo('/api/teambrain/cli/requests')[0].body).toEqual({ action: 'answer', id, state: 'declined' });
    upstream.state.accessRequestSave = { status: 404, body: { error: 'There is no open request with that id for you.', code: 'not_open' } };
    expect((await answer({ id, outcome: 'given' })).status).toBe(404);
  });

  it('takes no other answer, no other page and no install without a team', async () => {
    expect((await answer({ id, outcome: 'waiting' })).status).toBe(400);
    expect((await answer({ id: 'x', outcome: 'given' })).status).toBe(400);
    expect((await answer({ id, outcome: 'given' }, { origin: 'http://localhost:9' })).status).toBe(403);
    expect((await fetch(`${workerUrl}/api/teambrain/requests`, { headers: { origin: 'http://localhost:9' } })).status).toBe(403);
    settings = {};
    expect((await list()).status).toBe(409);
    expect(upstream.requests).toEqual([]);
  });
});

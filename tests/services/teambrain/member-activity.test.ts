import { afterAll, beforeEach, expect, test } from 'bun:test';
import express from 'express';
import { registerTeamActivity } from '../../../src/server/teambrain/TeamActivityHost.js';
import { TeamBrainRoutes } from '../../../src/services/worker/http/routes/TeamBrainRoutes.js';
import { TEAM_ID_HEADER } from '../../../src/shared/teambrain.js';

const teamId = 'north';
const earlier = '2026-01-01T01:02:03Z';
const later = '2026-01-02T01:02:03Z';
let role: string, mode: string, account: string, reads: number;

const host = express();
host.get('/api/teambrain/cli/status', (_, res) => res.json({ teams: [
  { id: teamId, name: 'North', role, projects: [], broadcasting: false },
  { id: 'south', name: 'South', role: 'member', projects: [], broadcasting: false },
] }));
host.get('/api/teambrain/cli/activity', (_, res, next) => {
  if (mode === 'old' || mode === 'old-no-header' || mode === 'old-wrong-header') return res.sendStatus(404);
  if (mode === 'unauth') return res.sendStatus(401);
  if (mode === 'wrong') return res.set(TEAM_ID_HEADER, 'south').json({ teamId, members: [] });
  next();
});
host.get('/api/teambrain/cli/memories', (_, res) => {
  if (mode === 'old-wrong-header') res.set(TEAM_ID_HEADER, 'south');
  else if (mode !== 'old-no-header') res.set(TEAM_ID_HEADER, teamId);
  res.json({
    scopes: [], memories: [
      { id: '1', authorId: 'a', author: mode === 'old-no-header' ? '   ' : 'Ana', project: 'engineering/web',
        title: 'Private text', observedAt: later },
    ],
  });
});
registerTeamActivity(host, {
  async activeSeat(req, id) {
    if (id !== teamId || req.get('Authorization') !== 'Bearer fixture') return null;
    return { teamId, memberId: 'a', role: mode === 'denied' ? 'member' : role };
  },
  async snapshot() {
    reads++;
    if (mode === 'switched') account = 'new';
    if (mode === 'revoked') role = 'member';
    return {
      teamId, viewerId: 'a',
      members: [
        { teamId, memberId: 'a', name: 'Ana', broadcasting: false, projects: [], devices: [
          { connected: false, lastSyncAt: later }, { connected: true, lastSyncAt: earlier },
        ] },
        { teamId: mode === 'foreign' ? 'south' : teamId, memberId: 'b', name: 'Bea', broadcasting: true, projects: ['empty'], devices: [] },
      ],
      deliveries: [later, earlier].map(deliveredAt => ({
        memberId: 'a', folderId: 'f', name: 'Engineering', deliveredAt,
        teamId: mode === 'mixed' ? 'south' : teamId, narrative: 'Private text',
      })),
    };
  },
});

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error();
  return { server, url: 'http://127.0.0.1:' + addr.port };
}
const remote = await listen(host);
const local = express();
new TeamBrainRoutes(() => ({
  CLAUDE_MEM_TEAMBRAIN_URL: remote.url, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: teamId,
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: account, CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'fixture',
})).setupRoutes(local);
const worker = await listen(local);
const url = worker.url + '/api/teambrain/activity';
const read = () => fetch(url + '?team_id=north');
afterAll(() => { worker.server.close(); remote.server.close(); });
beforeEach(() => { role = 'admin'; mode = ''; account = 'one'; reads = 0; });

test('owner and admin see sync and actual deliveries independently of sharing choices', async () => {
  for (role of ['owner', 'admin']) {
    expect(await (await fetch(url)).json()).toEqual({ teams: [{ id: teamId, name: 'North' }] });
    const res = await read();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ teamId, partial: false, members: [
      { memberId: 'a', name: 'Ana', sharing: false, syncEnabled: true, lastSyncAt: later,
        folders: [{ name: 'Engineering', count: 2, lastDeliveryAt: later }] },
      { memberId: 'b', name: 'Bea', sharing: true, syncEnabled: false, lastSyncAt: null, folders: [] },
    ] });
  }
});

test('member, billing, foreign origin, other team and stale local privileges cannot read', async () => {
  expect((await fetch(url + '?team_id=south')).status).toBe(403);
  expect((await fetch(url, { headers: { Origin: 'https://other.test' } })).status).toBe(403);
  for (role of ['member', 'billing']) expect((await read()).status).toBe(403);
  role = 'admin';
  mode = 'denied';
  expect((await read()).status).toBe(403);
  expect(reads).toBe(0);
});

test('fail closed on mixed scope, role revocation or a viewer change in flight', async () => {
  for (mode of ['wrong', 'mixed', 'foreign', 'switched', 'revoked']) {
    expect((await read()).ok).toBe(false);
  }
});

test('a legacy host returns only visible destinations with unknown telemetry', async () => {
  mode = 'old';
  expect(await (await read()).json()).toEqual({ teamId, partial: true, members: [{
    memberId: 'a', name: 'Ana', sharing: null, syncEnabled: null, lastSyncAt: null,
    folders: [{ name: 'engineering', count: 1, lastDeliveryAt: null }],
  }] });
});

test('a legacy host without X-CMEM-Team-Id header or blank author still renders safely, while wrong team header fails closed', async () => {
  mode = 'old-no-header';
  const res = await read();
  expect(res.ok).toBe(true);
  expect(await res.json()).toEqual({ teamId, partial: true, members: [{
    memberId: 'a', name: 'a', sharing: null, syncEnabled: null, lastSyncAt: null,
    folders: [{ name: 'engineering', count: 1, lastDeliveryAt: null }],
  }] });
  mode = 'old-wrong-header';
  expect((await read()).ok).toBe(false);
});

test('upstream 401 auth failure is preserved instead of flattened to 502', async () => {
  mode = 'unauth';
  expect((await read()).status).toBe(401);
});

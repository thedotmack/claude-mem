import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { TeamFolderHost } from '../../../src/server/teambrain/TeamFolderHost.js';
import { TeamBrainRoutes } from '../../../src/services/worker/http/routes/TeamBrainRoutes.js';
import { TeamSharingRoutes } from '../../../src/services/worker/http/routes/TeamSharingRoutes.js';
import { teamCategories } from '../../../src/shared/team-categories.js';
import { starterFolders } from '../../../src/shared/team-folder-catalog.js';
import type { TeamBrainSettings } from '../../../src/shared/teambrain.js';

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(done => server.once('listening', done));
  return { origin: 'http://127.0.0.1:' + (server.address() as { port: number }).port, close: () => server.close() };
}

it('checks roles on both sides and delivers stable folder changes to subscribed members', async () => {
  const db = new Database(':memory:');
  const app = express();
  app.use(express.json());
  const hub = await listen(app);
  const host = new TeamFolderHost(db, hub.origin);
  const team = { id: 'one', name: 'North Star', role: 'member', broadcasting: true, follow_folders: true,
    projects: teamCategories(hub.origin, { id: 'one', name: 'North Star' }) };
  const roles = new Map([['alpha', 'owner'], ['beta', 'admin'], ['gamma', 'member'], ['delta', 'billing']]);
  function seat(req: express.Request) {
    const role = roles.get(req.get('Authorization')?.slice(7) ?? '');
    return role ? { ...team, role } : null;
  }
  app.get('/api/teambrain/cli/status', (req, res) => {
    const s = seat(req);
    res.json({ teams: s ? [host.effective(s)] : [] });
  });
  host.register(app, async req => seat(req));
  const worker = express();
  worker.use(express.json());
  const config: TeamBrainSettings = {
    CLAUDE_MEM_TEAMBRAIN_URL: hub.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: team.id,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'gamma', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user',
  };
  new TeamBrainRoutes(() => config).setupRoutes(worker);
  new TeamSharingRoutes(() => config, () => ({ projects: [], used: [], registered: [], connectorNames: new Map() })).setupRoutes(worker);
  const local = await listen(worker);
  const url = local.origin + '/api/teambrain/';
  const read = async () => (await fetch(url + 'sharing')).json() as any;
  const post = (catalog: unknown, headers = {}) => fetch(url + 'folders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ teamId: team.id, catalog }),
  });
  const direct = (token: string, teamId: string) => fetch(hub.origin + '/api/teambrain/cli/folders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ team_id: teamId, catalog: host.read(teamId) }),
  });
  try {
    const start = await read();
    expect(start.canEditFolders).toBe(false);
    expect(start.catalog.folders).toEqual(starterFolders);
    expect(host.follows(team)).toBe(true);
    expect(host.follows({ ...team, projects: ['other'] })).toBe(false);
    expect(host.follows({ ...team, broadcasting: false })).toBe(false);
    expect(host.follows({ ...team, follow_folders: undefined })).toBe(false);
    expect((await post(start.catalog)).status).toBe(403);
    for (const token of ['gamma', 'delta', 'unknown']) expect((await direct(token, team.id)).status).toBe(403);
    expect((await direct('alpha', 'other')).status).toBe(403);
    config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'alpha';
    expect((await read()).canEditFolders).toBe(true);
    const change = { revision: 0, folders: [...starterFolders, { id: 'new', name: 'Partnerships', terms: ['resellers'] }] };
    expect((await post(change, { origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await post({ ...change, folders: [...change.folders, starterFolders[0]] })).status).toBe(400);
    expect((await post(change)).status).toBe(200);
    expect((await post(change)).status).toBe(409);
    config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'gamma';
    const after = await read();
    expect(after.projects).toHaveLength(7);
    const key = after.projects[6];
    expect(after.folders.find((f: { key: string }) => f.key === key)?.label).toBe('Partnerships');
    expect(host.effective({ ...team, broadcasting: false, projects: [] }).projects).toEqual([]);
    expect(host.effective({ ...team, follow_folders: false, projects: ['chosen'] }).projects).toEqual(['chosen']);
    config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'beta';
    const updated = after.catalog;
    updated.folders[6].name = 'Alliances';
    updated.folders[6].terms = ['partner'];
    expect((await post(updated)).status).toBe(200);
    expect((await read()).folders.find((f: { key: string }) => f.key === key)?.label).toBe('Alliances');
    expect(new TeamFolderHost(db, hub.origin).read(team.id).folders[6].terms).toEqual(['partner']);
    expect(host.read('other').revision).toBe(0);
    expect((await post({ revision: 2, folders: starterFolders })).status).toBe(200);
    expect((await read()).projects).toEqual(team.projects);
  } finally {
    local.close();
    hub.close();
    db.close();
  }
});

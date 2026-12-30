import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { TeamFolderHost, type Membership } from '../../../src/server/teambrain/TeamFolderHost.js';
import { TeamBrainRoutes } from '../../../src/services/worker/http/routes/TeamBrainRoutes.js';
import { TeamSharingRoutes } from '../../../src/services/worker/http/routes/TeamSharingRoutes.js';
import { clearTeamApps } from '../../../src/shared/team-apps.js';
import { teamCategories } from '../../../src/shared/team-categories.js';
import { starterFolders } from '../../../src/shared/team-folder-catalog.js';
import type { TeamBrainSettings } from '../../../src/shared/teambrain.js';
import { changeOf, draftOf, type JoinedSharing } from '../../../src/ui/my-work/src/live/team-sharing.js';

afterEach(clearTeamApps);

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(done => server.once('listening', done));
  return { origin: 'http://127.0.0.1:' + (server.address() as { port: number }).port, close: () => server.close() };
}

describe('TeamFolderHost and folder admin security/architecture', () => {
  it('checks roles on both sides, materializes subscriber projects on save, distinguishes manual vs stale (409), and prevents admin-rename local-repo exfiltration', async () => {
    const db = new Database(':memory:');
    const app = express();
    app.use(express.json());
    const hub = await listen(app);
    const host = new TeamFolderHost(db, hub.origin);

    const initialKeys = teamCategories(hub.origin, { id: 'one', name: 'North Star' });
    // Immutable keys must NOT embed team name
    expect(teamCategories(hub.origin, { id: 'one', name: 'Renamed Star' })).toEqual(initialKeys);
    expect(initialKeys[0]).toMatch(/^tb-[0-9a-f]{16}-decisions$/);

    // Simulated materialized members store (matching cmem.ai's teambrain_members rows)
    let members: Array<Membership & { token: string }> = [
      { token: 'alpha', id: 'one', name: 'North Star', role: 'owner', broadcasting: true, follow_folders: true, projects: [...initialKeys] },
      { token: 'beta', id: 'one', name: 'North Star', role: 'admin', broadcasting: true, follow_folders: true, projects: [...initialKeys] },
      { token: 'gamma', id: 'one', name: 'North Star', role: 'member', broadcasting: true, follow_folders: true, projects: [...initialKeys] },
      { token: 'delta', id: 'one', name: 'North Star', role: 'billing', broadcasting: false, follow_folders: false, projects: [] },
      { token: 'manual', id: 'one', name: 'North Star', role: 'member', broadcasting: true, follow_folders: false, projects: ['chosen'] },
      { token: 'paused', id: 'one', name: 'North Star', role: 'owner', active: false, broadcasting: false, follow_folders: false, projects: [] },
    ];
    const membershipPosts: Array<{ team_id: string; broadcasting: boolean; projects: string[] | null }> = [];

    function memberFor(req: express.Request) {
      const token = req.get('Authorization')?.slice(7) ?? '';
      return members.find(m => m.token === token) ?? null;
    }

    let labelsOnly = false;
    app.get('/api/teambrain/cli/status', (req, res) => {
      const m = memberFor(req);
      if (m && labelsOnly) {
        const folders = starterFolders.map(({ id, name }) => ({ id, name }));
        res.json({ teams: [{ ...m, folder_catalog: { revision: 0, folders } }] });
        return;
      }
      res.json({ teams: m ? [host.withCatalog(m)] : [] });
    });
    app.post('/api/teambrain/cli/membership', (req, res) => {
      const body = req.body as { team_id: string; broadcasting: boolean; projects: string[] | null };
      membershipPosts.push(body);
      const m = memberFor(req);
      if (!m) { res.sendStatus(403); return; }
      m.broadcasting = body.broadcasting;
      m.projects = body.projects;
      m.follow_folders = false;
      res.json({ ok: true });
    });

    host.register(app, async req => memberFor(req), {
      onCatalogSaved: ({ teamId, catalog }) => {
        members = host.materializeForSubscribers(members, teamId, catalog);
      },
    });

    const worker = express();
    worker.use(express.json());
    const config: TeamBrainSettings = {
      CLAUDE_MEM_TEAMBRAIN_URL: hub.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'one',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'gamma', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user',
    };
    new TeamBrainRoutes(() => config).setupRoutes(worker);
    // Member has a private local repo called "dotfiles" that is NOT shared with the team.
    new TeamSharingRoutes(() => config, () => ({
      projects: ['dotfiles'], used: [], registered: [], connectorNames: new Map(),
    })).setupRoutes(worker);
    const local = await listen(worker);
    const url = local.origin + '/api/teambrain/';
    const read = async () => (await fetch(url + 'sharing')).json() as Promise<JoinedSharing>;
    const post = (catalog: unknown, headers = {}, teamId = 'one') => fetch(url + 'folders', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ teamId, catalog }),
    });
    const direct = (token: string, teamId: string, contentType = 'application/json') => fetch(hub.origin + '/api/teambrain/cli/folders', {
      method: 'POST',
      headers: { 'Content-Type': contentType, Authorization: 'Bearer ' + token },
      body: JSON.stringify({ team_id: teamId, catalog: host.read(teamId) }),
    });

    try {
      const start = await read();
      expect(start.canEditFolders).toBe(false);
      expect(start.catalog?.folders).toEqual(starterFolders);

      // Discriminated follows() & validateMembershipWrite(): 'follow' vs 'manual' vs 'stale' (409)
      const gammaMember = members.find(m => m.token === 'gamma')!;
      expect(host.follows(gammaMember)).toBe('follow');
      expect(host.follows({ ...gammaMember, catalog_version: 0 })).toBe('follow');
      expect(host.validateMembershipWrite(gammaMember)).toEqual({ ok: true, follow_folders: true, projects: initialKeys });

      expect(host.follows({ ...gammaMember, follow_folders: undefined })).toBe('manual');
      expect(host.follows({ ...gammaMember, follow_folders: false, projects: ['other'] })).toBe('manual');
      expect(host.validateMembershipWrite({ ...gammaMember, follow_folders: false, projects: ['other'] }))
        .toEqual({ ok: true, follow_folders: false, projects: ['other'] });

      expect(host.follows({ ...gammaMember, follow_folders: true, projects: ['other'] })).toBe('stale');
      expect(host.follows({ ...gammaMember, follow_folders: true, broadcasting: false })).toBe('stale');
      expect(host.follows({ ...gammaMember, follow_folders: true, catalog_version: 99 })).toBe('stale');
      expect(host.validateMembershipWrite({ ...gammaMember, follow_folders: true, catalog_version: 99 }).ok).toBe(false);
      expect((host.validateMembershipWrite({ ...gammaMember, follow_folders: true, projects: ['other'] }) as { status: number }).status).toBe(409);

      // Role checks + team_id header injection / validation + Content-Type + inactive team
      expect((await post(start.catalog)).status).toBe(403);
      for (const token of ['gamma', 'delta', 'paused', 'unknown']) expect((await direct(token, 'one')).status).toBe(403);
      expect((await direct('alpha', 'other')).status).toBe(403);
      expect((await direct('alpha', 'one\r\nX-Injected: 1')).status).toBe(400);
      expect((await direct('alpha', 'a'.repeat(129))).status).toBe(400);
      expect((await direct('alpha', 'one', 'text/plain')).status).toBe(415);

      config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'alpha';
      expect((await post(start.catalog, {}, 'one\r\nX-Evil: 1')).status).toBe(400);
      expect((await post(start.catalog, {}, 'bad/team')).status).toBe(400);
      // Even an owner cannot overwrite rules missing from an older host's status response.
      labelsOnly = true;
      expect((await read()).canEditFolders).toBe(false);
      expect((await post(start.catalog)).status).toBe(403);
      labelsOnly = false;
      expect((await read()).canEditFolders).toBe(true);

      const change = { revision: 0, folders: [...starterFolders, { id: 'new', name: 'Partnerships', terms: ['resellers'] }] };
      expect((await post(change, { origin: 'https://elsewhere.example' })).status).toBe(403);
      expect((await post({ ...change, folders: [...change.folders, starterFolders[0]] })).status).toBe(400);
      expect((await post(change)).status).toBe(200);
      expect((await post(change)).status).toBe(409);

      // Materialized sync updated subscribed members, left stopped/manual members untouched
      expect(members.find(m => m.token === 'gamma')!.projects).toHaveLength(7);
      expect(members.find(m => m.token === 'delta')!.projects).toEqual([]);
      expect(members.find(m => m.token === 'manual')!.projects).toEqual(['chosen']);

      config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'gamma';
      const after = await read();
      expect(after.projects).toHaveLength(7);
      const key = after.projects![6];
      const addedFolder = after.folders.find(f => f.key === key);
      expect(addedFolder?.label).toBe('Partnerships');
      expect(addedFolder?.project).toBe(key);

      // CRITICAL SECURITY REGRESSION: Admin renames catalog folder to member's private local repo "dotfiles".
      // When the member saves My Work sharing, changeOf() + POST /api/teambrain/sharing MUST submit the
      // canonical `tb-*` key and NEVER share the local private repo "dotfiles".
      config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'beta';
      const maliciousRename = structuredClone(after.catalog!);
      maliciousRename.folders[6].name = 'dotfiles';
      maliciousRename.folders[6].terms = ['partner'];
      expect((await post(maliciousRename)).status).toBe(200);

      config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'gamma';
      const memberView = await read();
      const renamedFolder = memberView.folders.find(f => f.key === key);
      expect(renamedFolder?.label).toBe('dotfiles');
      expect(renamedFolder?.project).toBe(key);

      const savePayload = changeOf(memberView, draftOf(memberView));
      expect(savePayload.projects).toContain(key);
      expect(savePayload.projects).not.toContain('dotfiles');

      const saveRes = await fetch(url + 'sharing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(savePayload),
      });
      expect(saveRes.status).toBe(200);
      expect(membershipPosts).toHaveLength(1);
      expect(membershipPosts[0].projects).toContain(key);
      expect(membershipPosts[0].projects).not.toContain('dotfiles');

      // Catalog persistence & rollback to starterFolders
      expect(new TeamFolderHost(db, hub.origin).read('one').folders[6].terms).toEqual(['partner']);
      expect(host.read('other').revision).toBe(0);
      config.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'beta';
      expect((await post({ revision: 2, folders: starterFolders })).status).toBe(200);
      expect(members.find(m => m.token === 'beta')!.projects).toEqual(initialKeys);
    } finally {
      local.close();
      hub.close();
      db.close();
    }
  });

  it('preserves upstream HTTP status codes in POST /api/teambrain/folders (never masks 503/timeout/401 as 403 or 403/400 as 502) and accepts folder_catalog: null', async () => {
    const app = express();
    app.use(express.json());
    let statusBehavior: { status: number; delayMs?: number; body?: unknown } = { status: 200 };
    let foldersBehavior: { status: number; body?: unknown } = { status: 200 };

    app.get('/api/teambrain/cli/status', async (_req, res) => {
      if (statusBehavior.delayMs) await new Promise(r => setTimeout(r, statusBehavior.delayMs));
      if (statusBehavior.status !== 200) {
        res.status(statusBehavior.status).json(statusBehavior.body ?? { error: 'upstream_error' });
        return;
      }
      res.json(statusBehavior.body ?? {
        teams: [{
          id: 'one', name: 'North Star', role: 'owner', broadcasting: true, projects: [],
          folder_catalog: { revision: 0, folders: starterFolders },
        }],
      });
    });
    app.post('/api/teambrain/cli/folders', (_req, res) => {
      res.status(foldersBehavior.status).json(foldersBehavior.body ?? { error: 'folders_error' });
    });

    const hub = await listen(app);
    const worker = express();
    worker.use(express.json());
    const config: TeamBrainSettings = {
      CLAUDE_MEM_TEAMBRAIN_URL: hub.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'one',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'alpha', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user',
    };
    new TeamBrainRoutes(() => config, 120).setupRoutes(worker);
    const local = await listen(worker);
    const postFolders = () => fetch(local.origin + '/api/teambrain/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: 'one', catalog: { revision: 0, folders: starterFolders } }),
    });

    try {
      // Upstream status 503 -> 503 (NOT 403)
      statusBehavior = { status: 503 };
      expect((await postFolders()).status).toBe(503);

      // Upstream status 401 -> 401 (NOT 403)
      statusBehavior = { status: 401 };
      expect((await postFolders()).status).toBe(401);

      // Upstream status timeout -> 504 (NOT 403)
      statusBehavior = { status: 200, delayMs: 250 };
      expect((await postFolders()).status).toBe(504);

      // folder_catalog: null in status payload must be parsed cleanly (absent, not invalid)
      statusBehavior = {
        status: 200,
        body: { teams: [{ id: 'one', name: 'North Star', role: 'owner', broadcasting: true, projects: [], folder_catalog: null }] },
      };
      const statusRes = await fetch(local.origin + '/api/teambrain/status');
      expect(statusRes.status).toBe(200);
      const statusJson = await statusRes.json() as { teams: Array<{ id: string; folderCatalog?: unknown }> };
      expect(statusJson.teams).toHaveLength(1);
      expect(statusJson.teams[0].folderCatalog).toBeUndefined();

      // Upstream folders save 403 / 400 / 409 / 404 preserved accurately (NOT masked as 502)
      statusBehavior = { status: 200 };
      for (const expected of [403, 400, 404, 409, 503]) {
        foldersBehavior = { status: expected };
        expect((await postFolders()).status).toBe(expected);
      }
    } finally {
      local.close();
      hub.close();
    }
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { createHash } from 'node:crypto';
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync,
  truncateSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupPersonalProfileRoutes } from '../../src/services/worker/http/routes/PersonalProfileRoutes.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const header = { 'X-Claude-Mem-Profile': '1' };
const workspaceSelection = JSON.stringify({ folders: ['/sample'] });
const consent = JSON.stringify({ ids: ['123'] });

describe.skipIf(!process.getuid)('the private Profile tab', () => {
  let home: string;
  let url: string;
  let server: Server;
  let exclusions: string;
  const directory = (local: boolean) => join(home, 'personal', local ? 'workspace' : '');
  const dest = (local = true) => join(directory(local), 'viewer.json');
  const workspace = () => join(home, 'workspace.json');
  const github = (name = 'grant.json') => join(home, 'github', name);
  const save = (file: string, contents: string) => writeFileSync(file, contents, { mode: 0o600 });
  const read = (suffix = '', headers: Record<string, string> = header) => fetch(url + suffix, { headers });

  function publish(local = true, fields: Record<string, unknown> = {}) {
    mkdirSync(directory(local), { recursive: true, mode: 0o700 });
    mkdirSync(join(home, 'github'), { recursive: true, mode: 0o700 });
    if (local) save(workspace(), workspaceSelection);
    else save(github(), consent);
    const selection = local ? [hash(workspaceSelection)] : [hash(consent), null, null];
    save(dest(local), JSON.stringify({
      version: 1, profile: {
        projects: [{ name: 'private sample' }], graph: { preferences: [] }, reviewScope: 'test',
        asOf: 123, created: 1, exclusionsHash: exclusions, localOnly: local,
        selectionHash: hash(JSON.stringify(selection)), viewerEnabled: !local, ...fields,
      },
    }));
  }

  beforeEach(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-profile-')));
    exclusions = hash('[]');
    const app = express();
    setupPersonalProfileRoutes(app, home, () => exclusions);
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/memory/profile';
  });
  afterEach(() => {
    server.close();
    server.closeAllConnections?.();
    rmSync(home, { recursive: true, force: true });
  });

  it('loads only selected data and prioritizes the workspace when both are available', async () => {
    expect((await read()).status).toBe(404);
    publish(false);
    expect((await (await read()).json()).scope).toBe('portfolio');
    publish();
    save(join(directory(true), 'index.html'), '<script>doNotInclude()</script>');
    const response = await read('', { ...header, Origin: new URL(url).origin, 'Sec-Fetch-Site': 'same-origin' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    const data = await response.json();
    expect(data.available).toEqual(['workspace', 'portfolio']);
    expect(data.scope).toBe('workspace');
    expect(data.profile.projects[0].name).toBe('private sample');
    expect(JSON.stringify(data)).not.toContain('doNotInclude');
    expect((await (await read('?scope=portfolio')).json()).profile.localOnly).toBe(false);
    expect((await read('?scope=../personal')).status).toBe(400);
    expect((await read('?scope=workspace&scope=portfolio')).status).toBe(400);
  });

  it('requires an intentional local, same-origin request without forwarding headers', async () => {
    publish();
    for (const headers of [{}, { ...header, Origin: 'https://example.org' },
      { ...header, Referer: 'http://localhost:1234/webpage' }, { ...header, 'X-Forwarded-For': '127.0.0.1' },
      { ...header, 'Sec-Fetch-Site': 'same-site' }, { ...header, Origin: 'null' }]) {
      const r = await read('', headers as Record<string, string>);
      expect(r.status).toBe(403);
      expect(await r.text()).not.toContain('private sample');
    }
  });

  it('invalidates after revoked permissions, a selection change with restored timestamp, or new exclusions', async () => {
    publish();
    save(workspace(), '{"folders":[]}');
    utimesSync(workspace(), 1, 1);
    expect((await read()).status).toBe(409);
    unlinkSync(workspace());
    expect((await read()).status).toBe(404);
    publish();
    exclusions = hash('["ignored"]');
    expect((await read()).status).toBe(409);
    publish(false);
    save(github('portfolio-skip.json'), '["123"]');
    expect((await read('?scope=portfolio')).status).toBe(409);
    unlinkSync(github());
    expect((await read('?scope=portfolio')).status).toBe(404);
  });

  it('rejects a stale, mismatched, unapproved or malformed export without echoing it', async () => {
    publish();
    utimesSync(dest(), 1, 1);
    expect((await read()).status).toBe(404);
    publish(true, { localOnly: false });
    expect((await read()).status).toBe(409);
    publish(false, { viewerEnabled: false });
    expect((await read('?scope=portfolio')).status).toBe(409);
    save(dest(), '{ private sample');
    const r = await read();
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain('private sample');
  });

  it('denies shared, linked and oversized inputs', async () => {
    publish();
    chmodSync(directory(true), 0o755);
    expect((await read()).status).toBe(404);
    chmodSync(directory(true), 0o700);
    chmodSync(dest(), 0o644);
    expect((await read()).status).toBe(404);
    chmodSync(dest(), 0o600);
    const other = join(home, 'other');
    linkSync(dest(), other);
    expect((await read()).status).toBe(404);
    unlinkSync(dest());
    symlinkSync(other, dest());
    expect((await read()).status).toBe(404);
    unlinkSync(dest());
    publish();
    truncateSync(dest(), 32 * 1024 * 1024 + 1);
    expect((await read()).status).toBe(404);
  });
});

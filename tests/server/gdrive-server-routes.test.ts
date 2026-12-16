import { describe, it, expect } from 'bun:test';
import express from 'express';
import { apiKeyPrefix, hashApiKeyAsync } from '../../src/server/auth/api-key-hash.js';
import { GoogleDriveServerRoutes } from '../../src/server/routes/v1/GoogleDriveServerRoutes.js';
import type { PostgresPool } from '../../src/storage/postgres/pool.js';

interface StoredKey {
  id: string;
  keyHash: string;
  keyPrefix: string;
  teamId: string;
  projectId: string | null;
  actorId: string;
  scopes: string[];
}

interface StoredConn {
  user_id: string;
  team_id: string | null;
  google_email: string | null;
  encrypted_refresh_token: string;
  drive_folder_id: string | null;
  mode: 'both' | 'sync' | 'backup' | 'off';
  state: 'unconfigured' | 'connected' | 'syncing' | 'paused' | 'error';
  last_sync_at: Date | null;
  last_backup_at: Date | null;
  last_error: string | null;
  sync_cursor_epoch: number;
  device_cursors: Record<string, string>;
  created_at: Date;
  updated_at: Date;
}

function createFakePostgresPool(keys: StoredKey[]): {
  pool: PostgresPool;
  connections: Map<string, StoredConn>;
  observationsByTeam: Map<string, Array<{ id: string; project_id: string; content: string }>>;
} {
  const connections = new Map<string, StoredConn>();
  const observationsByTeam = new Map<string, Array<{ id: string; project_id: string; content: string }>>([
    ['team-abc', [{ id: 'obs-abc-1', project_id: 'proj-abc', content: 'ABC private memory' }]],
    ['team-bcf', [{ id: 'obs-bcf-1', project_id: 'proj-bcf', content: 'BCF private memory' }]],
  ]);

  const queryImpl = async (sql: string, params: unknown[] = []) => {
    const q = sql.trim();
    if (q.includes('FROM api_keys') && q.includes('WHERE key_prefix = $1')) {
      const prefix = params[0];
      return {
        rows: keys.filter(k => k.keyPrefix === prefix).map(k => ({
          id: k.id,
          key_hash: k.keyHash,
          key_prefix: k.keyPrefix,
          team_id: k.teamId,
          project_id: k.projectId,
          actor_id: k.actorId,
          scopes: k.scopes,
          revoked_at: null,
          expires_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        })),
        rowCount: 1,
      };
    }
    if (q.includes('FROM api_keys') && q.includes('WHERE id = $1')) {
      const id = params[0];
      const matched = keys.filter(k => k.id === id);
      return {
        rows: matched.map(k => ({
          id: k.id,
          key_hash: k.keyHash,
          key_prefix: k.keyPrefix,
          team_id: k.teamId,
          project_id: k.projectId,
          actor_id: k.actorId,
          scopes: k.scopes,
          revoked_at: null,
          expires_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        })),
        rowCount: matched.length,
      };
    }
    if (q.startsWith('SELECT * FROM user_drive_connections WHERE user_id = $1')) {
      const row = connections.get(String(params[0]));
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (q.includes('INSERT INTO user_drive_connections')) {
      const [userId, teamId, email, encToken, folderId, mode] = params as [
        string, string | null, string | null, string, string | null, StoredConn['mode'],
      ];
      const existing = connections.get(userId);
      const row: StoredConn = {
        user_id: userId,
        team_id: teamId ?? existing?.team_id ?? null,
        google_email: email,
        encrypted_refresh_token: encToken,
        drive_folder_id: folderId ?? existing?.drive_folder_id ?? null,
        mode: mode ?? 'both',
        state: 'connected',
        last_sync_at: existing?.last_sync_at ?? null,
        last_backup_at: existing?.last_backup_at ?? null,
        last_error: null,
        sync_cursor_epoch: existing?.sync_cursor_epoch ?? 0,
        device_cursors: existing?.device_cursors ?? {},
        created_at: existing?.created_at ?? new Date(),
        updated_at: new Date(),
      };
      connections.set(userId, row);
      return { rows: [row], rowCount: 1 };
    }
    if (q.startsWith('UPDATE user_drive_connections SET')) {
      const userId = String(params[0]);
      const existing = connections.get(userId);
      if (!existing) return { rows: [], rowCount: 0 };
      const updated = { ...existing, updated_at: new Date() };
      if (q.includes('last_backup_at =')) updated.last_backup_at = new Date();
      if (q.includes('state =')) {
        const stateMatch = /state = \$(\d+)/.exec(q);
        if (stateMatch) updated.state = params[Number(stateMatch[1]) - 1] as StoredConn['state'];
      }
      connections.set(userId, updated);
      return { rows: [updated], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM user_drive_connections WHERE user_id = $1')) {
      const existed = connections.delete(String(params[0]));
      return { rows: [], rowCount: existed ? 1 : 0 };
    }
    if (q.includes('FROM projects WHERE team_id = $1')) {
      const teamId = String(params[0]);
      return {
        rows: [{ id: `proj-${teamId}`, name: `project-${teamId}`, metadata: {}, created_at: new Date(1000) }],
        rowCount: 1,
      };
    }
    if (q.includes('FROM server_sessions WHERE team_id = $1')) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('FROM observations WHERE team_id = $1')) {
      const teamId = String(params[0]);
      const obs = observationsByTeam.get(teamId) ?? [];
      return {
        rows: obs.map(o => ({
          id: o.id,
          project_id: o.project_id,
          server_session_id: null,
          kind: 'observation',
          content: o.content,
          generation_key: null,
          metadata: {},
          created_at: new Date(2000),
        })),
        rowCount: obs.length,
      };
    }
    return { rows: [], rowCount: 0 };
  };

  const pool: PostgresPool = {
    totalCount: 1,
    idleCount: 1,
    waitingCount: 0,
    query: queryImpl as PostgresPool['query'],
    connect: async () => ({
      query: queryImpl as PostgresPool['query'],
      release: () => undefined,
    }),
    end: async () => undefined,
  };
  return { pool, connections, observationsByTeam };
}

describe('GoogleDriveServerRoutes per-user BYO Google Drive isolation', () => {
  it('isolates abc, bcf, and unconfigured xyz users with separate Google Drive accounts', async () => {
    const keyAbc = 'cmem_test_key_abc_1111111111111111';
    const keyBcf = 'cmem_test_key_bcf_2222222222222222';
    const keyXyz = 'cmem_test_key_xyz_3333333333333333';

    const { pool, connections } = createFakePostgresPool([
      {
        id: 'k-abc',
        keyHash: await hashApiKeyAsync(keyAbc),
        keyPrefix: apiKeyPrefix(keyAbc),
        teamId: 'team-abc',
        projectId: null,
        actorId: 'user-abc',
        scopes: ['memories:read', 'memories:write'],
      },
      {
        id: 'k-bcf',
        keyHash: await hashApiKeyAsync(keyBcf),
        keyPrefix: apiKeyPrefix(keyBcf),
        teamId: 'team-bcf',
        projectId: null,
        actorId: 'user-bcf',
        scopes: ['memories:read', 'memories:write'],
      },
      {
        id: 'k-xyz',
        keyHash: await hashApiKeyAsync(keyXyz),
        keyPrefix: apiKeyPrefix(keyXyz),
        teamId: 'team-xyz',
        projectId: null,
        actorId: 'user-xyz',
        scopes: ['memories:read', 'memories:write'],
      },
    ]);

    const uploadedBackups: Array<{ tokenUsed: string; name: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.href.startsWith('https://oauth2.googleapis.com/token')) {
        const body = new URLSearchParams(String(init?.body ?? ''));
        const code = body.get('code');
        const rt = body.get('refresh_token');
        if (code === 'code-for-abc' || rt === 'rt-abc') {
          return new Response(JSON.stringify({ access_token: 'at-abc', refresh_token: 'rt-abc', expires_in: 3600 }), { status: 200 });
        }
        if (code === 'code-for-bcf' || rt === 'rt-bcf') {
          return new Response(JSON.stringify({ access_token: 'at-bcf', refresh_token: 'rt-bcf', expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      if (url.href.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
        const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return new Response(JSON.stringify({
          email: auth.includes('at-abc') ? 'abc@gmail.com' : 'bcf@gmail.com',
        }), { status: 200 });
      }
      if (url.href.startsWith('https://oauth2.googleapis.com/revoke')) {
        return new Response('', { status: 200 });
      }
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      if (url.pathname === '/drive/v3/files' && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (url.pathname === '/drive/v3/files' && init?.method === 'POST') {
        const meta = JSON.parse(String(init.body)) as { name: string };
        return new Response(JSON.stringify({
          id: `${auth.includes('at-abc') ? 'abc' : 'bcf'}-folder-${meta.name}`,
          name: meta.name,
          mimeType: 'application/vnd.google-apps.folder',
        }), { status: 200 });
      }
      if (url.pathname.startsWith('/drive/v3/files/') && (init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({
          id: url.pathname.split('/').pop(),
          name: 'claude-mem',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
        }), { status: 200 });
      }
      if (url.pathname.startsWith('/upload/drive/v3/files')) {
        const raw = Buffer.from(init?.body as Uint8Array).toString('utf8');
        const nameMatch = /"name":"([^"]+)"/.exec(raw);
        uploadedBackups.push({ tokenUsed: auth, name: nameMatch?.[1] ?? 'unknown' });
        return new Response(JSON.stringify({ id: 'backup-file-1', name: nameMatch?.[1] ?? 'backup.json.gz', size: '128' }), { status: 200 });
      }
      return new Response('Unhandled', { status: 500 });
    };

    const app = express();
    app.use(express.json());
    new GoogleDriveServerRoutes({
      pool,
      authMode: 'api-key',
      encryptionSecret: 'test-server-secret-0123456789',
      oauthClient: { clientId: 'server-client-id', clientSecret: 'server-client-secret' },
      fetchImpl: mockFetch,
    }).setupRoutes(app);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unconfigured user xyz stays untouched and cannot run backups without connecting.
      const xyzStatus = await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyXyz}` },
      });
      expect(xyzStatus.status).toBe(200);
      expect(await xyzStatus.json()).toMatchObject({ configured: false, state: 'unconfigured', accountEmail: null });
      const xyzBackup = await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyXyz}` },
      });
      expect(xyzBackup.status).toBe(409);

      // User abc connects abc@gmail.com.
      const abcConnect = await fetch(`${base}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const { authUrl: abcAuthUrl } = (await abcConnect.json()) as { authUrl: string };
      const abcState = new URL(abcAuthUrl).searchParams.get('state')!;
      const abcCb = await fetch(`${base}/api/gdrive/oauth/callback?code=code-for-abc&state=${encodeURIComponent(abcState)}`);
      expect(abcCb.status).toBe(200);

      // User bcf connects bcf@gmail.com.
      const bcfConnect = await fetch(`${base}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyBcf}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const { authUrl: bcfAuthUrl } = (await bcfConnect.json()) as { authUrl: string };
      const bcfState = new URL(bcfAuthUrl).searchParams.get('state')!;
      const bcfCb = await fetch(`${base}/api/gdrive/oauth/callback?code=code-for-bcf&state=${encodeURIComponent(bcfState)}`);
      expect(bcfCb.status).toBe(200);

      // Verify strict isolation between abc, bcf, and xyz.
      const abcStatus = (await (await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json()) as { accountEmail: string; configured: boolean };
      const bcfStatus = (await (await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyBcf}` },
      })).json()) as { accountEmail: string; configured: boolean };
      expect(abcStatus).toMatchObject({ configured: true, accountEmail: 'abc@gmail.com' });
      expect(bcfStatus).toMatchObject({ configured: true, accountEmail: 'bcf@gmail.com' });

      // Encrypted token stored in DB must never be plaintext.
      expect(connections.get('user-abc')?.encrypted_refresh_token).not.toContain('rt-abc');

      // Backups run under each user's own token and team scope.
      const abcRun = await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      });
      expect(abcRun.status).toBe(200);
      const bcfRun = await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyBcf}` },
      });
      expect(bcfRun.status).toBe(200);

      expect(uploadedBackups).toHaveLength(2);
      expect(uploadedBackups[0].tokenUsed).toContain('at-abc');
      expect(uploadedBackups[0].name).toContain('team-abc');
      expect(uploadedBackups[1].tokenUsed).toContain('at-bcf');
      expect(uploadedBackups[1].name).toContain('team-bcf');

      // Disconnecting abc leaves bcf connected.
      const abcDisconnect = await fetch(`${base}/api/gdrive/disconnect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      });
      expect(abcDisconnect.status).toBe(200);
      expect(connections.has('user-abc')).toBe(false);
      expect(connections.has('user-bcf')).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });
});

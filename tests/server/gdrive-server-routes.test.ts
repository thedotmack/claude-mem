import { describe, it, expect } from 'bun:test';
import express from 'express';
import { gzipSync, gunzipSync } from 'node:zlib';
import { apiKeyPrefix, hashApiKeyAsync } from '../../src/server/auth/api-key-hash.js';
import { GoogleDriveServerRoutes } from '../../src/server/routes/v1/GoogleDriveServerRoutes.js';
import { buildContentOperation, parseCanonicalOperation, type CanonicalWireOp } from '../../src/services/sync/CanonicalContent.js';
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
  project_id: string | null;
  google_email: string | null;
  encrypted_refresh_token: string;
  drive_folder_id: string | null;
  mode: 'both' | 'sync' | 'backup' | 'off';
  state: 'unconfigured' | 'connected' | 'syncing' | 'paused' | 'error';
  last_sync_at: Date | null;
  last_backup_at: Date | null;
  last_error: string | null;
  sync_cursor_epoch: number;
  sync_cursor_id: string;
  sync_cursor_seq: number;
  device_cursors: Record<string, string>;
  created_at: Date;
  updated_at: Date;
}

interface StoredObs {
  id: string;
  team_id: string;
  project_id: string;
  kind: string;
  content: string;
  generation_key: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
  sync_seq: number;
}

function createFakePostgresPool(keys: StoredKey[]): {
  pool: PostgresPool;
  connections: Map<string, StoredConn>;
  observations: StoredObs[];
} {
  const connections = new Map<string, StoredConn>();
  const exportedRevs = new Map<string, number>();
  const deletedTombstones = new Map<string, number>();
  let obsSeqCounter = 0;
  const projects = [
    { id: 'proj-abc', team_id: 'team-abc', name: 'project-team-abc' },
    { id: 'proj-bcf', team_id: 'team-bcf', name: 'project-team-bcf' },
  ];
  const observations: StoredObs[] = [
    {
      id: 'obs-abc-1',
      team_id: 'team-abc',
      project_id: 'proj-abc',
      kind: 'observation',
      content: 'ABC private memory',
      generation_key: 'gen-abc-1',
      metadata: {},
      created_at: new Date(2000),
      updated_at: new Date(2000),
      sync_seq: ++obsSeqCounter,
    },
    {
      id: 'obs-bcf-1',
      team_id: 'team-bcf',
      project_id: 'proj-bcf',
      kind: 'observation',
      content: 'BCF private memory',
      generation_key: 'gen-bcf-1',
      metadata: {},
      created_at: new Date(2000),
      updated_at: new Date(2000),
      sync_seq: ++obsSeqCounter,
    },
  ];
  let idSeq = 0;

  const queryImpl = async (sql: string, params: unknown[] = []) => {
    const q = sql.trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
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
      const [userId, teamId, projectId, email, encToken, folderId, mode] = params as [
        string, string | null, string | null, string | null, string, string | null, StoredConn['mode'],
      ];
      const existing = connections.get(userId);
      const changedDest = existing && (
        (existing.google_email && email && existing.google_email.toLowerCase() !== email.toLowerCase())
        || (existing.drive_folder_id && folderId && existing.drive_folder_id !== folderId)
      );
      const row: StoredConn = {
        user_id: userId,
        team_id: existing?.team_id ?? teamId ?? null,
        project_id: existing?.project_id ?? projectId ?? null,
        google_email: email,
        encrypted_refresh_token: encToken,
        drive_folder_id: folderId ?? existing?.drive_folder_id ?? null,
        mode: mode ?? 'both',
        state: 'connected',
        last_sync_at: existing?.last_sync_at ?? null,
        last_backup_at: existing?.last_backup_at ?? null,
        last_error: null,
        sync_cursor_epoch: changedDest ? 0 : (existing?.sync_cursor_epoch ?? 0),
        sync_cursor_id: changedDest ? '' : (existing?.sync_cursor_id ?? ''),
        sync_cursor_seq: changedDest ? 0 : (existing?.sync_cursor_seq ?? 0),
        device_cursors: changedDest ? {} : (existing?.device_cursors ?? {}),
        created_at: existing?.created_at ?? new Date(),
        updated_at: new Date(),
      };
      connections.set(userId, row);
      return { rows: [row], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM user_drive_exported_revs WHERE user_id = $1')) {
      const uid = String(params[0]);
      for (const k of Array.from(exportedRevs.keys())) {
        if (k.startsWith(`${uid}\u0000`)) exportedRevs.delete(k);
      }
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('INSERT INTO user_drive_exported_revs')) {
      const userId = String(params[0]);
      const ids = params[1] as string[];
      const out = ids.map(id => {
        const key = `${userId}\u0000${id}`;
        const nextRev = (exportedRevs.get(key) ?? 0) + 1;
        exportedRevs.set(key, nextRev);
        return { observation_id: id, entity_rev: String(nextRev) };
      });
      return { rows: out, rowCount: out.length };
    }
    if (q.startsWith('UPDATE user_drive_connections SET')) {
      const userId = String(params[0]);
      const existing = connections.get(userId);
      if (!existing) return { rows: [], rowCount: 0 };
      const updated = { ...existing, updated_at: new Date() };
      const colMatch = (col: string) => new RegExp(`${col} = \\$(\\d+)`).exec(q);
      const modeM = colMatch('mode');
      if (modeM) updated.mode = params[Number(modeM[1]) - 1] as StoredConn['mode'];
      const stateM = colMatch('state');
      if (stateM) updated.state = params[Number(stateM[1]) - 1] as StoredConn['state'];
      const errM = colMatch('last_error');
      if (errM) updated.last_error = params[Number(errM[1]) - 1] as string | null;
      const folderM = colMatch('drive_folder_id');
      if (folderM) updated.drive_folder_id = params[Number(folderM[1]) - 1] as string | null;
      const syncAtM = colMatch('last_sync_at');
      if (syncAtM) updated.last_sync_at = params[Number(syncAtM[1]) - 1] as Date | null;
      const backupAtM = colMatch('last_backup_at');
      if (backupAtM) updated.last_backup_at = params[Number(backupAtM[1]) - 1] as Date | null;
      const epochM = colMatch('sync_cursor_epoch');
      if (epochM) updated.sync_cursor_epoch = Number(params[Number(epochM[1]) - 1]);
      const idM = colMatch('sync_cursor_id');
      if (idM) updated.sync_cursor_id = String(params[Number(idM[1]) - 1]);
      const seqM = colMatch('sync_cursor_seq');
      if (seqM) updated.sync_cursor_seq = Number(params[Number(seqM[1]) - 1]);
      const cursorsM = colMatch('device_cursors');
      if (cursorsM) updated.device_cursors = JSON.parse(String(params[Number(cursorsM[1]) - 1])) as Record<string, string>;
      connections.set(userId, updated);
      return { rows: [updated], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM user_drive_connections WHERE user_id = $1')) {
      const existed = connections.delete(String(params[0]));
      return { rows: [], rowCount: existed ? 1 : 0 };
    }
    if (q.includes('SELECT id FROM projects WHERE team_id = $1 AND name = $2')) {
      const matched = projects.filter(p => p.team_id === params[0] && p.name === params[1]);
      return { rows: matched, rowCount: matched.length };
    }
    if (q.startsWith('INSERT INTO projects')) {
      const [id, teamId, name] = params as [string, string, string];
      if (!projects.some(p => p.id === id)) projects.push({ id, team_id: teamId, name });
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM projects WHERE team_id = $1')) {
      const teamId = String(params[0]);
      const matched = projects.filter(p => p.team_id === teamId);
      return {
        rows: matched.map(p => ({ id: p.id, name: p.name, metadata: {}, created_at: new Date(1000) })),
        rowCount: matched.length,
      };
    }
    if (q.includes('FROM server_sessions WHERE team_id = $1')) {
      return { rows: [], rowCount: 0 };
    }
    if (q.includes('SELECT entity_rev FROM user_drive_deleted_entities')) {
      const key = `${params[0]}\u0000${params[1]}`;
      const rev = deletedTombstones.get(key);
      return { rows: rev !== undefined ? [{ entity_rev: rev }] : [], rowCount: rev !== undefined ? 1 : 0 };
    }
    if (q.includes('INSERT INTO user_drive_deleted_entities')) {
      const key = `${params[0]}\u0000${params[1]}`;
      const nextRev = Number(params[2] ?? 0);
      const prev = deletedTombstones.get(key) ?? 0;
      deletedTombstones.set(key, Math.max(prev, nextRev));
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('DELETE FROM user_drive_deleted_entities')) {
      deletedTombstones.delete(`${params[0]}\u0000${params[1]}`);
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('SELECT id, metadata FROM observations WHERE team_id = $1 AND project_id = $2 AND generation_key = $3')) {
      const matched = observations.filter(o => o.team_id === params[0] && o.project_id === params[1] && o.generation_key === params[2]);
      return { rows: matched.map(o => ({ id: o.id, metadata: o.metadata })), rowCount: matched.length };
    }
    if (q.includes('SELECT id, metadata FROM observations WHERE team_id = $1 AND generation_key = $2')) {
      const matched = observations.filter(o => o.team_id === params[0] && o.generation_key === params[1]);
      return { rows: matched.map(o => ({ id: o.id, metadata: o.metadata })), rowCount: matched.length };
    }
    if (q.startsWith('UPDATE observations') && q.includes('WHERE id = $5')) {
      const [projectId, kind, content, metaJson, id] = params as [string, string, string, string, string];
      const obs = observations.find(o => o.id === id);
      if (!obs) return { rows: [], rowCount: 0 };
      obs.project_id = projectId;
      obs.kind = kind;
      obs.content = content;
      obs.metadata = JSON.parse(metaJson) as Record<string, unknown>;
      obs.updated_at = new Date();
      obs.sync_seq = ++obsSeqCounter;
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO observations')) {
      const [id, projectId, teamId, kind, content, generationKey, metaJson, createdAt] = params as [
        string, string, string, string, string, string | null, string, Date,
      ];
      observations.push({
        id: id || `obs-ins-${++idSeq}`,
        team_id: teamId,
        project_id: projectId,
        kind,
        content,
        generation_key: generationKey,
        metadata: JSON.parse(metaJson) as Record<string, unknown>,
        created_at: createdAt,
        updated_at: new Date(),
        sync_seq: ++obsSeqCounter,
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM observations WHERE id = $1')) {
      const idx = observations.findIndex(o => o.id === params[0]);
      if (idx === -1) return { rows: [], rowCount: 0 };
      observations.splice(idx, 1);
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM observations WHERE')) {
      const teamId = params[0];
      const genKey = q.includes('project_id') ? params[2] : params[1];
      const proj = q.includes('project_id') ? params[1] : null;
      const before = observations.length;
      for (let i = observations.length - 1; i >= 0; i--) {
        const o = observations[i];
        if (o.team_id === teamId && o.generation_key === genKey && (!proj || o.project_id === proj)) {
          observations.splice(i, 1);
        }
      }
      return { rows: [], rowCount: before - observations.length };
    }
    if (q.includes('FROM observations o') && q.includes('ORDER BY o.sync_seq ASC')) {
      const teamId = String(params[0]);
      const afterSeq = Number(params[1] ?? 0);
      const limit = Number(params[params.length - 1]);
      const projectId = params.length === 4 ? String(params[2]) : null;
      const matched = observations
        .filter(o =>
          o.team_id === teamId
          && (!projectId || o.project_id === projectId)
          && !('gdrive_origin_device' in o.metadata)
          && !(o.generation_key ?? '').startsWith('gdrive:')
          && o.sync_seq > afterSeq,
        )
        .sort((a, b) => a.sync_seq - b.sync_seq)
        .slice(0, limit);
      return {
        rows: matched.map(o => ({
          id: o.id,
          project_id: o.project_id,
          project_name: projects.find(p => p.id === o.project_id)?.name ?? o.project_id,
          server_session_id: null,
          kind: o.kind,
          content: o.content,
          generation_key: o.generation_key,
          metadata: o.metadata,
          created_at: o.created_at,
          updated_at: o.updated_at,
          sync_seq: String(o.sync_seq),
        })),
        rowCount: matched.length,
      };
    }
    if (q.includes('FROM observations WHERE team_id = $1')) {
      const teamId = String(params[0]);
      const obs = observations.filter(o => o.team_id === teamId);
      return {
        rows: obs.map(o => ({
          id: o.id,
          project_id: o.project_id,
          server_session_id: null,
          kind: o.kind,
          content: o.content,
          generation_key: o.generation_key,
          metadata: o.metadata,
          created_at: o.created_at,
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
  return { pool, connections, observations };
}

describe('GoogleDriveServerRoutes per-user BYO Google Drive isolation', () => {
  it('isolates abc, bcf, and system:server-cli keys with mode enforcement, scope guards, XSS safety, and sync lifecycle', async () => {
    const keyAbc = 'cmem_test_key_abc_1111111111111111';
    const keyBcf = 'cmem_test_key_bcf_2222222222222222';
    const keyCliOne = 'cmem_test_key_cli1_333333333333333';
    const keyCliTwo = 'cmem_test_key_cli2_444444444444444';
    const keyAbcOtherTeam = 'cmem_test_key_abct_55555555555555';

    const { pool, connections, observations } = createFakePostgresPool([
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
        id: 'k-cli-1',
        keyHash: await hashApiKeyAsync(keyCliOne),
        keyPrefix: apiKeyPrefix(keyCliOne),
        teamId: 'team-abc',
        projectId: null,
        actorId: 'system:server-cli',
        scopes: ['memories:read', 'memories:write'],
      },
      {
        id: 'k-cli-2',
        keyHash: await hashApiKeyAsync(keyCliTwo),
        keyPrefix: apiKeyPrefix(keyCliTwo),
        teamId: 'team-bcf',
        projectId: null,
        actorId: 'system:server-cli',
        scopes: ['memories:read', 'memories:write'],
      },
      {
        id: 'k-abc-other-team',
        keyHash: await hashApiKeyAsync(keyAbcOtherTeam),
        keyPrefix: apiKeyPrefix(keyAbcOtherTeam),
        teamId: 'team-bcf',
        projectId: null,
        actorId: 'user-abc',
        scopes: ['memories:read', 'memories:write'],
      },
    ]);

    const driveStore = new Map<string, { id: string; name: string; mimeType: string; parentId: string | null; bytes?: Buffer; owner: string }>();
    let seq = 0;
    const uploadedBackups: Array<{ tokenUsed: string; name: string }> = [];
    const uploadedOps: Array<{ tokenUsed: string; name: string; ops: CanonicalWireOp[] }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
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
        if (code === 'code-for-cli1' || rt === 'rt-cli1') {
          return new Response(JSON.stringify({ access_token: 'at-cli1', refresh_token: 'rt-cli1', expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      if (url.href.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) {
        const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        const email = auth.includes('at-abc') ? 'abc@gmail.com' : auth.includes('at-cli1') ? 'cli1@gmail.com' : 'bcf@gmail.com';
        return new Response(JSON.stringify({ email }), { status: 200 });
      }
      if (url.href.startsWith('https://oauth2.googleapis.com/revoke')) {
        return new Response('', { status: 200 });
      }

      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      const owner = auth.includes('at-abc') ? 'abc' : auth.includes('at-cli1') ? 'cli1' : 'bcf';

      if (url.pathname === '/drive/v3/files' && method === 'GET') {
        const q = url.searchParams.get('q') ?? '';
        const nameEq = /name = '([^']*)'/.exec(q)?.[1];
        const parentIn = /'([^']*)' in parents/.exec(q)?.[1];
        const filesOnly = q.includes("mimeType != 'application/vnd.google-apps.folder'");
        const matched = [...driveStore.values()].filter(e =>
          e.owner === owner
          && (nameEq === undefined || e.name === nameEq)
          && (parentIn === undefined || e.parentId === parentIn)
          && (!filesOnly || e.mimeType !== 'application/vnd.google-apps.folder'),
        );
        return new Response(JSON.stringify({
          files: matched.map(m => ({ id: m.id, name: m.name, mimeType: m.mimeType, size: String(m.bytes?.byteLength ?? 0) })),
        }), { status: 200 });
      }
      if (url.pathname === '/drive/v3/files' && method === 'POST') {
        const meta = JSON.parse(String(init?.body)) as { name: string; parents?: string[] };
        const id = `${owner}-folder-${++seq}-${meta.name}`;
        driveStore.set(id, { id, name: meta.name, mimeType: 'application/vnd.google-apps.folder', parentId: meta.parents?.[0] ?? null, owner });
        return new Response(JSON.stringify({ id, name: meta.name, mimeType: 'application/vnd.google-apps.folder' }), { status: 200 });
      }
      if (url.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
        const fileId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
        const entry = driveStore.get(fileId);
        if (url.searchParams.get('alt') === 'media') {
          return entry?.bytes ? new Response(new Uint8Array(entry.bytes), { status: 200 }) : new Response('Not found', { status: 404 });
        }
        return new Response(JSON.stringify({
          id: fileId,
          name: entry?.name ?? 'claude-mem',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: false,
        }), { status: 200 });
      }
      if (url.pathname.startsWith('/upload/drive/v3/files')) {
        const contentType = String((init?.headers as Record<string, string>)?.['Content-Type'] ?? '');
        const boundary = /boundary=([^\s;]+)/.exec(contentType)?.[1] ?? '';
        const raw = Buffer.from(init?.body as Uint8Array);
        const marker = Buffer.from(`--${boundary}`);
        const firstSep = raw.indexOf(marker);
        const secondSep = raw.indexOf(marker, firstSep + marker.length);
        const endSep = raw.indexOf(Buffer.from(`--${boundary}--`), secondSep);
        const metaPart = raw.subarray(firstSep + marker.length, secondSep).toString('utf8');
        const meta = JSON.parse(metaPart.slice(metaPart.indexOf('\r\n\r\n') + 4, metaPart.lastIndexOf('\r\n'))) as {
          name: string; mimeType: string; parents?: string[];
        };
        const dataPart = raw.subarray(secondSep + marker.length, endSep);
        const bodyBytes = Buffer.from(dataPart.subarray(dataPart.indexOf('\r\n\r\n') + 4, dataPart.length - 2));
        const id = `file-${++seq}`;
        driveStore.set(id, { id, name: meta.name, mimeType: meta.mimeType, parentId: meta.parents?.[0] ?? null, bytes: bodyBytes, owner });
        if (meta.name.startsWith('claude-mem-server-')) {
          uploadedBackups.push({ tokenUsed: auth, name: meta.name });
        } else if (meta.name.startsWith('ops-')) {
          const parsedBatch = JSON.parse(gunzipSync(bodyBytes).toString('utf8')) as { ops: CanonicalWireOp[] };
          uploadedOps.push({ tokenUsed: auth, name: meta.name, ops: parsedBatch.ops });
        }
        return new Response(JSON.stringify({ id, name: meta.name, size: String(bodyBytes.byteLength) }), { status: 200 });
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
      // 1. Callback error returns plain text (no reflected HTML XSS).
      const xssCb = await fetch(`${base}/api/gdrive/oauth/callback?error=${encodeURIComponent('<script>alert(1)</script>')}`);
      expect(xssCb.status).toBe(400);
      expect(xssCb.headers.get('content-type')).toContain('text/plain');

      // 2. Two system:server-cli keys do NOT share one Drive connection.
      const cli1Connect = await fetch(`${base}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyCliOne}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'backup' }),
      });
      const cli1State = new URL(((await cli1Connect.json()) as { authUrl: string }).authUrl).searchParams.get('state')!;
      expect((await fetch(`${base}/api/gdrive/oauth/callback?code=code-for-cli1&state=${encodeURIComponent(cli1State)}`)).status).toBe(200);
      const cli2Status = await (await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyCliTwo}` },
      })).json() as { configured: boolean; accountEmail: string | null };
      expect(cli2Status.configured).toBe(false);
      expect(cli2Status.accountEmail).toBeNull();

      // Mode from connect ('backup') was preserved and blocks sync/run.
      const cli1SyncBlocked = await fetch(`${base}/api/gdrive/sync/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyCliOne}` },
      });
      expect(cli1SyncBlocked.status).toBe(409);

      // 3. Connect user abc & bcf cleanly.
      const abcConnect = await fetch(`${base}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const abcState = new URL(((await abcConnect.json()) as { authUrl: string }).authUrl).searchParams.get('state')!;
      expect((await fetch(`${base}/api/gdrive/oauth/callback?code=code-for-abc&state=${encodeURIComponent(abcState)}`)).status).toBe(200);

      const bcfConnect = await fetch(`${base}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyBcf}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const bcfState = new URL(((await bcfConnect.json()) as { authUrl: string }).authUrl).searchParams.get('state')!;
      expect((await fetch(`${base}/api/gdrive/oauth/callback?code=code-for-bcf&state=${encodeURIComponent(bcfState)}`)).status).toBe(200);

      // Cross-team key with same actorId is forbidden from touching team-abc's connection.
      const crossTeamRes = await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyAbcOtherTeam}` },
      });
      expect(crossTeamRes.status).toBe(403);

      // 4. Status matches GoogleDriveStatusSnapshot shape for Viewer panel.
      const abcStatus = await (await fetch(`${base}/api/gdrive/status`, {
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json() as Record<string, any>;
      expect(abcStatus).toMatchObject({
        configured: true,
        accountEmail: 'abc@gmail.com',
        sync: { enabled: true, deviceId: 'server-user-abc', pending: 0 },
        backup: { enabled: true },
      });

      // 5. Backups & list match `{ snapshots }` contract.
      expect((await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).status).toBe(200);
      expect((await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyBcf}` },
      })).status).toBe(200);
      expect(uploadedBackups).toHaveLength(2);
      const listJson = await (await fetch(`${base}/api/gdrive/backup/list`, {
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json() as { configured: boolean; snapshots: Array<{ id: string; name: string }> };
      expect(listJson.snapshots).toHaveLength(1);

      // 6. Mode 'off' blocks both backup/run and sync/run.
      expect((await fetch(`${base}/api/gdrive/mode`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'off' }),
      })).status).toBe(200);
      expect((await fetch(`${base}/api/gdrive/sync/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).status).toBe(409);
      expect((await fetch(`${base}/api/gdrive/backup/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).status).toBe(409);
      await fetch(`${base}/api/gdrive/mode`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'both' }),
      });

      // 7. Server sync: pushes server observations (with unique decimal IDs), skips pulled Drive echoes, updates edits & deletes.
      // Add a second server observation sharing identical updated_at timestamp with obs-abc-1.
      observations.push({
        id: 'obs-abc-2',
        team_id: 'team-abc',
        project_id: 'proj-abc',
        kind: 'observation',
        content: 'Second ABC memory same timestamp',
        generation_key: 'gen-abc-2',
        metadata: {},
        created_at: new Date(2000),
        updated_at: new Date(2000),
        sync_seq: observations.length + 1,
      });
      // Seed a remote local-device batch with one create, then later an edit and a delete.
      const abcRootId = connections.get('user-abc')!.drive_folder_id!;
      const devicesFolder = { id: 'abc-devices', name: 'devices', mimeType: 'application/vnd.google-apps.folder', parentId: abcRootId, owner: 'abc' };
      const localDev = { id: 'abc-dev-laptop', name: 'laptop-1', mimeType: 'application/vnd.google-apps.folder', parentId: 'abc-devices', owner: 'abc' };
      const localOps = { id: 'abc-dev-ops', name: 'ops', mimeType: 'application/vnd.google-apps.folder', parentId: 'abc-dev-laptop', owner: 'abc' };
      driveStore.set(devicesFolder.id, devicesFolder);
      driveStore.set(localDev.id, localDev);
      driveStore.set(localOps.id, localOps);
      const wireV1 = buildContentOperation({
        kind: 'observation',
        originDeviceId: 'laptop-1',
        originLocalId: '42',
        entityRev: '1',
        payload: {
          memory_session_id: 's-1', project: 'project-team-abc', text: 'v1 text', type: 'discovery',
          title: 'Laptop obs', subtitle: null, facts: [], narrative: 'v1 text', concepts: [],
          files_read: [], files_modified: [], prompt_number: null, discovery_tokens: '0',
          content_hash: null, generated_by_model: null, agent_type: null, agent_id: null,
          metadata: {}, merged_into_project: null, created_at: new Date(3000).toISOString(), created_at_epoch: '3000',
        },
      });
      driveStore.set('laptop-batch-1', {
        id: 'laptop-batch-1', name: 'ops-0000000001-aaaa.json.gz', mimeType: 'application/gzip', parentId: localOps.id, owner: 'abc',
        bytes: gzipSync(Buffer.from(JSON.stringify({ version: 1, deviceId: 'laptop-1', batchSeq: '1', ops: [wireV1] }))),
      });

      const sync1 = await (await fetch(`${base}/api/gdrive/sync/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json() as { pushed: number; pulled: number };
      expect(sync1).toEqual({ success: true, pushed: 2, pulled: 1 });
      const abcOps = uploadedOps.filter(u => u.tokenUsed.includes('at-abc'));
      expect(abcOps[0].ops).toHaveLength(2);
      const id0 = parseCanonicalOperation(abcOps[0].ops[0]).origin_local_id;
      const id1 = parseCanonicalOperation(abcOps[0].ops[1]).origin_local_id;
      expect(id0).not.toBe(id1);

      // Next sync must NOT echo the pulled laptop observation back to Drive!
      const sync2 = await (await fetch(`${base}/api/gdrive/sync/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json() as { pushed: number; pulled: number };
      expect(sync2).toEqual({ success: true, pushed: 0, pulled: 0 });

      // Edit (rev 2) updates existing row in place rather than inserting a duplicate.
      const wireV2 = buildContentOperation({
        kind: 'observation',
        originDeviceId: 'laptop-1',
        originLocalId: '42',
        entityRev: '2',
        payload: {
          memory_session_id: 's-1', project: 'project-team-abc', text: 'v2 edited text', type: 'discovery',
          title: 'Laptop obs', subtitle: null, facts: [], narrative: 'v2 edited text', concepts: [],
          files_read: [], files_modified: [], prompt_number: null, discovery_tokens: '0',
          content_hash: null, generated_by_model: null, agent_type: null, agent_id: null,
          metadata: {}, merged_into_project: null, created_at: new Date(3000).toISOString(), created_at_epoch: '3000',
        },
      });
      driveStore.set('laptop-batch-2', {
        id: 'laptop-batch-2', name: 'ops-0000000002-bbbb.json.gz', mimeType: 'application/gzip', parentId: localOps.id, owner: 'abc',
        bytes: gzipSync(Buffer.from(JSON.stringify({ version: 1, deviceId: 'laptop-1', batchSeq: '2', ops: [wireV2] }))),
      });
      const sync3 = await (await fetch(`${base}/api/gdrive/sync/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}` },
      })).json() as { pushed: number; pulled: number };
      expect(sync3.pulled).toBe(1);
      const expectedGenKey = `gdrive:${parseCanonicalOperation(wireV1).id}`;
      const laptopRows = observations.filter(o => o.generation_key === expectedGenKey);
      expect(laptopRows).toHaveLength(1);
      expect(laptopRows[0].content).toBe('v2 edited text');

      // Delete removes the row from Postgres.
      const wireDel = buildContentOperation({
        kind: 'observation',
        originDeviceId: 'laptop-1',
        originLocalId: '42',
        entityRev: '3',
        deleted: true,
        deletedAt: new Date(4000).toISOString(),
        payload: null,
      });
      driveStore.set('laptop-batch-3', {
        id: 'laptop-batch-3', name: 'ops-0000000003-cccc.json.gz', mimeType: 'application/gzip', parentId: localOps.id, owner: 'abc',
        bytes: gzipSync(Buffer.from(JSON.stringify({ version: 1, deviceId: 'laptop-1', batchSeq: '3', ops: [wireDel] }))),
      });
      await fetch(`${base}/api/gdrive/sync/run`, { method: 'POST', headers: { Authorization: `Bearer ${keyAbc}` } });
      expect(observations.filter(o => o.generation_key === expectedGenKey)).toHaveLength(0);

      // Stale rev-1 insert arriving after rev-3 deletion cannot resurrect deleted memory:
      driveStore.set('laptop-batch-4', {
        id: 'laptop-batch-4', name: 'ops-0000000004-dddd.json.gz', mimeType: 'application/gzip', parentId: localOps.id, owner: 'abc',
        bytes: gzipSync(Buffer.from(JSON.stringify({ version: 1, deviceId: 'laptop-1', batchSeq: '4', ops: [wireV1] }))),
      });
      await fetch(`${base}/api/gdrive/sync/run`, { method: 'POST', headers: { Authorization: `Bearer ${keyAbc}` } });
      expect(observations.filter(o => o.generation_key === expectedGenKey)).toHaveLength(0);

      // Updating an exported server observation advances entityRev ('1' -> '2') so SyncApply accepts it,
      // and late imports with older timestamps still advance sync_seq and get exported.
      const abcObs = observations.find(o => o.id === 'obs-abc-1')!;
      const revBeforeUpdate = uploadedOps
        .filter(u => u.tokenUsed.includes('at-abc'))
        .flatMap(u => u.ops.map(w => parseCanonicalOperation(w)))
        .filter(op => op.kind === 'observation')
        .map(op => op.entity_rev);
      expect(revBeforeUpdate).toEqual(['1', '1']);

      abcObs.content = 'ABC updated memory v2';
      abcObs.updated_at = new Date(500); // older timestamp still gets picked up because sync_seq advances
      abcObs.sync_seq += 100;
      await fetch(`${base}/api/gdrive/sync/run`, { method: 'POST', headers: { Authorization: `Bearer ${keyAbc}` } });
      const exportedAbcObs1Ops = uploadedOps
        .filter(u => u.tokenUsed.includes('at-abc'))
        .flatMap(u => u.ops.map(w => parseCanonicalOperation(w)))
        .filter(op => op.kind === 'observation');
      expect(exportedAbcObs1Ops.map(op => op.entity_rev)).toEqual(['1', '1', '2']);
      expect(exportedAbcObs1Ops[2].payload?.text).toBe('ABC updated memory v2');

      // 8. Disconnect abc leaves bcf connected.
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

  it('refuses Drive operations (503) when no persistent encryption secret is configured, and returns 401 on invalid_grant without hanging', async () => {
    const keyAbc = 'cmem_test_key_nosec_111111111111';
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
    ]);

    const appNoSecret = express();
    appNoSecret.use(express.json());
    new GoogleDriveServerRoutes({
      pool,
      authMode: 'api-key',
      encryptionSecret: '',
      oauthClient: { clientId: 'cid', clientSecret: 'csec' },
    }).setupRoutes(appNoSecret);
    const s1 = appNoSecret.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => s1.once('listening', resolve));
    const port1 = (s1.address() as { port: number }).port;

    const appWithRevoked = express();
    appWithRevoked.use(express.json());
    const routesRevoked = new GoogleDriveServerRoutes({
      pool,
      authMode: 'api-key',
      encryptionSecret: 'persistent-secret-1234567890',
      oauthClient: { clientId: 'cid', clientSecret: 'csec' },
      fetchImpl: async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
    });
    routesRevoked.setupRoutes(appWithRevoked);
    const s2 = appWithRevoked.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => s2.once('listening', resolve));
    const port2 = (s2.address() as { port: number }).port;

    try {
      const noSecRes = await fetch(`http://127.0.0.1:${port1}/api/gdrive/connect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${keyAbc}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(noSecRes.status).toBe(503);

      const { encryptDriveToken } = await import('../../src/services/gdrive/oauth.js');
      connections.set('user-abc', {
        user_id: 'user-abc',
        team_id: 'team-abc',
        project_id: null,
        google_email: 'abc@gmail.com',
        encrypted_refresh_token: encryptDriveToken('rt-revoked', 'persistent-secret-1234567890'),
        drive_folder_id: null,
        mode: 'both',
        state: 'connected',
        last_sync_at: null,
        last_backup_at: null,
        last_error: null,
        sync_cursor_epoch: 0,
        sync_cursor_id: '',
        sync_cursor_seq: 0,
        device_cursors: {},
        created_at: new Date(),
        updated_at: new Date(),
      });
      const listFail = await fetch(`http://127.0.0.1:${port2}/api/gdrive/backup/list`, {
        headers: { Authorization: `Bearer ${keyAbc}` },
      });
      expect(listFail.status).toBe(401);
      expect(connections.get('user-abc')?.state).toBe('paused');
    } finally {
      await new Promise<void>((resolve, reject) => s1.close(err => err ? reject(err) : resolve()));
      await new Promise<void>((resolve, reject) => s2.close(err => err ? reject(err) : resolve()));
    }
  });
});

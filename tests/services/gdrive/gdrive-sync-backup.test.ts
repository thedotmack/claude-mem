import { describe, it, expect, afterEach } from 'bun:test';
import express from 'express';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { openConfiguredSqliteDatabase } from '../../../src/services/sqlite/connection.js';
import { GoogleDriveClient } from '../../../src/services/gdrive/client.js';
import { GoogleDriveSyncService } from '../../../src/services/gdrive/sync.js';
import { GoogleDriveBackupService } from '../../../src/services/gdrive/backup.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { isGoogleDriveConfigured } from '../../../src/shared/gdrive.js';
import { SettingsRoutes } from '../../../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../../../src/shared/paths.js';

interface MockDriveEntry {
  id: string;
  name: string;
  mimeType: string;
  parentId: string | null;
  bytes?: Buffer;
  modifiedTime: string;
  appProperties?: Record<string, string>;
}

/** In-memory Google Drive v3 + OAuth mock simulating one user's personal Drive. */
function createMockDriveFetch(options: { failWithInvalidGrant?: () => boolean } = {}): typeof fetch {
  let seq = 0;
  const entries = new Map<string, MockDriveEntry>();

  const parseQuery = (q: string) => {
    const nameEq = /name = '([^']*)'/.exec(q)?.[1]?.replace(/\\'/g, "'");
    const parentIn = /'([^']*)' in parents/.exec(q)?.[1]?.replace(/\\'/g, "'");
    const foldersOnly = q.includes("mimeType = 'application/vnd.google-apps.folder'");
    const filesOnly = q.includes("mimeType != 'application/vnd.google-apps.folder'");
    const nameContains = /name contains '([^']*)'/.exec(q)?.[1]?.replace(/\\'/g, "'");
    return { nameEq, parentIn, foldersOnly, filesOnly, nameContains };
  };

  const toDriveFileJson = (e: MockDriveEntry) => ({
    id: e.id,
    name: e.name,
    mimeType: e.mimeType,
    size: e.bytes ? String(e.bytes.byteLength) : undefined,
    modifiedTime: e.modifiedTime,
    appProperties: e.appProperties,
  });

  return (async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.href.startsWith('https://oauth2.googleapis.com/token')) {
      if (options.failWithInvalidGrant?.()) {
        return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'revoked' }), { status: 400 });
      }
      return new Response(JSON.stringify({ access_token: 'mock-access-token', expires_in: 3600 }), { status: 200 });
    }

    if (url.pathname.startsWith('/upload/drive/v3/files')) {
      const contentType = String((init?.headers as Record<string, string>)?.['Content-Type'] ?? '');
      const boundary = /boundary=([^\s;]+)/.exec(contentType)?.[1];
      const raw = Buffer.from(init?.body as Uint8Array);
      if (boundary) {
        const marker = Buffer.from(`--${boundary}`);
        const firstSep = raw.indexOf(marker);
        const secondSep = raw.indexOf(marker, firstSep + marker.length);
        const endSep = raw.indexOf(Buffer.from(`--${boundary}--`), secondSep);
        const metaPart = raw.subarray(firstSep + marker.length, secondSep).toString('utf8');
        const metaJsonStart = metaPart.indexOf('\r\n\r\n') + 4;
        const meta = JSON.parse(metaPart.slice(metaJsonStart, metaPart.lastIndexOf('\r\n'))) as {
          name: string;
          mimeType: string;
          parents?: string[];
          appProperties?: Record<string, string>;
        };
        const dataPart = raw.subarray(secondSep + marker.length, endSep);
        const dataStart = dataPart.indexOf('\r\n\r\n') + 4;
        const bodyBytes = Buffer.from(dataPart.subarray(dataStart, dataPart.length - 2));
        const id = `file-${++seq}`;
        const entry: MockDriveEntry = {
          id,
          name: meta.name,
          mimeType: meta.mimeType,
          parentId: meta.parents?.[0] ?? null,
          bytes: bodyBytes,
          modifiedTime: new Date().toISOString(),
          appProperties: meta.appProperties,
        };
        entries.set(id, entry);
        return new Response(JSON.stringify(toDriveFileJson(entry)), { status: 200 });
      }
    }

    if (url.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents?: string[] };
      const id = `folder-${++seq}`;
      const entry: MockDriveEntry = {
        id,
        name: meta.name,
        mimeType: meta.mimeType,
        parentId: meta.parents?.[0] ?? null,
        modifiedTime: new Date().toISOString(),
      };
      entries.set(id, entry);
      return new Response(JSON.stringify(toDriveFileJson(entry)), { status: 200 });
    }

    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = parseQuery(url.searchParams.get('q') ?? '');
      const matched = [...entries.values()].filter(e => {
        if (q.nameEq !== undefined && e.name !== q.nameEq) return false;
        if (q.parentIn !== undefined && e.parentId !== q.parentIn) return false;
        if (q.foldersOnly && e.mimeType !== 'application/vnd.google-apps.folder') return false;
        if (q.filesOnly && e.mimeType === 'application/vnd.google-apps.folder') return false;
        if (q.nameContains && !e.name.includes(q.nameContains)) return false;
        return true;
      });
      return new Response(JSON.stringify({ files: matched.map(toDriveFileJson) }), { status: 200 });
    }

    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (fileMatch) {
      const fileId = decodeURIComponent(fileMatch[1]);
      const entry = entries.get(fileId);
      if (method === 'DELETE') {
        entries.delete(fileId);
        return new Response('', { status: entry ? 204 : 404 });
      }
      if (!entry) return new Response('Not found', { status: 404 });
      if (url.searchParams.get('alt') === 'media') {
        return new Response(new Uint8Array(entry.bytes ?? Buffer.alloc(0)), { status: 200 });
      }
      return new Response(JSON.stringify({ ...toDriveFileJson(entry), trashed: false }), { status: 200 });
    }

    return new Response(`Unhandled mock Drive request: ${method} ${url.pathname}`, { status: 500 });
  }) as typeof fetch;
}

let tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  tempDirs = [];
});

describe('Google Drive optionality, multi-device sync, backup/restore, and secret masking', () => {
  it('defaults to disabled and unconfigured until a user explicitly links Drive', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    expect(defaults.CLAUDE_MEM_GDRIVE_ENABLED).toBe('false');
    expect(defaults.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN).toBe('');
    expect(isGoogleDriveConfigured(defaults)).toBe(false);
    expect(isGoogleDriveConfigured({
      CLAUDE_MEM_GDRIVE_ENABLED: 'true',
      CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: 'rt-user-abc',
      CLAUDE_MEM_GDRIVE_MODE: 'both',
    })).toBe(true);
    expect(isGoogleDriveConfigured({
      CLAUDE_MEM_GDRIVE_ENABLED: 'true',
      CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: 'rt-user-abc',
      CLAUDE_MEM_GDRIVE_MODE: 'off',
    })).toBe(false);
  });

  it('syncs observations from device A to device B via Drive and stays idempotent', async () => {
    const dirA = makeTempDir('cmem-gdrive-a-');
    const dirB = makeTempDir('cmem-gdrive-b-');
    const dbA = openConfiguredSqliteDatabase(join(dirA, 'a.db'));
    const dbB = openConfiguredSqliteDatabase(join(dirB, 'b.db'));
    const storeA = new SessionStore(dbA, { syncOpsEnabled: true });
    const storeB = new SessionStore(dbB, { syncOpsEnabled: true });

    const sessionId = 'mem-session-1';
    storeA.createSDKSession('content-1', 'proj-alpha', 'hello world');
    storeA.updateMemorySessionId(1, sessionId);
    storeA.storeObservation(sessionId, 'proj-alpha', {
      type: 'discovery',
      title: 'Drive Sync Works',
      subtitle: 'Unit test observation',
      facts: ['Stored via Google Drive'],
      narrative: 'Device A created this observation.',
      concepts: ['sync'],
      files_read: [],
      files_modified: ['src/services/gdrive/sync.ts'],
    }, 1, 100);

    const driveFetch = createMockDriveFetch();
    const clientA = new GoogleDriveClient({ clientId: 'cid', refreshToken: 'rt-abc', fetchImpl: driveFetch });
    const clientB = new GoogleDriveClient({ clientId: 'cid', refreshToken: 'rt-abc', fetchImpl: driveFetch });

    const syncA = new GoogleDriveSyncService(dbA, clientA, { deviceId: 'device-a' });
    const syncB = new GoogleDriveSyncService(dbB, clientB, { deviceId: 'device-b' });

    const pushRes = await syncA.syncNow();
    expect(pushRes.pushedOps).toBe(1);
    expect(syncA.status().pending).toBe(0);

    const pullRes = await syncB.syncNow();
    expect(pullRes.pulledOps).toBe(1);

    const obsB = dbB.prepare('SELECT title, project, origin_device_id FROM observations').all() as Array<{
      title: string;
      project: string;
      origin_device_id: string;
    }>;
    expect(obsB).toHaveLength(1);
    expect(obsB[0]).toEqual({ title: 'Drive Sync Works', project: 'proj-alpha', origin_device_id: 'device-a' });

    // Re-running sync on B is idempotent and applies nothing twice.
    const pullAgain = await syncB.syncNow();
    expect(pullAgain.pulledOps).toBe(0);

    storeA.finalizeCachedStatements();
    storeB.finalizeCachedStatements();
    dbA.close();
    dbB.close();
  });

  it('pauses on invalid_grant without stamping rows or triggering inference', async () => {
    const dir = makeTempDir('cmem-gdrive-auth-');
    const db = openConfiguredSqliteDatabase(join(dir, 'db.sqlite'));
    const store = new SessionStore(db, { syncOpsEnabled: true });
    store.createSDKSession('c-1', 'proj-1', 'prompt');
    store.updateMemorySessionId(1, 'm-1');
    store.storeObservation('m-1', 'proj-1', {
      type: 'discovery',
      title: 'Unsynced during outage',
      subtitle: 'Should remain local',
      facts: [],
      narrative: 'Still queued',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0);

    const client = new GoogleDriveClient({
      clientId: 'cid',
      refreshToken: 'rt-revoked',
      fetchImpl: createMockDriveFetch({ failWithInvalidGrant: () => true }),
    });
    const sync = new GoogleDriveSyncService(db, client, { deviceId: 'device-a' });

    await expect(sync.syncNow()).rejects.toThrow(/invalid_grant|refused/i);
    expect(sync.status().state).toBe('paused');
    expect(sync.status().authPaused).toBe(true);
    expect(sync.status().pending).toBe(1);

    store.finalizeCachedStatements();
    db.close();
  });

  it('backs up verified snapshots to Drive with retention and stages restores', async () => {
    const dir = makeTempDir('cmem-gdrive-backup-');
    const dbPath = join(dir, 'claude-mem.db');
    const db = openConfiguredSqliteDatabase(dbPath);
    const store = new SessionStore(db, { syncOpsEnabled: false });
    store.createSDKSession('c-1', 'proj-backup', 'hello');
    store.updateMemorySessionId(1, 'm-1');
    store.storeObservation('m-1', 'proj-backup', {
      type: 'discovery',
      title: 'Snapshot target',
      subtitle: null,
      facts: [],
      narrative: 'Backed up to Drive',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0);
    store.finalizeCachedStatements();
    db.close();

    const backupsDir = join(dir, 'backups', 'auto');
    const pendingRestorePath = join(dir, 'backups', 'restore-pending.json');
    let clock = 1_700_000_000_000;
    const client = new GoogleDriveClient({
      clientId: 'cid',
      refreshToken: 'rt-abc',
      fetchImpl: createMockDriveFetch(),
    });
    const backup = new GoogleDriveBackupService(client, {
      dbPath,
      backupsDir,
      pendingRestorePath,
      deviceId: 'device-a',
      retainCount: 1,
      now: () => (clock += 1000),
    });

    const first = await backup.runNow();
    const second = await backup.runNow();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    const listed = await backup.listRemoteBackups();
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(second!.id);

    const staged = await backup.stageRestoreFromDrive(listed[0].id, listed[0].name);
    expect(existsSync(join(backupsDir, staged.snapshot))).toBe(true);
    const pending = JSON.parse(readFileSync(pendingRestorePath, 'utf8')) as { snapshot: string };
    expect(pending.snapshot).toBe(staged.snapshot);

    const restoredDb = new Database(join(backupsDir, staged.snapshot), { readonly: true });
    const count = restoredDb.query('SELECT COUNT(*) AS n FROM observations').get() as { n: number };
    expect(count.n).toBe(1);
    restoredDb.close();
  });

  it('masks Google Drive secrets on GET /api/settings and blocks HTTP overwrites', async () => {
    const dir = makeTempDir('cmem-gdrive-settings-');
    const settingsPath = join(dir, 'settings.json');
    const originalSettingsPath = paths.settings;
    (paths as { settings: () => string }).settings = () => settingsPath;
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_GDRIVE_ENABLED: 'true',
      CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: '1//super-secret-refresh-token-9999',
      CLAUDE_MEM_GDRIVE_CLIENT_SECRET: 'gocspx-secret-1234',
    }));

    const app = express();
    app.use(express.json());
    new SettingsRoutes({} as any).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}/api/settings`;

    try {
      const getRes = await fetch(baseUrl);
      expect(getRes.status).toBe(200);
      const body = (await getRes.json()) as Record<string, string>;
      expect(body.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN).not.toContain('super-secret');
      expect(body.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN.endsWith('9999')).toBe(true);
      expect(body.CLAUDE_MEM_GDRIVE_CLIENT_SECRET.endsWith('1234')).toBe(true);

      const postRes = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: 'hijacked-token',
          CLAUDE_MEM_GDRIVE_CLIENT_SECRET: 'hijacked-secret',
        }),
      });
      expect(postRes.status).toBe(200);
      const saved = JSON.parse(readFileSync(settingsPath, 'utf8')) as { env?: Record<string, string>; CLAUDE_MEM_GDRIVE_REFRESH_TOKEN?: string };
      expect(saved.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN ?? saved.env?.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN).toBe('1//super-secret-refresh-token-9999');
    } finally {
      (paths as { settings: () => string }).settings = originalSettingsPath;
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  });

  it('advances batchSeq past Drive files after snapshot restore and delivers synced media via Drive reader', async () => {
    const dirA = makeTempDir('cmem-gdrive-seq-a-');
    const dirB = makeTempDir('cmem-gdrive-seq-b-');
    const dbA = openConfiguredSqliteDatabase(join(dirA, 'a.db'));
    const dbB = openConfiguredSqliteDatabase(join(dirB, 'b.db'));
    const storeA = new SessionStore(dbA, { syncOpsEnabled: false });
    // Dynamic activation on first connect without worker restart:
    storeA.setSyncOpsEnabled(true);
    const storeB = new SessionStore(dbB, { syncOpsEnabled: true });

    const driveFetch = createMockDriveFetch();
    const clientA = new GoogleDriveClient({ clientId: 'cid', refreshToken: 'rt-abc', fetchImpl: driveFetch });
    const clientB = new GoogleDriveClient({ clientId: 'cid', refreshToken: 'rt-abc', fetchImpl: driveFetch });

    storeA.createSDKSession('c-1', 'proj-seq', 'hello');
    storeA.updateMemorySessionId(1, 'm-seq-1');
    storeA.storeObservation('m-seq-1', 'proj-seq', {
      type: 'discovery', title: 'Before restore', subtitle: null, facts: [], narrative: 'first',
      concepts: [], files_read: [], files_modified: [],
    }, 1, 0);

    const syncA1 = new GoogleDriveSyncService(dbA, clientA, { deviceId: 'device-a' });
    const syncB = new GoogleDriveSyncService(dbB, clientB, { deviceId: 'device-b' });
    expect((await syncA1.syncNow()).pushedOps).toBe(1);
    expect((await syncB.syncNow()).pulledOps).toBe(1);

    // Simulate snapshot restore rolling local gdrive_push_batch_seq back to 0 on device-a:
    dbA.prepare(`DELETE FROM sync_state WHERE k LIKE 'gdrive_push_batch_seq%'`).run();
    storeA.storeObservation('m-seq-1', 'proj-seq', {
      type: 'discovery', title: 'After restore', subtitle: null, facts: [], narrative: 'second',
      concepts: [], files_read: [], files_modified: [],
    }, 1, 0);
    const syncA2 = new GoogleDriveSyncService(dbA, clientA, { deviceId: 'device-a' });
    await syncA2.syncNow();
    expect((await syncB.syncNow()).pulledOps).toBe(1);

    // Media upload + Drive MediaReplicaReader resolution:
    const { MediaStore } = await import('../../../src/services/media/store.js');
    const { MediaCloudReplicaResolver } = await import('../../../src/services/media/cloud.js');
    const { createHash } = await import('node:crypto');
    const mediaA = new MediaStore(dbA, dirA);
    const mediaB = new MediaStore(dbB, dirB);
    const fakeId = '11111111-1111-4111-8111-111111111111';
    const vBytes = Buffer.from('fake-viewer-webp');
    const lBytes = Buffer.from('fake-llm-webp');
    const metaFor = (b: Buffer) => ({
      sha256: createHash('sha256').update(b).digest('hex'),
      width: 100, height: 100, byteLength: b.byteLength, mimeType: 'image/webp' as const,
    });
    const fs = await import('node:fs');
    fs.mkdirSync(join(dirA, 'media-v1', fakeId), { recursive: true });
    fs.writeFileSync(join(dirA, 'media-v1', fakeId, 'viewer.webp'), vBytes);
    fs.writeFileSync(join(dirA, 'media-v1', fakeId, 'llm.webp'), lBytes);
    dbA.prepare(`
      INSERT INTO media_attachments (id, replay_key, provenance, recipe, state, origin, encoder_version, variants, created_at)
      VALUES (?, 'rk-1', '{}', 'screenshot-v1', 'ready', 'native', 'sharp-0.34.0/vips-8.16.0', ?, ?)
    `).run(fakeId, JSON.stringify({ viewer: metaFor(vBytes), llm: metaFor(lBytes) }), Date.now());

    const syncAMedia = new GoogleDriveSyncService(dbA, clientA, {
      deviceId: 'device-a',
      mediaStore: mediaA,
      mediaUploadsEnabled: () => true,
    });
    expect((await syncAMedia.syncNow()).uploadedMedia).toBe(1);

    dbB.prepare(`
      INSERT INTO media_attachments (id, replay_key, provenance, recipe, state, origin, created_at)
      VALUES (?, 'rk-1', '{}', 'screenshot-v1', 'failed', 'replica', ?)
    `).run(fakeId, Date.now());
    const resolverB = new MediaCloudReplicaResolver(mediaB, syncB.createMediaReplicaReader());
    await resolverB.resolve(fakeId);
    expect(mediaB.getMetadata(fakeId).state).toBe('ready');

    // Switching to a second Google account/folder uploads all historical records from
    // baseline even if Cloud Sync already populated synced_at.
    dbA.prepare(`UPDATE observations SET synced_at = 999999 WHERE origin_device_id IS NULL`).run();
    const driveFetchSecondAccount = createMockDriveFetch();
    const clientSecond = new GoogleDriveClient({ clientId: 'cid', refreshToken: 'rt-second', fetchImpl: driveFetchSecondAccount });
    const folderSecond = await clientSecond.ensureFolder('claude-mem');
    const syncSecond = new GoogleDriveSyncService(dbA, clientSecond, {
      deviceId: 'device-a',
      accountEmail: 'second@gmail.com',
      rootFolderId: folderSecond,
    });
    expect(syncSecond.status().pending).toBeGreaterThanOrEqual(2);
    expect((await syncSecond.syncNow()).pushedOps).toBe(2);
    expect(syncSecond.status().pending).toBe(0);
    // Cloud Sync's synced_at remained untouched:
    const stillStamped = dbA.prepare(`SELECT COUNT(*) AS n FROM observations WHERE synced_at = 999999`).get() as { n: number };
    expect(stillStamped.n).toBe(2);

    storeA.finalizeCachedStatements();
    storeB.finalizeCachedStatements();
    dbA.close();
    dbB.close();
  });
});

import { randomUUID } from 'node:crypto';
import { GDriveAuthError, refreshAccessToken } from './oauth.js';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const MULTIPART_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export interface DriveFileEntry {
  id: string;
  name: string;
  mimeType?: string;
  size?: number;
  modifiedTime?: string;
  appProperties?: Record<string, string>;
}

export interface GoogleDriveClientOptions {
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  /** Optional callback if Google rotates the refresh token. */
  onRefreshTokenRotated?: (nextRefreshToken: string) => void;
  now?: () => number;
}

function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Lightweight Google Drive REST v3 client built on native fetch.
 * Scoped strictly to files/folders created under `drive.file` for one user.
 */
export class GoogleDriveClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private refreshToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly onRefreshTokenRotated?: (nextRefreshToken: string) => void;
  private readonly now: () => number;

  private accessToken: string | null = null;
  private accessTokenExpiresAtMs = 0;
  private refreshing: Promise<string> | null = null;

  constructor(options: GoogleDriveClientOptions) {
    if (!options.clientId.trim() || !options.refreshToken.trim()) {
      throw new GDriveAuthError('Google Drive clientId and refreshToken are required', 'misconfigured');
    }
    this.clientId = options.clientId.trim();
    this.clientSecret = (options.clientSecret ?? '').trim();
    this.refreshToken = options.refreshToken.trim();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.onRefreshTokenRotated = options.onRefreshTokenRotated;
    this.now = options.now ?? Date.now;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.accessToken && this.now() < this.accessTokenExpiresAtMs - 60_000) {
      return this.accessToken;
    }
    if (!this.refreshing) {
      this.refreshing = refreshAccessToken({
        clientId: this.clientId,
        clientSecret: this.clientSecret || undefined,
        refreshToken: this.refreshToken,
        fetchImpl: this.fetchImpl,
      }).then(tokens => {
        this.accessToken = tokens.accessToken;
        this.accessTokenExpiresAtMs = this.now() + tokens.expiresInSec * 1000;
        if (tokens.refreshToken && tokens.refreshToken !== this.refreshToken) {
          this.refreshToken = tokens.refreshToken;
          this.onRefreshTokenRotated?.(tokens.refreshToken);
        }
        return tokens.accessToken;
      }).finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    let token = await this.getAccessToken(false);
    const send = (bearer: string) => this.fetchImpl(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${bearer}`,
      },
      signal: init.signal ?? AbortSignal.timeout(this.requestTimeoutMs),
    });

    let response = await send(token);
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      token = await this.getAccessToken(true);
      response = await send(token);
      if (response.status === 401 || response.status === 403) {
        const body = await response.text().catch(() => '');
        throw new GDriveAuthError(`Google Drive rejected authorization (${response.status}): ${body.slice(0, 200)}`, 'unauthorized', response.status);
      }
    }
    return response;
  }

  async verifyFolderAccess(folderId: string): Promise<DriveFileEntry | null> {
    const url = new URL(`${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}`);
    url.searchParams.set('fields', 'id,name,mimeType,trashed');
    const response = await this.authorizedFetch(url.toString(), { method: 'GET' });
    if (response.status === 404) return null;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Google Drive folder check failed (${response.status}): ${text.slice(0, 200)}`);
    }
    const data = (await response.json()) as DriveFileEntry & { trashed?: boolean };
    if (data.trashed || data.mimeType !== DRIVE_FOLDER_MIME) return null;
    return data;
  }

  async ensureFolder(name: string, parentId?: string): Promise<string> {
    const escaped = escapeDriveQueryString(name);
    const parts = [
      `name = '${escaped}'`,
      `mimeType = '${DRIVE_FOLDER_MIME}'`,
      'trashed = false',
    ];
    if (parentId) {
      parts.push(`'${escapeDriveQueryString(parentId)}' in parents`);
    }
    const url = new URL(`${DRIVE_API_BASE}/files`);
    url.searchParams.set('q', parts.join(' and '));
    url.searchParams.set('fields', 'files(id,name,mimeType)');
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('spaces', 'drive');

    const listRes = await this.authorizedFetch(url.toString(), { method: 'GET' });
    if (!listRes.ok) {
      const text = await listRes.text().catch(() => '');
      throw new Error(`Google Drive folder lookup failed (${listRes.status}): ${text.slice(0, 200)}`);
    }
    const listData = (await listRes.json()) as { files?: DriveFileEntry[] };
    const existing = listData.files?.[0];
    if (existing?.id) return existing.id;

    const createRes = await this.authorizedFetch(`${DRIVE_API_BASE}/files?fields=id,name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: DRIVE_FOLDER_MIME,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    if (!createRes.ok) {
      const text = await createRes.text().catch(() => '');
      throw new Error(`Google Drive folder create failed (${createRes.status}): ${text.slice(0, 200)}`);
    }
    const created = (await createRes.json()) as { id?: string };
    if (!created.id) throw new Error('Google Drive folder create returned no id');
    return created.id;
  }

  async listFiles(parentId: string, options: { foldersOnly?: boolean; filesOnly?: boolean; namePrefix?: string } = {}): Promise<DriveFileEntry[]> {
    const clauses = [
      `'${escapeDriveQueryString(parentId)}' in parents`,
      'trashed = false',
    ];
    if (options.foldersOnly) clauses.push(`mimeType = '${DRIVE_FOLDER_MIME}'`);
    if (options.filesOnly) clauses.push(`mimeType != '${DRIVE_FOLDER_MIME}'`);
    if (options.namePrefix) clauses.push(`name contains '${escapeDriveQueryString(options.namePrefix)}'`);

    const all: DriveFileEntry[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(`${DRIVE_API_BASE}/files`);
      url.searchParams.set('q', clauses.join(' and '));
      url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,modifiedTime,appProperties)');
      url.searchParams.set('pageSize', '200');
      url.searchParams.set('orderBy', 'name');
      url.searchParams.set('spaces', 'drive');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await this.authorizedFetch(url.toString(), { method: 'GET' });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Google Drive list failed (${res.status}): ${text.slice(0, 200)}`);
      }
      const page = (await res.json()) as {
        nextPageToken?: string;
        files?: Array<Omit<DriveFileEntry, 'size'> & { size?: string | number }>;
      };
      for (const item of page.files ?? []) {
        all.push({
          ...item,
          size: item.size !== undefined ? Number(item.size) : undefined,
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    return options.namePrefix
      ? all.filter(item => item.name.startsWith(options.namePrefix!))
      : all;
  }

  async findFile(name: string, parentId: string): Promise<DriveFileEntry | null> {
    const url = new URL(`${DRIVE_API_BASE}/files`);
    url.searchParams.set('q', `name = '${escapeDriveQueryString(name)}' and '${escapeDriveQueryString(parentId)}' in parents and trashed = false`);
    url.searchParams.set('fields', 'files(id,name,mimeType,size,modifiedTime,appProperties)');
    url.searchParams.set('pageSize', '1');
    url.searchParams.set('spaces', 'drive');
    const res = await this.authorizedFetch(url.toString(), { method: 'GET' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Google Drive findFile failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as { files?: Array<Omit<DriveFileEntry, 'size'> & { size?: string | number }> };
    const found = data.files?.[0];
    if (!found) return null;
    return { ...found, size: found.size !== undefined ? Number(found.size) : undefined };
  }

  async uploadFile(input: {
    name: string;
    parentId: string;
    mimeType: string;
    body: Buffer | Uint8Array | string;
    existingFileId?: string;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileEntry> {
    const bytes = typeof input.body === 'string' ? Buffer.from(input.body, 'utf8') : Buffer.from(input.body);
    if (bytes.byteLength <= MULTIPART_THRESHOLD_BYTES) {
      return this.uploadMultipart({ ...input, bytes });
    }
    return this.uploadResumable({ ...input, bytes });
  }

  private async uploadMultipart(input: {
    name: string;
    parentId: string;
    mimeType: string;
    bytes: Buffer;
    existingFileId?: string;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileEntry> {
    const boundary = `cmem_${randomUUID().replace(/-/g, '')}`;
    const metadata: Record<string, unknown> = {
      name: input.name,
      mimeType: input.mimeType,
      ...(input.appProperties ? { appProperties: input.appProperties } : {}),
    };
    if (!input.existingFileId) metadata.parents = [input.parentId];

    const head = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`
      + `--${boundary}\r\nContent-Type: ${input.mimeType}\r\n\r\n`,
      'utf8',
    );
    const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
    const payload = Buffer.concat([head, input.bytes, tail]);

    const target = input.existingFileId
      ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(input.existingFileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,appProperties`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,appProperties`;
    const res = await this.authorizedFetch(target, {
      method: input.existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(payload.byteLength),
      },
      body: payload,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Google Drive multipart upload failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const created = (await res.json()) as Omit<DriveFileEntry, 'size'> & { size?: string | number };
    return { ...created, size: created.size !== undefined ? Number(created.size) : input.bytes.byteLength };
  }

  private async uploadResumable(input: {
    name: string;
    parentId: string;
    mimeType: string;
    bytes: Buffer;
    existingFileId?: string;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileEntry> {
    const metadata: Record<string, unknown> = {
      name: input.name,
      mimeType: input.mimeType,
      ...(input.appProperties ? { appProperties: input.appProperties } : {}),
    };
    if (!input.existingFileId) metadata.parents = [input.parentId];

    const startUrl = input.existingFileId
      ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(input.existingFileId)}?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,appProperties`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,appProperties`;

    const initRes = await this.authorizedFetch(startUrl, {
      method: input.existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': input.mimeType,
        'X-Upload-Content-Length': String(input.bytes.byteLength),
      },
      body: JSON.stringify(metadata),
    });
    if (!initRes.ok) {
      const text = await initRes.text().catch(() => '');
      throw new Error(`Google Drive resumable upload init failed (${initRes.status}): ${text.slice(0, 200)}`);
    }
    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) throw new Error('Google Drive resumable upload did not return Location header');

    const putRes = await this.fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': input.mimeType,
        'Content-Length': String(input.bytes.byteLength),
      },
      body: new Uint8Array(input.bytes),
      signal: AbortSignal.timeout(Math.max(this.requestTimeoutMs, 180_000)),
    });
    if (!putRes.ok) {
      const text = await putRes.text().catch(() => '');
      throw new Error(`Google Drive resumable upload PUT failed (${putRes.status}): ${text.slice(0, 200)}`);
    }
    const uploaded = (await putRes.json()) as Omit<DriveFileEntry, 'size'> & { size?: string | number };
    return { ...uploaded, size: uploaded.size !== undefined ? Number(uploaded.size) : input.bytes.byteLength };
  }

  async downloadFile(fileId: string): Promise<Buffer> {
    const res = await this.authorizedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`, {
      method: 'GET',
      signal: AbortSignal.timeout(Math.max(this.requestTimeoutMs, 180_000)),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Google Drive download failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async deleteFile(fileId: string): Promise<void> {
    const res = await this.authorizedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new Error(`Google Drive delete failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }
}

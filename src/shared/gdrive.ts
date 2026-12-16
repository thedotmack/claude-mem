import type { SettingsDefaults } from './SettingsDefaultsManager.js';

/**
 * Per-user Google Drive connection state.
 *
 * State machine (writer: GoogleDriveSyncService / GoogleDriveBackupService / GoogleDriveServerService):
 *   unconfigured ──connect──> connected ──cycle──> syncing ──ok──> connected
 *                                 │                    │
 *                              invalid_grant/401     network/5xx
 *                                 ▼                    ▼
 *                               paused                 error ──retry ok──> connected
 */
export const GDRIVE_STATES = ['unconfigured', 'connected', 'syncing', 'paused', 'error'] as const;
export type GDriveState = (typeof GDRIVE_STATES)[number];

export const GDRIVE_STATE_LABELS: Record<GDriveState, string> = {
  unconfigured: 'Not connected',
  connected: 'Connected',
  syncing: 'Syncing',
  paused: 'Reconnect required',
  error: 'Temporary error',
};

/**
 * How a user's linked Google Drive is used once connected.
 * Off keeps credentials dormant; backup stores DB/media snapshots; sync runs
 * per-device canonical op-log replication; both runs both.
 */
export const GDRIVE_MODES = ['both', 'sync', 'backup', 'off'] as const;
export type GDriveMode = (typeof GDRIVE_MODES)[number];

export const GDRIVE_MODE_LABELS: Record<GDriveMode, string> = {
  both: 'Sync + Backups (multi-device sync and snapshots)',
  sync: 'Multi-device sync only',
  backup: 'Snapshot backups only',
  off: 'Paused (keep account linked, do not sync or back up)',
};

/**
 * Narrow Google Drive scope: claude-mem only accesses the folders and files it
 * creates inside the user's own Drive, never arbitrary Drive files.
 */
export const GDRIVE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

export const GDRIVE_ROOT_FOLDER_NAME = 'claude-mem';
export const DEFAULT_GDRIVE_SYNC_INTERVAL_SEC = 60;
export const GDRIVE_SYNC_INTERVAL_MIN_SEC = 15;
export const GDRIVE_SYNC_INTERVAL_MAX_SEC = 3600;

/**
 * Optional app-level Google OAuth client ID injected at build time or via
 * CLAUDE_MEM_GDRIVE_APP_CLIENT_ID / CLAUDE_MEM_GDRIVE_CLIENT_ID. Each user still
 * signs into their own personal Google account; the app never provisions shared
 * Drive storage.
 */
declare const __DEFAULT_GDRIVE_CLIENT_ID__: string | undefined;
declare const __DEFAULT_GDRIVE_CLIENT_SECRET__: string | undefined;
const BUILTIN_APP_GDRIVE_CLIENT_ID = typeof __DEFAULT_GDRIVE_CLIENT_ID__ !== 'undefined'
  ? __DEFAULT_GDRIVE_CLIENT_ID__
  : '';
const BUILTIN_APP_GDRIVE_CLIENT_SECRET = typeof __DEFAULT_GDRIVE_CLIENT_SECRET__ !== 'undefined'
  ? __DEFAULT_GDRIVE_CLIENT_SECRET__
  : '';

export interface GDriveOAuthClientConfig {
  clientId: string;
  clientSecret: string;
  source: 'user' | 'app' | 'none';
}

export type GDriveSettingKeys = Pick<SettingsDefaults,
  | 'CLAUDE_MEM_GDRIVE_ENABLED'
  | 'CLAUDE_MEM_GDRIVE_MODE'
  | 'CLAUDE_MEM_GDRIVE_CLIENT_ID'
  | 'CLAUDE_MEM_GDRIVE_CLIENT_SECRET'
  | 'CLAUDE_MEM_GDRIVE_REFRESH_TOKEN'
  | 'CLAUDE_MEM_GDRIVE_ACCOUNT_EMAIL'
  | 'CLAUDE_MEM_GDRIVE_FOLDER_ID'
  | 'CLAUDE_MEM_GDRIVE_SYNC_INTERVAL_SEC'
>;

/**
 * Resolve Google OAuth client credentials. User/settings override takes
 * precedence over app-level defaults so any self-hoster can supply their own
 * Google Cloud OAuth app, while standard installs can use the app Client ID.
 */
export function resolveGDriveOAuthClientConfig(
  settings?: Partial<Pick<GDriveSettingKeys, 'CLAUDE_MEM_GDRIVE_CLIENT_ID' | 'CLAUDE_MEM_GDRIVE_CLIENT_SECRET'>>,
  env: NodeJS.ProcessEnv = process.env,
): GDriveOAuthClientConfig {
  const userClientId = (settings?.CLAUDE_MEM_GDRIVE_CLIENT_ID ?? '').trim();
  const userClientSecret = (settings?.CLAUDE_MEM_GDRIVE_CLIENT_SECRET ?? '').trim();
  if (userClientId) {
    return { clientId: userClientId, clientSecret: userClientSecret, source: 'user' };
  }
  const envClientId = (env.CLAUDE_MEM_GDRIVE_CLIENT_ID ?? env.CLAUDE_MEM_GDRIVE_APP_CLIENT_ID ?? '').trim();
  const envClientSecret = (env.CLAUDE_MEM_GDRIVE_CLIENT_SECRET ?? env.CLAUDE_MEM_GDRIVE_APP_CLIENT_SECRET ?? '').trim();
  if (envClientId) {
    return { clientId: envClientId, clientSecret: envClientSecret, source: 'app' };
  }
  if (BUILTIN_APP_GDRIVE_CLIENT_ID.trim()) {
    return {
      clientId: BUILTIN_APP_GDRIVE_CLIENT_ID.trim(),
      clientSecret: envClientSecret || BUILTIN_APP_GDRIVE_CLIENT_SECRET.trim(),
      source: 'app',
    };
  }
  return { clientId: '', clientSecret: '', source: 'none' };
}

export function parseGDriveMode(raw: unknown): GDriveMode {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if ((GDRIVE_MODES as readonly string[]).includes(trimmed)) {
      return trimmed as GDriveMode;
    }
  }
  return 'both';
}

export function parseGDriveSyncIntervalMs(raw: unknown): number {
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_GDRIVE_SYNC_INTERVAL_SEC * 1000;
  const clamped = Math.min(GDRIVE_SYNC_INTERVAL_MAX_SEC, Math.max(GDRIVE_SYNC_INTERVAL_MIN_SEC, Math.round(parsed)));
  return clamped * 1000;
}

export function isGoogleDriveConfigured(
  settings: Partial<Pick<GDriveSettingKeys, 'CLAUDE_MEM_GDRIVE_ENABLED' | 'CLAUDE_MEM_GDRIVE_REFRESH_TOKEN' | 'CLAUDE_MEM_GDRIVE_MODE'>>,
): boolean {
  return settings.CLAUDE_MEM_GDRIVE_ENABLED === 'true'
    && (settings.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN ?? '').trim() !== ''
    && parseGDriveMode(settings.CLAUDE_MEM_GDRIVE_MODE) !== 'off';
}

export function isGoogleDriveSyncEnabled(
  settings: Partial<Pick<GDriveSettingKeys, 'CLAUDE_MEM_GDRIVE_ENABLED' | 'CLAUDE_MEM_GDRIVE_REFRESH_TOKEN' | 'CLAUDE_MEM_GDRIVE_MODE'>>,
): boolean {
  if (!isGoogleDriveConfigured(settings)) return false;
  const mode = parseGDriveMode(settings.CLAUDE_MEM_GDRIVE_MODE);
  return mode === 'sync' || mode === 'both';
}

export function isGoogleDriveBackupEnabled(
  settings: Partial<Pick<GDriveSettingKeys, 'CLAUDE_MEM_GDRIVE_ENABLED' | 'CLAUDE_MEM_GDRIVE_REFRESH_TOKEN' | 'CLAUDE_MEM_GDRIVE_MODE'>>,
): boolean {
  if (!isGoogleDriveConfigured(settings)) return false;
  const mode = parseGDriveMode(settings.CLAUDE_MEM_GDRIVE_MODE);
  return mode === 'backup' || mode === 'both';
}

export interface GoogleDriveStatusSnapshot {
  configured: boolean;
  state: GDriveState;
  mode: GDriveMode;
  accountEmail: string | null;
  folderId: string | null;
  oauthClientConfigured: boolean;
  sync: {
    enabled: boolean;
    deviceId: string | null;
    pending: number;
    lastSyncAt: number | null;
    lastError: string | null;
  };
  backup: {
    enabled: boolean;
    lastBackupAt: number | null;
    remoteSnapshotCount: number | null;
    lastError: string | null;
  };
  lastError: string | null;
}

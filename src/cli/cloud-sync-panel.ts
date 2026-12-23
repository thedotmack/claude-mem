import { spawn, spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import panelFailures from '../../plugin/skills/cloud-sync/scripts/panel-failures.json';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import {
  getOrCreateAnonymousDistinctId,
  getTelemetryConfigPath,
  loadTelemetryConfig,
  resolveTelemetryConsent,
} from '../services/telemetry/consent.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { settingsTarget } from '../shared/settings-document.js';
import { shouldTrackProject } from '../shared/should-track-project.js';
import {
  CONNECT_AGENTS_URL,
  parseCloudSyncAccountStatus,
  trialDaysLeft,
  type CloudSyncAccountStatus,
} from '../shared/sync-status-line.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import type { NormalizedHookInput } from './types.js';

export const ADD_CARD_URL = 'https://cmem.ai/add-card';
export const CONNECT_URL = CONNECT_AGENTS_URL;

const DAY_MS = 86_400_000;
const LEASE_TTL_MS = 75_000;
const LEASE_RENEW_INTERVAL_MS = 15_000;
const WRAPPED_PENDING_TTL_MS = 75_000;
const WRAPPED_EVENT_WINDOW_MS = DAY_MS;
const MAX_IMPRESSIONS = 3;
const STARTUP_WATCHDOG_MS = 20_000;
const OPEN_URL_TIMEOUT_MS = 5_500;
const PR770_TRIAL_END_THRESHOLD_MS = Date.parse('2027-01-20T21:14:24Z');
const MONTHS_UTC = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export type CloudSyncPanelIde = 'claude-code' | 'codex';
export type CloudSyncPanelClientLabel = 'Claude' | 'Codex';
export type CloudSyncPanelHost =
  | 'com.anthropic.claudefordesktop'
  | 'com.openai.codex'
  | 'Claude'
  | 'Codex';
export type HeaderArm = 'H1' | 'H2';
export type CtaArm = 'keep_syncing' | 'add_card';
export type PanelTrack = 'billing' | 'connect';
export type RunwayBucket = 'le_10d' | 'd11_14' | 'gt_14d';
export type MemoryBucket = '0' | '1_49' | '50_199' | '200_999' | '1000_plus';
export type TrialEra = 'pre_pr770' | 'post_pr770';
export type DeliveryOutcome =
  | 'visible'
  | 'suppressed_kill_switch'
  | 'suppressed_host'
  | 'suppressed_ineligible'
  | 'suppressed_wrapped_collision'
  | 'suppressed_cooldown'
  | 'suppressed_cap'
  | 'in_flight'
  | 'not_foreground'
  | 'no_window'
  | 'not_visible'
  | 'helper_failed'
  | 'superseded';
export type ActionOutcome = 'cta' | 'billing' | 'dismiss' | 'shown';

export interface ResolvedCloudSyncPanelHost {
  host: CloudSyncPanelHost;
  ide: CloudSyncPanelIde;
  clientLabel: CloudSyncPanelClientLabel;
}

export interface CloudSyncPanelBullet {
  bold: string;
  rest: string;
}

export interface CloudSyncPanelPayload {
  host: 'com.anthropic.claudefordesktop' | 'com.openai.codex';
  clientLabel: CloudSyncPanelClientLabel;
  track: PanelTrack;
  headerArm: HeaderArm | null;
  ctaArm: CtaArm | null;
  headline: string;
  bullets: [CloudSyncPanelBullet, CloudSyncPanelBullet, CloudSyncPanelBullet];
  footerPrefix: string;
  billingLinkLabel: string | null;
  footerSuffix: string;
  ctaLabel: string;
  dismissLabel: string;
  markPath: string;
  parentId: number;
}

export interface StickyArms {
  header_arm: HeaderArm;
  cta_arm: CtaArm;
}

export interface NativePanelProcess extends EventEmitter {
  stdin: NodeJS.WritableStream | null;
  stdout: NodeJS.ReadableStream | null;
  pid?: number;
  kill(): boolean | void;
}

export interface WaitForPanelResult {
  choice?: string;
  category?: string;
}

export interface ScheduleCloudSyncPanelDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  dataDir?: string;
  homeDir?: string;
  hookEntryPath?: string;
  shouldTrack?: (cwd: string) => boolean;
  spawnImpl?: typeof spawn;
}

export interface RunCloudSyncPanelDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  dataDir?: string;
  homeDir?: string;
  scriptsDir?: string;
  assetsDir?: string;
  now?: () => number;
  drawArm?: () => number;
  showNative?: (
    startArgs: {
      executable: string;
      args: string[];
      cwd: string;
      requireStart: boolean;
      payload?: CloudSyncPanelPayload;
    },
    alive: () => boolean,
    displayed: () => void,
  ) => Promise<WaitForPanelResult>;
  captureEvent?: (
    event: string,
    props: Record<string, unknown>,
    opts: { bypassVolume: true },
  ) => Promise<void>;
  openUrl?: (url: string, platform: NodeJS.Platform, dataDir: string) => void;
}

const FAILURE_CATEGORIES = new Set<string>(Object.values(panelFailures));
const PANEL_ACTIONS = new Set<string>(['cta', 'billing', 'dismiss', 'shown']);
const STARTUP_FAILURES = new Map<string, string>([
  ['failed load', panelFailures.wpfLoad],
  ['failed layout', panelFailures.wpfLayout],
  ['failed window', panelFailures.wpfWindow],
]);

const B1_BULLETS: [CloudSyncPanelBullet, CloudSyncPanelBullet, CloudSyncPanelBullet] = [
  {
    bold: 'Stop re-teaching every AI how you think',
    rest: ' — your rules, style, and preferences follow you automatically',
  },
  {
    bold: 'One searchable timeline across all your agents',
    rest: ' — review every decision and fix in Work View from any browser or phone',
  },
  {
    bold: 'Own your memory across whatever AI comes next',
    rest: ' — months of context never stay trapped inside one app or laptop',
  },
];

const TRACK2_BULLETS: [CloudSyncPanelBullet, CloudSyncPanelBullet, CloudSyncPanelBullet] = [
  {
    bold: "Sync this computer's local memories",
    rest: ' — link this install so your work is backed up to Cloud Sync',
  },
  {
    bold: 'Share context across every agent',
    rest: ' — search the same timeline in Claude, Codex, ChatGPT, and Work View',
  },
  {
    bold: 'Takes less than a minute',
    rest: ' — approve this device in your browser to start syncing automatically',
  },
];

const SCHEMA_SQL = `
PRAGMA busy_timeout=25;
CREATE TABLE IF NOT EXISTS arms (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  header_arm TEXT NOT NULL CHECK (header_arm IN ('H1', 'H2')),
  cta_arm TEXT NOT NULL CHECK (cta_arm IN ('keep_syncing', 'add_card')),
  assigned_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token TEXT NOT NULL,
  stamp INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS track_state (
  track TEXT PRIMARY KEY CHECK (track IN ('billing', 'connect')),
  trial_ends_at TEXT,
  impression_count INTEGER NOT NULL DEFAULT 0,
  last_shown_at INTEGER,
  snooze_until INTEGER,
  stopped_at INTEGER
);
CREATE TABLE IF NOT EXISTS impressions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  track TEXT NOT NULL CHECK (track IN ('billing', 'connect')),
  outcome TEXT NOT NULL CHECK (outcome IN ('cta', 'billing', 'dismiss', 'shown')),
  shown_at INTEGER NOT NULL,
  trial_ends_at TEXT
);
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readSettingsTargetForDir(dir: string): { ok: boolean; target: Record<string, unknown> } {
  try {
    const raw = readFileSync(join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return { ok: false, target: {} };
    return { ok: true, target: settingsTarget(parsed) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: true, target: {} };
    }
    return { ok: false, target: {} };
  }
}

function resolveEnvOrSettingsString(
  key: string,
  env: NodeJS.ProcessEnv,
  dataDir: string,
  homeDir: string,
): { ok: boolean; value: string | undefined } {
  const envVal = env[key];
  if (envVal !== undefined && String(envVal).trim() !== '') {
    return { ok: true, value: String(envVal).trim() };
  }
  const candidateDirs = Array.from(new Set([dataDir, join(homeDir, '.claude-mem')]));
  for (const dir of candidateDirs) {
    const loaded = readSettingsTargetForDir(dir);
    if (!loaded.ok) return { ok: false, value: undefined };
    const settingVal = loaded.target[key];
    if (settingVal !== undefined && String(settingVal).trim() !== '') {
      return { ok: true, value: String(settingVal).trim() };
    }
  }
  return { ok: true, value: undefined };
}

function isDisabledFlag(value: string | undefined): boolean {
  return value !== undefined && /^(off|false|0)$/i.test(value);
}

function isEnabledFlag(value: string | undefined): boolean {
  return value !== undefined && /^(on|true|1)$/i.test(value);
}

export function isCloudSyncPanelEnabled(
  osPlatform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  dataDir: string = resolveDataDir(),
  homeDir: string = homedir(),
): boolean {
  if (osPlatform !== 'darwin' && osPlatform !== 'win32') return false;
  if (env.CI || env.SSH_TTY || env.SSH_CONNECTION) return false;

  const announcements = resolveEnvOrSettingsString('CLAUDE_MEM_ANNOUNCEMENTS', env, dataDir, homeDir);
  if (!announcements.ok || isDisabledFlag(announcements.value)) return false;

  const globalFlag = resolveEnvOrSettingsString('CLAUDE_MEM_CLOUD_SYNC_PANEL', env, dataDir, homeDir);
  if (!globalFlag.ok || isDisabledFlag(globalFlag.value)) return false;

  if (osPlatform === 'win32') {
    const winFlag = resolveEnvOrSettingsString('CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS', env, dataDir, homeDir);
    return winFlag.ok && isEnabledFlag(winFlag.value);
  }
  return true;
}

export function resolveCloudSyncPanelHost(
  platformInput: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  osPlatform: NodeJS.Platform = process.platform,
): ResolvedCloudSyncPanelHost | null {
  let ide: CloudSyncPanelIde;
  let clientLabel: CloudSyncPanelClientLabel;
  if (platformInput === 'claude-code' || platformInput === 'claude') {
    ide = 'claude-code';
    clientLabel = 'Claude';
  } else if (platformInput === 'codex') {
    ide = 'codex';
    clientLabel = 'Codex';
  } else {
    return null;
  }

  if (osPlatform === 'darwin') {
    if (
      ide === 'claude-code' &&
      (env.__CFBundleIdentifier === 'com.anthropic.claudefordesktop' ||
        env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop')
    ) {
      return { host: 'com.anthropic.claudefordesktop', ide, clientLabel };
    }
    if (
      ide === 'codex' &&
      (env.__CFBundleIdentifier === 'com.openai.codex' ||
        env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE === 'Codex Desktop')
    ) {
      return { host: 'com.openai.codex', ide, clientLabel };
    }
    return null;
  }

  if (osPlatform === 'win32') {
    if (ide === 'claude-code' && env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop') {
      return { host: 'Claude', ide, clientLabel };
    }
    if (ide === 'codex' && env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE === 'Codex Desktop') {
      return { host: 'Codex', ide, clientLabel };
    }
    return null;
  }

  return null;
}

function validateCliHost(
  hostArg: string | undefined,
  ideArg: string | undefined,
  osPlatform: NodeJS.Platform,
): ResolvedCloudSyncPanelHost | null {
  let ide: CloudSyncPanelIde | null = null;
  if (ideArg === 'claude-code' || ideArg === 'claude') ide = 'claude-code';
  else if (ideArg === 'codex') ide = 'codex';
  else if (hostArg === 'com.anthropic.claudefordesktop' || hostArg === 'Claude') ide = 'claude-code';
  else if (hostArg === 'com.openai.codex' || hostArg === 'Codex') ide = 'codex';

  if (!ide) return null;
  const clientLabel: CloudSyncPanelClientLabel = ide === 'codex' ? 'Codex' : 'Claude';

  if (osPlatform === 'darwin') {
    const expected: CloudSyncPanelHost =
      ide === 'codex' ? 'com.openai.codex' : 'com.anthropic.claudefordesktop';
    return hostArg === expected ? { host: expected, ide, clientLabel } : null;
  }
  if (osPlatform === 'win32') {
    const expected: CloudSyncPanelHost = ide === 'codex' ? 'Codex' : 'Claude';
    return hostArg === expected ? { host: expected, ide, clientLabel } : null;
  }
  return null;
}

export function scheduleCloudSyncPanel(
  input: NormalizedHookInput,
  event: string,
  deps: ScheduleCloudSyncPanelDeps = {},
): void {
  const osPlatform = deps.platform ?? process.platform;
  if (osPlatform !== 'darwin' && osPlatform !== 'win32') return;

  const isClaudeCompact =
    (input.platform === 'claude-code' || input.platform === 'claude') &&
    event === 'context' &&
    (input.sessionSource === 'compact' || input.hookEventName === 'PostCompaction');
  const isCodexCompact = input.platform === 'codex' && event === 'post-compact';
  if (!isClaudeCompact && !isCodexCompact) return;

  if (
    input.agentId ||
    input.agentType ||
    input.agentTranscriptPath ||
    input.reviewOnly ||
    input.toolTargetIsRemote ||
    input.hookDeadlineAt !== undefined
  ) {
    return;
  }

  const shouldTrack = deps.shouldTrack ?? shouldTrackProject;
  if (!shouldTrack(input.cwd)) return;

  const env = deps.env ?? process.env;
  const dataDir = deps.dataDir ?? resolveDataDir();
  const homeDir = deps.homeDir ?? homedir();
  if (!isCloudSyncPanelEnabled(osPlatform, env, dataDir, homeDir)) return;

  const resolvedHost = resolveCloudSyncPanelHost(input.platform, env, osPlatform);
  if (!resolvedHost) return;

  const hookEntryPath = deps.hookEntryPath ?? join(__dirname, 'hook-service.cjs');
  if (!existsSync(hookEntryPath)) return;

  try {
    mkdirSync(dataDir, { recursive: true });
    const spawnImpl = deps.spawnImpl ?? spawn;
    const child = spawnImpl(
      process.execPath,
      ['--no-env-file', hookEntryPath, '--cloud-sync-panel', resolvedHost.host, resolvedHost.ide, 'compact'],
      {
        cwd: dataDir,
        env: sanitizeEnv({ ...env, CLAUDE_MEM_DATA_DIR: dataDir }),
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      },
    );
    child.on('error', () => {});
    child.unref();
  } catch {
    // Detached panel scheduling must never interfere with hook execution.
  }
}

export function cloudSyncTelemetryPermitted(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    if (env.CI || env.CMEM_CLOUD_SYNC_NO_OPEN === '1') return false;
    let config = loadTelemetryConfig();
    if (!config && existsSync(getTelemetryConfigPath())) {
      config = loadTelemetryConfig();
      if (!config) return false;
    }
    return resolveTelemetryConsent(env, config);
  } catch {
    return false;
  }
}

export function readCachedAccountStatus(
  dataDir: string,
  expectedUserId?: string,
): CloudSyncAccountStatus | null {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'cloud-sync-account.json'), 'utf8')) as {
      userId?: unknown;
      status?: unknown;
    };
    if (expectedUserId !== undefined) {
      const trimmedExpected = expectedUserId.trim();
      if (!trimmedExpected || typeof raw?.userId !== 'string' || raw.userId.trim() !== trimmedExpected) {
        return null;
      }
    }
    return parseCloudSyncAccountStatus(raw?.status);
  } catch {
    return null;
  }
}

export function isTrack1BillingEligible(status: CloudSyncAccountStatus, now: number): boolean {
  if (status.plan !== 'trial' || !status.trial) return false;
  if (status.trial.cardSaved) return false;
  if (status.trial.addCardUrl === null) return false;
  const endsMs = Date.parse(status.trial.endsAt);
  if (!Number.isFinite(endsMs) || endsMs <= now) return false;
  if (status.memories === null || status.memories < 50) return false;
  if (status.devices !== null && status.devices <= 0) return false;
  return true;
}

export function isTrack2ConnectEligible(status: CloudSyncAccountStatus): boolean {
  if (status.plan !== 'trial' && status.plan !== 'paid' && status.plan !== 'included') {
    return false;
  }
  if (status.memories !== null && status.memories >= 50 && (status.devices === null || status.devices > 0)) {
    return false;
  }
  return status.memories === 0 || status.devices === 0;
}

export function resolvePanelTrack(status: CloudSyncAccountStatus, now: number): PanelTrack | null {
  if (isTrack2ConnectEligible(status)) return 'connect';
  if (isTrack1BillingEligible(status, now)) return 'billing';
  return null;
}

export function getRunwayBucket(endsAt: string, now: number): RunwayBucket {
  const daysLeft = Math.ceil((Date.parse(endsAt) - now) / DAY_MS);
  if (daysLeft <= 10) return 'le_10d';
  if (daysLeft <= 14) return 'd11_14';
  return 'gt_14d';
}

export function getMemoryBucket(memories: number | null): MemoryBucket | undefined {
  if (memories === null) return undefined;
  if (memories === 0) return '0';
  if (memories <= 49) return '1_49';
  if (memories <= 199) return '50_199';
  if (memories <= 999) return '200_999';
  return '1000_plus';
}

export function getTrialEra(endsAt: string): TrialEra {
  return Date.parse(endsAt) >= PR770_TRIAL_END_THRESHOLD_MS ? 'post_pr770' : 'pre_pr770';
}

export function formatTrialEndDateUtc(endsAt: string): string {
  const d = new Date(Date.parse(endsAt));
  return `${MONTHS_UTC[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function formatTrialEndIsoDateUtc(endsAt: string): string {
  return new Date(Date.parse(endsAt)).toISOString().slice(0, 10);
}

export function hasWrappedCollision(dataDir: string, now: number = Date.now()): boolean {
  const file = join(dataDir, 'year-in-review', 'announcements-2026.sqlite');
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code !== 'ENOENT';
  }
  if (!st.isFile()) return true;

  let db: Database | undefined;
  try {
    const { Database: SqliteDatabase } = require('bun:sqlite') as typeof import('bun:sqlite');
    db = new SqliteDatabase(file, { readonly: true });
    db.exec('PRAGMA busy_timeout=25;');
    const tables = new Set(
      (
        db
          .query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('pending', 'events')")
          .all() as Array<{ name: string }>
      ).map(row => row.name),
    );
    if (tables.has('pending')) {
      const active = db
        .query('SELECT 1 FROM pending WHERE id = 1 AND stamp BETWEEN ? AND ?')
        .get(now - WRAPPED_PENDING_TTL_MS, now);
      if (active) return true;
    }
    if (tables.has('events')) {
      const recent = db
        .query('SELECT 1 FROM events WHERE at > ? LIMIT 1')
        .get(now - WRAPPED_EVENT_WINDOW_MS);
      if (recent) return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on read-only DB.
    }
  }
}

function getSqliteDatabase(): typeof Database {
  const { Database: SqliteDatabase } = require('bun:sqlite') as typeof import('bun:sqlite');
  return SqliteDatabase;
}

export function withPanelLedger<T>(dataDir: string, action: (db: Database) => T): T | null {
  const dir = join(dataDir, 'cloud-sync-panel');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const dirStat = lstatSync(dir);
  if (
    !dirStat.isDirectory() ||
    (process.platform !== 'win32' &&
      process.getuid &&
      (dirStat.uid !== process.getuid() || (dirStat.mode & 0o077) !== 0))
  ) {
    return null;
  }

  const file = join(dir, 'state.sqlite');
  let existed = false;
  try {
    const fileStat = lstatSync(file);
    existed = true;
    if (
      !fileStat.isFile() ||
      (process.platform !== 'win32' &&
        process.getuid &&
        (fileStat.uid !== process.getuid() || (fileStat.mode & 0o077) !== 0))
    ) {
      return null;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      return null;
    }
  }

  const SqliteDatabase = getSqliteDatabase();
  const db = new SqliteDatabase(file, { create: true });
  try {
    if (!existed) {
      chmodSync(file, 0o600);
    }
    db.exec(SCHEMA_SQL);
    return db.transaction(() => action(db)).immediate();
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close errors.
    }
  }
}

function getOrAssignStickyArms(db: Database, now: number, drawArm: () => number): StickyArms {
  const existing = db.query('SELECT header_arm, cta_arm FROM arms WHERE id = 1').get() as StickyArms | null;
  if (existing) return existing;

  const header_arm: HeaderArm = drawArm() === 0 ? 'H1' : 'H2';
  const cta_arm: CtaArm = drawArm() === 0 ? 'keep_syncing' : 'add_card';
  db.run(
    'INSERT INTO arms (id, header_arm, cta_arm, assigned_at) VALUES (1, ?, ?, ?)',
    [header_arm, cta_arm, now],
  );
  return { header_arm, cta_arm };
}

type ReserveResult =
  | { ok: true; token: string; arms?: StickyArms }
  | { ok: false; outcome: 'suppressed_cap' | 'suppressed_cooldown' | 'in_flight'; arms?: StickyArms }
  | { ok: false; outcome: 'unavailable' };

interface TrackStateRow {
  trial_ends_at: string | null;
  impression_count: number;
  last_shown_at: number | null;
  snooze_until: number | null;
  stopped_at: number | null;
}

export function reserveTrackLease(
  dataDir: string,
  track: PanelTrack,
  trialEndsAt: string | null,
  now: number,
  drawArm: () => number = () => randomInt(2),
): ReserveResult {
  try {
    const res = withPanelLedger<ReserveResult>(dataDir, db => {
      const arms = track === 'billing' ? getOrAssignStickyArms(db, now, drawArm) : undefined;

      let state = db
        .query(
          'SELECT trial_ends_at, impression_count, last_shown_at, snooze_until, stopped_at FROM track_state WHERE track = ?',
        )
        .get(track) as TrackStateRow | null;

      if (!state) {
        db.run(
          'INSERT INTO track_state (track, trial_ends_at, impression_count, last_shown_at, snooze_until, stopped_at) VALUES (?, ?, 0, NULL, NULL, NULL)',
          [track, trialEndsAt],
        );
        state = {
          trial_ends_at: trialEndsAt,
          impression_count: 0,
          last_shown_at: null,
          snooze_until: null,
          stopped_at: null,
        };
      } else if (track === 'billing' && state.trial_ends_at !== trialEndsAt) {
        db.run(
          'UPDATE track_state SET trial_ends_at = ?, impression_count = 0, last_shown_at = NULL, snooze_until = NULL, stopped_at = NULL WHERE track = ?',
          [trialEndsAt, track],
        );
        state = {
          trial_ends_at: trialEndsAt,
          impression_count: 0,
          last_shown_at: null,
          snooze_until: null,
          stopped_at: null,
        };
      } else if (track === 'connect' && state.trial_ends_at !== trialEndsAt) {
        db.run('UPDATE track_state SET trial_ends_at = ? WHERE track = ?', [trialEndsAt, track]);
        state.trial_ends_at = trialEndsAt;
      }

      if (state.impression_count >= MAX_IMPRESSIONS) {
        return { ok: false, outcome: 'suppressed_cap', ...(arms ? { arms } : {}) };
      }

      if (
        (state.snooze_until !== null && now < state.snooze_until) ||
        (state.last_shown_at !== null && now - state.last_shown_at < DAY_MS)
      ) {
        return { ok: false, outcome: 'suppressed_cooldown', ...(arms ? { arms } : {}) };
      }

      const active = db
        .query('SELECT token FROM pending WHERE id = 1 AND stamp BETWEEN ? AND ?')
        .get(now - LEASE_TTL_MS, now) as { token: string } | null;
      if (active) {
        return { ok: false, outcome: 'in_flight', ...(arms ? { arms } : {}) };
      }

      const token = randomUUID();
      db.run('INSERT OR REPLACE INTO pending (id, token, stamp) VALUES (1, ?, ?)', [token, now]);
      return { ok: true, token, ...(arms ? { arms } : {}) };
    });
    return res ?? { ok: false, outcome: 'unavailable' };
  } catch {
    return { ok: false, outcome: 'in_flight' };
  }
}

export function reserveTrack1Lease(
  dataDir: string,
  trialEndsAt: string,
  now: number,
  drawArm: () => number = () => randomInt(2),
): ReserveResult {
  return reserveTrackLease(dataDir, 'billing', trialEndsAt, now, drawArm);
}

export function maintainTrack1Lease(
  dataDir: string,
  token: string,
  visible: boolean,
  now: number,
): boolean {
  const res = withPanelLedger<boolean>(dataDir, db => {
    const row = visible
      ? (db.query('SELECT token FROM pending WHERE id = 1').get() as { token: string } | null)
      : (db
          .query('SELECT token FROM pending WHERE id = 1 AND stamp BETWEEN ? AND ?')
          .get(now - LEASE_TTL_MS, now) as { token: string } | null);
    if (!row || row.token !== token) return false;
    db.run(
      'UPDATE pending SET stamp = ? WHERE id = 1 AND token = ? AND ABS(stamp - ?) >= ?',
      [now, token, now, LEASE_RENEW_INTERVAL_MS],
    );
    return true;
  });
  return res === true;
}

export function releasePanelLease(dataDir: string, token: string): void {
  try {
    withPanelLedger(dataDir, db => {
      db.run('DELETE FROM pending WHERE id = 1 AND token = ?', [token]);
    });
  } catch {
    // Lease expires after LEASE_TTL_MS even if release fails.
  }
}

export function recordTrackVisible(dataDir: string, track: PanelTrack, now: number): void {
  withPanelLedger(dataDir, db => {
    db.run(
      'UPDATE track_state SET impression_count = impression_count + 1, last_shown_at = ?, snooze_until = ? WHERE track = ?',
      [now, now + DAY_MS, track],
    );
  });
}

export function recordTrack1Visible(dataDir: string, now: number): void {
  recordTrackVisible(dataDir, 'billing', now);
}

export function recordTrackAction(
  dataDir: string,
  track: PanelTrack,
  outcome: ActionOutcome,
  plan: CloudSyncAccountStatus['plan'],
  trialEndsAt: string | null,
  now: number,
  markVisibleIfMissing = false,
): void {
  withPanelLedger(dataDir, db => {
    if (markVisibleIfMissing) {
      db.run(
        'UPDATE track_state SET impression_count = impression_count + 1, last_shown_at = ?, snooze_until = ? WHERE track = ?',
        [now, now + DAY_MS, track],
      );
    }
    db.run(
      'INSERT INTO impressions (track, outcome, shown_at, trial_ends_at) VALUES (?, ?, ?, ?)',
      [track, outcome, now, trialEndsAt],
    );
    if (outcome === 'dismiss' || outcome === 'cta' || outcome === 'billing') {
      let cooldownDays = 7;
      if (plan === 'trial' && trialEndsAt) {
        const daysLeft = Math.ceil((Date.parse(trialEndsAt) - now) / DAY_MS);
        if (daysLeft <= 7) cooldownDays = 3;
      }
      db.run(
        'UPDATE track_state SET snooze_until = ? WHERE track = ?',
        [now + cooldownDays * DAY_MS, track],
      );
    }
  });
}

export function recordTrack1Action(
  dataDir: string,
  outcome: ActionOutcome,
  trialEndsAt: string,
  now: number,
  markVisibleIfMissing = false,
): void {
  recordTrackAction(dataDir, 'billing', outcome, 'trial', trialEndsAt, now, markVisibleIfMissing);
}

export function buildBillingPayload(
  host: 'com.anthropic.claudefordesktop' | 'com.openai.codex',
  clientLabel: CloudSyncPanelClientLabel,
  arms: StickyArms,
  memories: number,
  trialEndsAt: string,
  now: number,
  assetsDir: string,
): CloudSyncPanelPayload {
  const memoriesFormatted = memories.toLocaleString('en-US');
  const headline =
    arms.header_arm === 'H1'
      ? `Turn ${memoriesFormatted} memories into one brain across every AI.`
      : `Give every AI the same ${memoriesFormatted} memories ${clientLabel} already has.`;
  const endDateLabel = formatTrialEndDateUtc(trialEndsAt);
  const daysLeftLabel = trialDaysLeft(trialEndsAt, now);

  return {
    host,
    clientLabel,
    track: 'billing',
    headerArm: arms.header_arm,
    ctaArm: arms.cta_arm,
    headline,
    bullets: B1_BULLETS,
    footerPrefix: `Trial ends ${endDateLabel} (${daysLeftLabel}) · Local memories always stay free · $0 today ($12/mo after) in `,
    billingLinkLabel: 'Billing',
    footerSuffix: '.',
    ctaLabel: arms.cta_arm === 'keep_syncing' ? 'Keep syncing' : 'Add a card',
    dismissLabel: 'Not now',
    markPath: join(assetsDir, 'cmem-mark.png'),
    parentId: process.pid,
  };
}

export function buildConnectPayload(
  host: 'com.anthropic.claudefordesktop' | 'com.openai.codex',
  clientLabel: CloudSyncPanelClientLabel,
  assetsDir: string,
): CloudSyncPanelPayload {
  return {
    host,
    clientLabel,
    track: 'connect',
    headerArm: null,
    ctaArm: null,
    headline: 'Finish connecting this computer',
    bullets: TRACK2_BULLETS,
    footerPrefix: 'Your Cloud Sync account is ready · Local memories always stay free.',
    billingLinkLabel: null,
    footerSuffix: '',
    ctaLabel: 'Finish connecting',
    dismissLabel: 'Not now',
    markPath: join(assetsDir, 'cmem-mark.png'),
    parentId: process.pid,
  };
}

export function waitForNativePanel(
  start: () => NativePanelProcess,
  alive: () => boolean,
  displayed: () => void,
  timeoutMs = STARTUP_WATCHDOG_MS,
  requireStart = false,
): Promise<WaitForPanelResult> {
  return new Promise(resolve => {
    let child: NativePanelProcess;
    try {
      child = start();
    } catch {
      resolve({ category: panelFailures.nativeSpawn });
      return;
    }

    let text = '';
    let first = true;
    let visible = false;
    let done = false;
    let started = !requireStart;
    let remaining = 257;

    const watchdog = setTimeout(() => stop({ category: panelFailures.startupTimeout }), timeoutMs);
    const timer = setInterval(() => {
      try {
        if (!alive()) stop({ choice: 'superseded' });
      } catch {
        // Transient ledger contention is retried on the next tick.
      }
    }, 2000);

    function finish(result: WaitForPanelResult) {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(watchdog);
      resolve(
        visible && !(result.choice && PANEL_ACTIONS.has(result.choice))
          ? { choice: 'shown' }
          : result,
      );
    }

    function stop(result: WaitForPanelResult) {
      if (done) return;
      finish(result);
      try {
        child.kill();
      } catch {
        // Already exited.
      }
    }

    child.on('error', () => {
      if (!child.pid && first) finish({ category: panelFailures.nativeSpawn });
      else stop({ category: panelFailures.invalidReply });
    });

    child.once('close', (code: number | null) => {
      if (done) return;
      if (!started) {
        finish({
          category: code === 1 && first ? panelFailures.wpfStart : panelFailures.invalidReply,
        });
        return;
      }
      const choice = text.replace(/^visible\r?\n/, '').replace(/\r?\n$/, '');
      if (code !== 0) {
        const category = code === 1 ? STARTUP_FAILURES.get(choice) : undefined;
        finish({ category: category || panelFailures.earlyExit });
        return;
      }
      if (PANEL_ACTIONS.has(choice) || choice === 'not_foreground' || choice === 'no_window' || choice === 'skip') {
        finish({ choice });
        return;
      }
      finish({ category: choice ? panelFailures.invalidReply : panelFailures.emptyReply });
    });

    if (!child.stdout || (requireStart && !child.stdin)) {
      stop({ category: panelFailures.invalidReply });
      return;
    }
    if (requireStart && child.stdin) {
      child.stdin.on('error', () => stop({ category: panelFailures.invalidReply }));
    }
    child.stdout.on('error', () => stop({ category: panelFailures.invalidReply }));
    if ('setEncoding' in child.stdout && typeof child.stdout.setEncoding === 'function') {
      child.stdout.setEncoding('utf8');
    }
    child.stdout.on('data', (chunk: string | Buffer) => {
      if (done) return;
      const chunkStr = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const from = first && chunkStr.startsWith('\uFEFF') ? 1 : 0;
      first = false;
      const part = chunkStr.slice(from, from + remaining);
      remaining -= part.length;
      text += part;

      if (!started) {
        if (/^ready\r?\n$/.test(text)) {
          try {
            if (!alive()) {
              stop({ choice: 'superseded' });
              return;
            }
          } catch {
            stop({ choice: 'superseded' });
            return;
          }
          started = true;
          text = '';
          try {
            child.stdin!.end('proceed\n');
          } catch {
            stop({ category: panelFailures.invalidReply });
          }
        } else if (text.length > 7) {
          stop({ category: panelFailures.invalidReply });
        }
        return;
      }

      if (!visible && /^visible\r?\n/.test(text)) {
        visible = true;
        clearTimeout(watchdog);
        try {
          displayed();
        } catch {
          // Analytics/local recording failures must not stall UI.
        }
      }
      if (!remaining) stop({ category: panelFailures.invalidReply });
    });
  });
}

function buildSegmentationProps(
  track: PanelTrack,
  osPlatform: 'darwin' | 'win32',
  ide: CloudSyncPanelIde,
  status: CloudSyncAccountStatus | null,
  now: number,
  arms?: StickyArms,
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    track,
    platform: osPlatform,
    ide,
  };
  if (status?.plan === 'trial' && status.trial?.endsAt) {
    props.runway_bucket = getRunwayBucket(status.trial.endsAt, now);
    props.trial_era = getTrialEra(status.trial.endsAt);
  }
  if (status) {
    const memoryBucket = getMemoryBucket(status.memories);
    if (memoryBucket !== undefined) {
      props.memory_bucket = memoryBucket;
    }
  }
  if (arms) {
    props.header_arm = arms.header_arm;
    props.cta_arm = arms.cta_arm;
  }
  return props;
}

async function emitTelemetry(
  eventName: string,
  props: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  captureEvent: (event: string, props: Record<string, unknown>, opts: { bypassVolume: true }) => Promise<void>,
): Promise<void> {
  if (!cloudSyncTelemetryPermitted(env)) return;
  if (env.CLAUDE_MEM_TELEMETRY_DEBUG !== '1' && !loadTelemetryConfig()?.anonymousId) {
    for (const delay of [0, 15, 45, 90]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!cloudSyncTelemetryPermitted(env)) return;
      try {
        getOrCreateAnonymousDistinctId();
        break;
      } catch {
        if (delay === 90) return;
      }
    }
  }
  if (!cloudSyncTelemetryPermitted(env)) return;
  await captureEvent(eventName, props, { bypassVolume: true });
}

function openCleanUrl(url: string, osPlatform: NodeJS.Platform, dataDir: string, env: NodeJS.ProcessEnv): void {
  mkdirSync(dataDir, { recursive: true });
  const system = join(env.SystemRoot || 'C:\\Windows', 'System32');
  const executable = osPlatform === 'win32' ? join(system, 'rundll32.exe') : '/usr/bin/open';
  const args = osPlatform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  spawnSync(executable, args, {
    cwd: dataDir,
    stdio: 'ignore',
    windowsHide: true,
    timeout: OPEN_URL_TIMEOUT_MS,
  });
}

function safeCleanBillingUrl(candidate: string | null): string {
  if (candidate === ADD_CARD_URL) return ADD_CARD_URL;
  return ADD_CARD_URL;
}

export async function runCloudSyncPanel(
  argv: string[],
  deps: RunCloudSyncPanelDeps = {},
): Promise<DeliveryOutcome | 'unavailable'> {
  const env = deps.env ?? process.env;
  const osPlatform = deps.platform ?? process.platform;
  const dataDir = deps.dataDir ?? resolveDataDir();
  const homeDir = deps.homeDir ?? homedir();
  const nowFn = deps.now ?? Date.now;
  const drawArm = deps.drawArm ?? (() => randomInt(2));
  const captureEvent = deps.captureEvent ?? captureCliEvent;
  const openUrl = deps.openUrl ?? ((url, plat, cwd) => openCleanUrl(url, plat, cwd, env));

  const [hostArg, ideArg] = argv;
  const telemetryPlatform: 'darwin' | 'win32' = osPlatform === 'win32' ? 'win32' : 'darwin';
  const fallbackIde: CloudSyncPanelIde =
    ideArg === 'codex' || hostArg === 'com.openai.codex' || hostArg === 'Codex'
      ? 'codex'
      : 'claude-code';

  if (osPlatform !== 'darwin' && osPlatform !== 'win32') {
    return 'suppressed_host';
  }

  if (!isCloudSyncPanelEnabled(osPlatform, env, dataDir, homeDir)) {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        track: 'billing',
        platform: telemetryPlatform,
        ide: fallbackIde,
        outcome: 'suppressed_kill_switch',
      },
      env,
      captureEvent,
    );
    return 'suppressed_kill_switch';
  }

  const resolvedHost = validateCliHost(hostArg, ideArg, osPlatform);
  if (!resolvedHost) {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        track: 'billing',
        platform: telemetryPlatform,
        ide: fallbackIde,
        outcome: 'suppressed_host',
      },
      env,
      captureEvent,
    );
    return 'suppressed_host';
  }

  const now = nowFn();
  const configuredUserId = resolveEnvOrSettingsString('CLAUDE_MEM_CLOUD_SYNC_USER_ID', env, dataDir, homeDir);
  const status = configuredUserId.ok && configuredUserId.value
    ? readCachedAccountStatus(dataDir, configuredUserId.value)
    : null;
  const activeTrack = status ? resolvePanelTrack(status, now) : null;
  if (!status || !activeTrack) {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        ...buildSegmentationProps('billing', osPlatform, resolvedHost.ide, status, now),
        outcome: 'suppressed_ineligible',
      },
      env,
      captureEvent,
    );
    return 'suppressed_ineligible';
  }

  if (hasWrappedCollision(dataDir, now)) {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        ...buildSegmentationProps(activeTrack, osPlatform, resolvedHost.ide, status, now),
        outcome: 'suppressed_wrapped_collision',
      },
      env,
      captureEvent,
    );
    return 'suppressed_wrapped_collision';
  }

  const trialEndsAt = status.trial?.endsAt ?? null;
  const reservation = reserveTrackLease(dataDir, activeTrack, trialEndsAt, now, drawArm);
  if (!reservation.ok) {
    if (reservation.outcome === 'unavailable') return 'unavailable';
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        ...buildSegmentationProps(activeTrack, osPlatform, resolvedHost.ide, status, now, reservation.arms),
        outcome: reservation.outcome,
      },
      env,
      captureEvent,
    );
    return reservation.outcome;
  }

  const { token, arms } = reservation;
  const segProps = buildSegmentationProps(activeTrack, osPlatform, resolvedHost.ide, status, now, arms);
  const scriptsDir = deps.scriptsDir ?? join(__dirname, '..', 'skills', 'cloud-sync', 'scripts');
  const assetsDir = deps.assetsDir ?? join(__dirname, '..', 'skills', 'cloud-sync', 'assets');

  const isWindows = osPlatform === 'win32';
  const system = join(env.SystemRoot || 'C:\\Windows', 'System32');
  const executable = isWindows
    ? join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/usr/bin/osascript';

  let payload: CloudSyncPanelPayload | undefined;
  let args: string[];
  if (isWindows) {
    args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(scriptsDir, 'windows-panel.ps1'),
      '-ConfirmStart',
      '-Client',
      resolvedHost.clientLabel,
      '-ParentId',
      String(process.pid),
      '-Track',
      activeTrack,
    ];
    if (activeTrack === 'billing' && status.trial && arms && status.memories !== null) {
      const endsMs = Date.parse(status.trial.endsAt);
      const daysLeftArg =
        endsMs - now <= DAY_MS / 2 ? 0 : Math.max(1, Math.ceil((endsMs - now) / DAY_MS));
      const endsAtDate = formatTrialEndIsoDateUtc(status.trial.endsAt);
      args.push(
        '-HeaderArm',
        arms.header_arm,
        '-CtaArm',
        arms.cta_arm,
        '-Memories',
        String(status.memories),
        '-DaysLeft',
        String(daysLeftArg),
        '-EndsAtDate',
        endsAtDate,
      );
    } else if (status.memories !== null) {
      args.push('-Memories', String(status.memories));
    }
  } else {
    const macHost = resolvedHost.host as 'com.anthropic.claudefordesktop' | 'com.openai.codex';
    payload =
      activeTrack === 'connect'
        ? buildConnectPayload(macHost, resolvedHost.clientLabel, assetsDir)
        : buildBillingPayload(
            macHost,
            resolvedHost.clientLabel,
            arms!,
            status.memories!,
            status.trial!.endsAt,
            now,
            assetsDir,
          );
    args = ['-l', 'JavaScript', join(scriptsDir, 'desktop-panel.js'), JSON.stringify(payload)];
  }

  let visible = false;
  let visiblePromise: Promise<void> | undefined;
  let result: WaitForPanelResult;

  const alive = () =>
    isCloudSyncPanelEnabled(osPlatform, env, dataDir, homeDir) &&
    maintainTrack1Lease(dataDir, token, visible, nowFn());

  const onDisplayed = () => {
    visible = true;
    try {
      recordTrackVisible(dataDir, activeTrack, nowFn());
    } catch {
      // Best-effort ledger update; final action also records impression.
    }
    visiblePromise = emitTelemetry(
      'cloud_sync_panel_delivery',
      { ...segProps, outcome: 'visible' },
      env,
      captureEvent,
    ).catch(() => {});
  };

  try {
    mkdirSync(dataDir, { recursive: true });
    if (deps.showNative) {
      result = await deps.showNative(
        { executable, args, cwd: dataDir, requireStart: isWindows, payload },
        alive,
        onDisplayed,
      );
    } else {
      result = await waitForNativePanel(
        () => {
          mkdirSync(dataDir, { recursive: true });
          return spawn(executable, args, {
            cwd: dataDir,
            windowsHide: true,
            stdio: [isWindows ? 'pipe' : 'ignore', 'pipe', 'ignore'],
          }) as unknown as NativePanelProcess;
        },
        alive,
        onDisplayed,
        STARTUP_WATCHDOG_MS,
        isWindows,
      );
    }
  } finally {
    releasePanelLease(dataDir, token);
  }

  if (visiblePromise) await visiblePromise;

  if (result.category) {
    const category =
      typeof result.category === 'string' && FAILURE_CATEGORIES.has(result.category)
        ? result.category
        : undefined;
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      {
        ...segProps,
        outcome: 'helper_failed',
        ...(category ? { error_category: category } : {}),
      },
      env,
      captureEvent,
    );
    return 'helper_failed';
  }

  const choice = result.choice ?? '';
  if (choice === 'skip') {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      { ...segProps, outcome: 'not_visible' },
      env,
      captureEvent,
    );
    return 'not_visible';
  }

  if (choice === 'not_foreground' || choice === 'no_window' || choice === 'superseded') {
    await emitTelemetry(
      'cloud_sync_panel_delivery',
      { ...segProps, outcome: choice },
      env,
      captureEvent,
    );
    return choice;
  }

  if (PANEL_ACTIONS.has(choice)) {
    const actionOutcome = choice as ActionOutcome;
    const actionNow = nowFn();
    try {
      recordTrackAction(dataDir, activeTrack, actionOutcome, status.plan, trialEndsAt, actionNow, !visible);
    } catch {
      // Do not block user action if ledger write fails.
    }

    await emitTelemetry(
      'cloud_sync_panel_action',
      { ...segProps, outcome: actionOutcome },
      env,
      captureEvent,
    );

    if (env.CMEM_CLOUD_SYNC_NO_OPEN !== '1') {
      const targetUrl =
        activeTrack === 'connect'
          ? actionOutcome === 'cta'
            ? CONNECT_URL
            : null
          : actionOutcome === 'cta' || actionOutcome === 'billing'
            ? safeCleanBillingUrl(status.trial?.addCardUrl ?? null)
            : null;
      if (targetUrl) {
        try {
          openUrl(targetUrl, osPlatform, dataDir);
        } catch {
          // Best-effort browser open.
        }
      }
    }

    return 'visible';
  }

  return 'helper_failed';
}

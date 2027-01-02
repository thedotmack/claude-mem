/**
 * `npx claude-mem teambrain <join|start|status|share|leave>`: join a team from
 * the terminal, choose what to share with it, check it, and leave it.
 *
 * Joining reuses the installer's browser pairing (source `teambrain_join`,
 * carrying the invite token in the start request's body). The invite is
 * redeemed when the user approves this device on the page, which names the
 * team. The ready poll delivers this account's cloud sync connection, which
 * TeamBrain also signs its requests with. A seat-only account has no CMEM Pro
 * observer, so joining never touches the observer or provider settings: it
 * writes the sync keys, the device name, the plan the sign-in reported and the
 * two TeamBrain keys, and nothing else.
 *
 * One sync account per install by default: switching an install that already
 * syncs as another account requires explicit confirmation (interactive prompt
 * or --switch-account), and a settings file this command cannot read is never
 * written over or moved aside.
 */

import { recoverTeamDefault } from '../../shared/teambrain-default.js';
import { afterTeamBrainSetup, runTeamBrainCodex } from './teambrain-codex.js';
import * as p from '@clack/prompts';
import { existsSync } from 'fs';
import { parseArgs, styleText } from 'node:util';
import { hostname } from 'os';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { cmemProOrigin } from '../../shared/cmem-gateway.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import type { ViewerSyncStatus } from '../../shared/viewer-sync-status.js';
import { relayedLine } from '../../shared/relayed-text.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import {
  backfillTeamBrain,
  fetchTeamBrainStatus,
  leaveTeamBrainTeam,
  parseUrl,
  teamBrainConnection,
  teamBrainStartUrl,
  teamBrainUrlProblem,
  updateTeamBrainMembership,
  type TeamBrainConnection,
  type TeamBrainFailure,
  type TeamBrainMembership,
  type TeamBrainResult,
  type TeamBrainTeamRef,
} from '../../shared/teambrain.js';
import { backfillDays, clearTeamApps, isCutoffSaved, readTeamApps } from '../../shared/team-apps.js';
import { categoryFolderName, teamCategoryFolders } from '../../shared/team-categories.js';
import { readLocalApiToken } from '../../shared/hook-settings.js';
import { teamSharingUrl } from '../../shared/team-sharing.js';
import { getWorkerPort, workerHttpRequest } from '../../shared/worker-utils.js';
import {
  describeHookStack,
  hookStackFixHint,
  hookStackProblems,
  readHookStack,
} from '../../shared/hook-stack.js';
import { WORKER_REQUEST_TIMEOUT_MS } from '../install/browser-setup.js';
import { readWorkerJson, restartWorkerForSyncChange } from '../install/worker-sync-restart.js';
import { logger } from '../../utils/logger.js';
import { describeApps, parseAppsFlag, promptApps, readWorkerSharing, saveWorkerSharing } from './teambrain-apps.js';
import { describeAnswers, describeFolderContext, promptFolderContext, type FolderContextAnswers } from './teambrain-context.js';
import { folderContextOf, saveFolderContext } from '../../shared/folder-context.js';
import { getProjectContext } from '../../utils/project-name.js';
import {
  buildSyncConnectionSettings,
  lastOAuthStartErrorMessage,
  lastOAuthStartFailure,
  log,
  noteDeviceCode,
  openBrowser,
  startInstallerOAuthPairing,
  waitForInstallerPairing,
  waitForReturnToOpenBrowser,
  type TrialReadyResult,
} from './install.js';

declare const __DEFAULT_PACKAGE_VERSION__: string;
const CLI_VERSION = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';

const isInteractive = process.stdin.isTTY === true;

const TEAMBRAIN_REQUEST_TIMEOUT_MS = 15_000;
/** A backfill copies up to 10 pages of 500 rows; the server route allows 120 s. */
export const TEAMBRAIN_BACKFILL_TIMEOUT_MS = 120_000;
const MAX_LISTED_PROJECTS = 40;
const SHARE_ALL_OPTION = '__teambrain_all_projects__';

/** Invite tokens are URL-safe; the server checks the exact shape. */
const INVITE_TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/** The sync connection a seat-only account loses with its last team. */
const SYNC_DISCONNECTED: Record<string, string> = {
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: '',
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: '',
  CLAUDE_MEM_PRO_PLAN: '',
};

const TEAMBRAIN_OFF: Record<string, string> = {
  CLAUDE_MEM_TEAMBRAIN_URL: '',
  CLAUDE_MEM_TEAMBRAIN_TEAM_ID: '',
};

const USAGE = [
  `Usage: ${styleText('bold', 'npx claude-mem teambrain <command>')}`,
  '  join <invite-link>  Join a team: sign in, approve this device on the page, then choose which projects and',
  '                      connected apps to share, and whether context is added to those folders automatically',
  '                      (without a terminal: --defaults, --share <a,b> or --share-all, --no-share, --apps <a,b>, --switch-account)',
  '  start               Create a team on cmem.ai (opens the browser)',
  '  status              Show your teams and what this install shares (the default)',
  '  codex <workspace-id>  Refresh an existing Codex connection. Add --all-projects to register a status check across projects.',
  '  share               Choose again which projects you share (--defaults, --share <a,b>, --share-all, --team <id>)',
  '  backfill --days <1-90>',
  '                      Copy recent shared observations into the team feed (--team <id>)',
  '  leave [team-id]     Leave a team; TeamBrain removes what you shared with it',
  '  --apps <a,b>|none   With join or share: the connected apps to include; others used in those projects are left out',
].join('\n');

/** A server- or user-supplied name, safe to print: one line, no control or escape characters. */
function printable(value: string): string {
  return relayedLine(value);
}

export type InviteParse = { ok: true; token: string } | { ok: false; error: string };

function isHostedTeamBrainHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host.startsWith('.') || host.includes('..')) return false;
  return host === 'cmem.ai' || host.endsWith('.cmem.ai')
    || host === 'teambrain.ai' || host.endsWith('.teambrain.ai')
    || host === 'teambrain.dev' || host.endsWith('.teambrain.dev');
}

function isHostedTeamBrainOrigin(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && isHostedTeamBrainHostname(url.hostname);
}

/**
 * An invite link (`https://cmem.ai/teambrain/app#invite=<token>`,
 * `https://<slug>.teambrain.dev/teambrain/join#invite=<token>`, or `?invite=…`)
 * or the bare token. A link must point at the host this install pairs with (or
 * a hosted TeamBrain invite alias when pairing with cmem.ai / teambrain.ai /
 * teambrain.dev): the pairing, and so the sync token it delivers, always goes
 * to `origin` only.
 */
export function parseTeamBrainInvite(input: string | undefined, origin: string = cmemProOrigin()): InviteParse {
  const example = `${origin}/teambrain/app#invite=…`;
  const value = (input ?? '').trim();
  if (!value) return { ok: false, error: `Pass the invite link your team owner sent: npx claude-mem teambrain join <invite-link> (it looks like ${example})` };
  if (INVITE_TOKEN_SHAPE.test(value)) return { ok: true, token: value };

  const url = parseUrl(value);
  if (!url) return { ok: false, error: `That is not a TeamBrain invite link or token. Invite links look like ${example}` };
  const hashToken = new URLSearchParams(url.hash.replace(/^#/, '')).get('invite')?.trim() ?? '';
  const queryToken = url.searchParams.get('invite')?.trim() ?? '';
  const token = hashToken || queryToken;
  if (!INVITE_TOKEN_SHAPE.test(token)) {
    return { ok: false, error: `That link carries no TeamBrain invite. Invite links look like ${example}` };
  }
  const expected = parseUrl(origin);
  if (!expected) return { ok: false, error: `CMEM_PRO_ORIGIN (${printable(origin)}) is not a valid URL.` };
  const originMatches = url.origin === expected.origin
    || (isHostedTeamBrainOrigin(expected) && isHostedTeamBrainOrigin(url));
  if (!originMatches) {
    return {
      ok: false,
      error: `This invite is for ${url.origin}, but this install signs in to ${expected.origin}. `
        + `One install talks to one host; to join a team hosted at ${url.origin}, run this command with CMEM_PRO_ORIGIN=${url.origin}.`,
    };
  }
  return { ok: true, token };
}

export type ShareChoice =
  | { kind: 'all' }
  | { kind: 'projects'; projects: string[] }
  | { kind: 'none' };

/** --share <a,b> / --share-all. Null when neither was given. */
export function parseShareFlags(values: { share?: string; shareAll?: boolean }): { ok: true; choice: ShareChoice | null } | { ok: false; error: string } {
  if (values.shareAll && values.share !== undefined) {
    return { ok: false, error: 'Pass --share <projects> or --share-all, not both.' };
  }
  if (values.shareAll) return { ok: true, choice: { kind: 'all' } };
  if (values.share === undefined) return { ok: true, choice: null };
  const projects = [...new Set(values.share.split(',').map(project => project.trim()).filter(Boolean))];
  if (projects.length === 0) return { ok: false, error: '--share needs at least one project name, e.g. --share my-app,api' };
  return { ok: true, choice: { kind: 'projects', projects } };
}

/** The membership change a share choice makes. */
export function membershipForChoice(choice: ShareChoice): { broadcasting: boolean; projects: string[] | null } {
  if (choice.kind === 'all') return { broadcasting: true, projects: null };
  if (choice.kind === 'none') return { broadcasting: false, projects: [] };
  return { broadcasting: true, projects: choice.projects };
}

/**
 * Null when this install may join as `joiningUserId`, else why not. The ids
 * are the sync user id as saved in settings.json and as the environment
 * leaves it, so an exported variable cannot hide the account the file syncs.
 * An install whose sync identity is another account keeps it: switching would
 * push memory pulled from that account into the new one.
 */
export function differentSyncAccountRefusal(
  existingUserIds: readonly string[],
  joiningUserId: string,
  origin: string = cmemProOrigin(),
): string | null {
  const other = existingUserIds.map(userId => userId.trim()).find(userId => userId !== '' && userId !== joiningUserId);
  if (!other) return null;
  return [
    `This install already syncs memory as another cmem.ai account (user ${printable(other)}); you signed in as user ${printable(joiningUserId)}.`,
    'One install syncs one account, so nothing on this install was changed.',
    `To switch this install to user ${printable(joiningUserId)}, run again with --switch-account (existing local memories stay on this machine and will not upload to the new account; only new memories created after switching sync to it; previous TeamBrain app choices are cleared).`,
    'Or run the join again and sign in with the account this install already syncs.',
    `If the browser account was added to the team, you can leave it at ${origin}/teambrain/app.`,
  ].join('\n');
}

/**
 * The TeamBrain base URL from the ready body, else the host this install
 * paired with. It receives the sync token, so it must be https, except plain
 * http to localhost or to the exact CMEM_PRO_ORIGIN (teamBrainUrlProblem).
 */
export function resolveTeamBrainUrl(
  fromServer: string | null,
  origin: string = cmemProOrigin(),
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; url: string } | { ok: false; error: string } {
  const candidate = (fromServer ?? origin).trim();
  const url = parseUrl(candidate);
  if (!url) return { ok: false, error: `The TeamBrain address (${printable(candidate)}) is not a URL.` };
  const problem = teamBrainUrlProblem(url, env);
  if (problem) {
    return { ok: false, error: `The TeamBrain address (${printable(candidate)}) ${problem}, so this install will not send its sync token there.` };
  }
  return { ok: true, url: candidate.replace(/\/+$/, '') };
}

/**
 * The settings a join writes: the sync connection the way the installer
 * writes it, the plan the sign-in reported (a seat-only account loses sync
 * when it leaves its last team; Pro keeps it), and the TeamBrain keys. An
 * install that already syncs this same account keeps its device id and name,
 * so the hub does not see a new device. Observer and provider keys are never
 * part of it.
 */
export function buildTeamBrainJoinSettings(
  ready: Pick<TrialReadyResult, 'userId' | 'setupToken' | 'hubUrl' | 'plan'>,
  existing: Pick<SettingsDefaults, 'CLAUDE_MEM_CLOUD_SYNC_USER_ID'>,
  join: { teambrainUrl: string; teamId: string },
  deviceName: string = hostname(),
): Record<string, string> {
  const syncConnection = buildSyncConnectionSettings(ready, deviceName);
  if (existing.CLAUDE_MEM_CLOUD_SYNC_USER_ID.trim() === ready.userId) {
    delete syncConnection.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID;
    delete syncConnection.CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME;
  }
  return {
    ...syncConnection,
    CLAUDE_MEM_PRO_PLAN: ready.plan,
    CLAUDE_MEM_TEAMBRAIN_URL: join.teambrainUrl,
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: join.teamId,
  };
}

/**
 * Why settings.json cannot be read as a settings object, or null when it can
 * (or does not exist yet). A join or leave stops on it rather than writing
 * over the file or moving it aside.
 */
export function unreadableSettingsProblem(path: string = USER_SETTINGS_PATH): string | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = readJsonFileWithBom<unknown>(path);
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.warn('SETTINGS', 'settings.json could not be parsed', { path }, cause);
    return `${path} could not be read (${printable(cause.message)})`;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? null
    : `${path} does not hold a JSON object`;
}

function settingsFileProblemMessage(problem: string, command: string): string {
  return `${problem}. Fix or remove it, then run ${command} again; claude-mem will not write over a settings file it cannot read.`;
}

/** Settings as the worker sees them: settings.json with environment overrides. */
function readEffectiveSettings(): SettingsDefaults {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
}

/** Settings exactly as saved in settings.json. */
function readSavedSettings(): SettingsDefaults {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true });
}

/**
 * Merge `updates` into settings.json. The installer's recovery (moving an
 * unreadable file aside) is never used here: such a write is refused, and the
 * reason returned. Null when the write landed.
 */
function writeSettings(updates: Record<string, string>): string | null {
  const result = updateSettingsDocument(USER_SETTINGS_PATH, updates);
  if (result.status !== 'refused') return null;
  const cause = result.error instanceof Error ? result.error : new Error(String(result.error));
  logger.warn('SETTINGS', 'TeamBrain settings could not be saved', { path: USER_SETTINGS_PATH }, cause);
  return `${USER_SETTINGS_PATH} could not be updated (${printable(cause.message)})`;
}

function syncConnectionChanged(existing: SettingsDefaults, ready: Pick<TrialReadyResult, 'userId' | 'setupToken' | 'hubUrl'>): boolean {
  return existing.CLAUDE_MEM_CLOUD_SYNC_TOKEN.trim() !== ready.setupToken
    || existing.CLAUDE_MEM_CLOUD_SYNC_USER_ID.trim() !== ready.userId
    || existing.CLAUDE_MEM_CLOUD_SYNC_HUB_URL.trim().replace(/\/+$/, '') !== ready.hubUrl.replace(/\/+$/, '');
}

function startFailureMessage(): string {
  switch (lastOAuthStartFailure()) {
    case 'http_error': {
      // #5493 puts the HTTP status in lastOAuthStartErrorMessage; keep this
      // join-specific recovery advice alongside it instead of hiding it.
      const detail = lastOAuthStartErrorMessage();
      const advice = 'The invite may have expired or run out of uses: ask the team owner for a new invite link.';
      return detail ? `${detail} ${advice}` : `cmem.ai did not accept the join request. ${advice}`;
    }
    case 'bad_body':
      return 'cmem.ai sent an unexpected answer to the join request. Update claude-mem (npx claude-mem update) and try again.';
    case 'timeout':
      return `${cmemProOrigin()} did not answer in time. Check your connection and run the join again.`;
    default: {
      const detail = lastOAuthStartErrorMessage();
      return detail ?? `Could not reach ${cmemProOrigin()}. Check your connection and run the join again.`;
    }
  }
}

function describeProjectName(
  project: string,
  labels?: ReadonlyMap<string, string>,
  catalog?: TeamBrainMembership['folderCatalog'],
): string {
  const fromWorker = labels?.get(project);
  if (fromWorker && fromWorker !== project) return printable(fromWorker);
  const categoryName = categoryFolderName(project, catalog);
  if (categoryName) return printable(categoryName);
  return printable(project);
}

function describeProjects(
  projects: readonly string[],
  labels?: ReadonlyMap<string, string>,
  catalog?: TeamBrainMembership['folderCatalog'],
): string {
  return projects.map(project => describeProjectName(project, labels, catalog)).join(', ');
}

function describeSharing(team: TeamBrainMembership): string {
  if (!team.broadcasting) return 'not sharing';
  if (team.projects === null) return 'sharing all projects';
  if (team.projects.length === 0) return 'sharing no projects';
  return `sharing ${describeProjects(team.projects, undefined, team.folderCatalog)}`;
}

function describeChoice(
  choice: ShareChoice,
  labels?: ReadonlyMap<string, string>,
  catalog?: TeamBrainMembership['folderCatalog'],
): string {
  if (choice.kind === 'all') return 'all projects (including new ones)';
  if (choice.kind === 'none') return 'no projects';
  return describeProjects(choice.projects, labels, catalog);
}

function describeTeam(team: TeamBrainMembership, isInstallTeam: boolean): string {
  const seats = team.seatsUsed !== null && team.seatLimit !== null ? ` · ${team.seatsUsed} of ${team.seatLimit} seats` : '';
  const marker = isInstallTeam ? styleText('dim', '  (this install)') : '';
  return `  ${styleText('bold', team.name)} ${styleText('dim', `(id ${printable(team.id)})`)} · ${team.role} · ${describeSharing(team)}${seats}${marker}`;
}

/** This checkout's project keys (a worktree reads its parent's too), unless the folder is excluded. */
function checkoutProjects(): string[] {
  const cwd = process.cwd();
  if (!shouldTrackProject(cwd)) return [];
  return getProjectContext(cwd).allProjects;
}

async function listLocalProjects(): Promise<{ ok: true; projects: string[] } | { ok: false; reason: string }> {
  let response: Response;
  try {
    response = await workerHttpRequest('/api/projects', { timeoutMs: WORKER_REQUEST_TIMEOUT_MS });
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.debug('SYSTEM', 'Project list request failed', {}, cause);
    return { ok: false, reason: isConnectionRefusedError(error) ? 'the worker is not running' : printable(cause.message) || cause.name };
  }
  if (!response.ok) return { ok: false, reason: `the worker answered HTTP ${response.status}` };
  const body = await readWorkerJson(response, 'project list');
  if (!body.ok) return body;
  const projects = body.value.projects;
  if (!Array.isArray(projects)) return { ok: false, reason: 'the worker sent no project list' };
  return { ok: true, projects: projects.filter((project): project is string => typeof project === 'string' && project.trim() !== '') };
}

type SyncBacklog =
  | { ok: true; configured: false }
  | { ok: true; configured: true; pending: number | null; state: ViewerSyncStatus['state'] | null; message: string | null }
  | { ok: false; reason: string };

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function uploadCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The worker's composed upload total (`sync.upload.pending`, every kind). A
 * worker that predates `sync` sends only the per-kind `pending` object; sum
 * all of it the way composeViewerSyncStatus does, so no kind drops out.
 */
function syncPendingTotal(body: Record<string, unknown>): number | null {
  const sync = recordValue(body.sync);
  if (sync) return uploadCount(recordValue(sync.upload)?.pending);
  const pending = recordValue(body.pending);
  if (!pending) return null;
  return Object.values(pending).reduce<number>((sum, count) => sum + (uploadCount(count) ?? 0), 0);
}

/** Local worker queue depth only; TeamBrain still learns about rows after Cloud Sync uploads them. */
async function readSyncBacklog(): Promise<SyncBacklog> {
  let response: Response;
  try {
    response = await workerHttpRequest('/api/sync/status', { timeoutMs: WORKER_REQUEST_TIMEOUT_MS });
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.debug('SYSTEM', 'Sync status request failed', {}, cause);
    return { ok: false, reason: isConnectionRefusedError(error) ? 'the worker is not running' : printable(cause.message) || cause.name };
  }
  if (!response.ok) return { ok: false, reason: `the worker answered HTTP ${response.status}` };
  const body = await readWorkerJson(response, 'sync status');
  if (!body.ok) return body;
  const value = recordValue(body.value);
  if (!value) return { ok: false, reason: 'the worker sent no sync status' };
  if (value.configured !== true) return { ok: true, configured: false };
  const sync = recordValue(value.sync);
  return {
    ok: true,
    configured: true,
    pending: syncPendingTotal(value),
    // The worker's composeViewerSyncStatus is the one writer of this state.
    state: typeof sync?.state === 'string' ? sync.state as ViewerSyncStatus['state'] : null,
    message: typeof sync?.message === 'string' ? sync.message : null,
  };
}

function describeSyncBacklog(backlog: SyncBacklog): string {
  if (!backlog.ok) return styleText('dim', `  Cloud sync: status unavailable (${printable(backlog.reason)})`);
  if (!backlog.configured) return styleText('dim', '  Cloud sync: not configured on this worker');
  const waiting = backlog.pending !== null && backlog.pending > 0
    ? ` ${new Intl.NumberFormat('en-US').format(backlog.pending)} record${backlog.pending === 1 ? '' : 's'} waiting to upload — TeamBrain sees work after it syncs.`
    : '';
  if (backlog.state !== null && backlog.state !== 'current') {
    const detail = printable(backlog.message ?? backlog.state);
    return styleText('yellow', `  ${/^cloud sync\b/i.test(detail) ? detail : `Cloud sync: ${detail}`}${waiting}`);
  }
  if (waiting) return styleText('yellow', `  Cloud sync:${waiting}`);
  if (backlog.state === 'current' || backlog.pending === 0) return styleText('dim', '  Cloud sync: current');
  return styleText('dim', '  Cloud sync: configured; upload backlog unknown');
}

/**
 * TTY only: a multi-select of local projects, defaulting to what is shared now, else this checkout.
 * `folders` are the ones the choice covers, for the context questions that follow.
 */
async function promptShareChoice(
  teamName: string,
  current: TeamBrainMembership | null,
  origin?: string,
): Promise<{ choice: ShareChoice; folders: string[] } | null> {
  const checkout = checkoutProjects();
  const listed = await listLocalProjects();
  if (!listed.ok) {
    log.warn(`Could not read your project list from the claude-mem worker (${listed.reason}); listing this checkout's projects only.`);
  }
  const catalogFolders = origin && current?.folderCatalog ? teamCategoryFolders(origin, current) : [];
  const catalogByKey = new Map(catalogFolders.map(folder => [folder.key, folder.name]));
  const sharedNow = current?.broadcasting && current.projects ? current.projects : [];
  const projects = [
    ...new Set([
      ...catalogFolders.map(folder => folder.key),
      ...checkout,
      ...sharedNow,
      ...(listed.ok ? listed.projects.slice(0, MAX_LISTED_PROJECTS) : []),
    ]),
  ];
  const initialValues = current?.broadcasting
    ? (current.projects === null ? [SHARE_ALL_OPTION] : current.projects)
    : (current?.projects && current.projects.length > 0)
      ? []
      : catalogFolders.length > 0
        ? catalogFolders.map(folder => folder.key)
        : checkout;

  const picked = await p.multiselect<string>({
    message: `Share which projects with ${teamName}? Teammates see observations from them, from now on.`,
    options: [
      { value: SHARE_ALL_OPTION, label: 'All projects, including new ones' },
      ...projects.map(project => {
        const label = describeProjectName(project, catalogByKey, current?.folderCatalog);
        if (catalogByKey.has(project)) return { value: project, label, hint: 'team folder' };
        return checkout.includes(project)
          ? { value: project, label, hint: 'this checkout' }
          : { value: project, label };
      }),
    ],
    initialValues,
    required: false,
    maxItems: 12,
  });
  if (p.isCancel(picked)) return null;
  if (picked.includes(SHARE_ALL_OPTION)) return { choice: { kind: 'all' }, folders: projects };
  if (picked.length === 0) return { choice: { kind: 'none' }, folders: [] };
  return { choice: { kind: 'projects', projects: picked }, folders: picked };
}

/** Saves the context answers once sharing is saved, and says what they do. False after saying why it could not. */
function saveContextAnswers(teamName: string, answers: FolderContextAnswers): boolean {
  if (Object.keys(answers).length === 0) return true;
  const saved = saveFolderContext(answers);
  if (!saved.ok) {
    log.error(`Could not save which folders get context automatically: ${printable(saved.reason)}. Run npx claude-mem teambrain share again once it can be written.`);
    return false;
  }
  const { folderFilesEverywhere } = folderContextOf(readEffectiveSettings());
  for (const line of describeAnswers(teamName, answers, folderFilesEverywhere)) log.info(line);
  return true;
}

/**
 * Shares the chosen projects, after settling which connected apps are part of
 * them. Someone who shared nothing before starts with every app left out, which
 * only the worker can do; someone who shared before app choices existed keeps
 * what they have until they choose.
 */
async function applyShareChoice(
  connection: TeamBrainConnection,
  team: TeamBrainTeamRef,
  choice: ShareChoice,
  { appsFlag, ask, sharedBefore, catalog }: {
    appsFlag: string | undefined;
    ask: boolean;
    sharedBefore: boolean;
    catalog?: TeamBrainMembership['folderCatalog'];
  },
): Promise<boolean> {
  const { broadcasting, projects } = membershipForChoice(choice);
  const sharing = await readWorkerSharing(team.id, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  let result: { ok: true } | { ok: false; reason: string };
  if (sharing) {
    let apps: Record<string, boolean> | undefined = sharedBefore ? undefined : {};
    if (appsFlag !== undefined) {
      const parsed = parseAppsFlag(appsFlag, sharing, projects);
      if (!parsed.ok) { log.error(parsed.error); return false; }
      apps = parsed.apps;
    } else if (ask && broadcasting) {
      const picked = await promptApps(sharing, projects);
      if (!picked) { log.info('Nothing changed.'); return false; }
      apps = picked;
    }
    result = await saveWorkerSharing({ teamId: team.id, projects, apps }, TEAMBRAIN_REQUEST_TIMEOUT_MS * 2);
  } else if (broadcasting && (appsFlag !== undefined || !sharedBefore)) {
    result = { ok: false, reason: 'the claude-mem worker did not answer, and it is what keeps connected apps out. Nothing is shared. Restart it with npx claude-mem restart, then run: npx claude-mem teambrain share' };
  } else {
    result = await updateTeamBrainMembership(connection, { teamId: team.id, broadcasting, projects }, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  }
  if (!result.ok) {
    log.error(`Could not update what you share with ${team.name}: ${result.reason}`);
    return false;
  }
  const labels = sharing ? new Map(sharing.folders.map(folder => [folder.key, folder.label])) : undefined;
  log.success(choice.kind === 'none'
    ? `Not sharing any projects with ${team.name}.`
    : `Sharing ${describeChoice(choice, labels, catalog)} with ${team.name}.`);
  if (broadcasting && sharing) {
    log.info(`See and change which connected apps are part of them: ${teamSharingUrl(getWorkerPort(), team.id)}`);
  } else if (broadcasting) {
    log.warn('The running claude-mem worker did not say which connected apps are part of them, so all of them may be. Restart it with npx claude-mem restart, then run: npx claude-mem teambrain share');
  }
  return true;
}

async function chooseTeam(
  connection: TeamBrainConnection,
  requestedTeamId: string | undefined,
): Promise<{ team: TeamBrainMembership; teams: TeamBrainMembership[] } | null> {
  const status = await fetchTeamBrainStatus(connection, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  if (!status.ok) {
    log.error(`Could not read your TeamBrain teams: ${status.reason}`);
    return null;
  }
  const teams = status.value;
  const wanted = requestedTeamId?.trim() || connection.teamId;
  const team = wanted ? teams.find(candidate => candidate.id === wanted) : teams.length === 1 ? teams[0] : undefined;
  if (team) return { team, teams };
  if (teams.length === 0) {
    log.error('This account is not in a TeamBrain team. Join one with: npx claude-mem teambrain join <invite-link>');
  } else if (wanted) {
    log.error(`This account is not in team ${printable(wanted)}. Its teams:\n${teams.map(candidate => describeTeam(candidate, false)).join('\n')}`);
  } else {
    log.error(`This account is in several teams; name one with --team <id>:\n${teams.map(candidate => describeTeam(candidate, false)).join('\n')}`);
  }
  return null;
}

function requireJoined(settings: SettingsDefaults): TeamBrainConnection | null {
  const connection = teamBrainConnection(settings);
  if (!connection) {
    log.error('This install has not joined a TeamBrain team. Join one: npx claude-mem teambrain join <invite-link> (or start one: npx claude-mem teambrain start)');
  }
  return connection;
}

/** parseArgs, or null after printing the usage when the flags are not this command's. */
function parseFlags<T>(parse: () => T): T | null {
  try {
    return parse();
  } catch (error: unknown) {
    // parseArgs throws a TypeError whose code names the problem (ERR_PARSE_ARGS_*).
    if (error instanceof Error && String((error as { code?: unknown }).code ?? '').startsWith('ERR_PARSE_ARGS')) {
      console.error(styleText('red', error.message));
      console.error(USAGE);
      return null;
    }
    throw error;
  }
}

function folderLabelsFromResult(result: Record<string, unknown> | null): Map<string, string> {
  const labels = new Map<string, string>();
  if (!Array.isArray(result?.folders)) return labels;
  for (const folder of result.folders) {
    if (folder && typeof folder === 'object' && typeof (folder as { key?: unknown }).key === 'string'
        && typeof (folder as { label?: unknown }).label === 'string') {
      labels.set((folder as { key: string }).key, (folder as { label: string }).label);
    }
  }
  return labels;
}

async function startCategories(
  connection: TeamBrainConnection,
  team: TeamBrainTeamRef,
  defaults: 'join' | 'enable',
  catalog?: TeamBrainMembership['folderCatalog'],
): Promise<number> {
  const retryCmd = `npx claude-mem teambrain share --defaults --team ${printable(team.id)}`;
  const retry = `Check npx claude-mem teambrain status or run ${retryCmd}.`;
  try {
    const response = await workerHttpRequest('/api/teambrain/sharing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, timeoutMs: TEAMBRAIN_REQUEST_TIMEOUT_MS * 2,
      body: JSON.stringify({ teamId: team.id, defaults, userId: connection.syncUserId, origin: connection.teambrainUrl }),
    });
    const body = await readWorkerJson(response, 'team categories');
    const result = body.ok ? body.value : null;
    if (response.ok && result?.configured === true && (result.team as TeamBrainTeamRef)?.id === team.id) {
      const projects = result.projects;
      if (projects === null || (Array.isArray(projects) && projects.every(key => typeof key === 'string'))) {
        if (projects?.length === 0) log.info('Sharing remains off. ' + retry);
        else {
          const edit = readLocalApiToken() ? 'npx claude-mem teambrain share' : teamSharingUrl(getWorkerPort(), team.id);
          const labels = folderLabelsFromResult(result);
          log.success(`Sharing ${projects ? describeProjects(projects, labels, catalog) : 'all projects'} with ${team.name}. Change folders and apps: ${edit}`);
        }
        return 0;
      }
    }
    if (defaults === 'join' && (response.status === 404 || response.status === 400)) {
      log.warn(`Your running claude-mem worker does not support starter team folders yet (HTTP ${response.status}). Update and restart it with npx claude-mem update, then run: ${retryCmd}`);
      return 0;
    }
    const reason = typeof result?.error === 'string' ? printable(result.error) : 'Update and restart the claude-mem worker.';
    log.error(`Could not confirm category sharing. ${reason} ${retry}`);
  } catch (error: unknown) {
    if (defaults === 'join') {
      const detail = isConnectionRefusedError(error)
        ? 'the local claude-mem worker is not running. Start it with npx claude-mem start'
        : 'could not reach the local claude-mem worker. Start or restart it with npx claude-mem start';
      log.warn(`Could not set up starter team folders because ${detail}, then run: ${retryCmd}`);
      return 0;
    }
    log.error('Could not confirm category sharing with the worker. ' + retry);
  }
  return 1;
}

async function runJoin(argv: string[]): Promise<number> {
  const parsed = parseFlags(() => parseArgs({
    args: argv,
    options: {
      defaults: { type: 'boolean' },
      share: { type: 'string' },
      'share-all': { type: 'boolean' },
      apps: { type: 'string' },
      'no-share': { type: 'boolean' },
      'switch-account': { type: 'boolean' },
    },
    allowPositionals: true,
    strict: true,
  }));
  if (!parsed) return 1;
  const invite = parseTeamBrainInvite(parsed.positionals[0]);
  if (!invite.ok) {
    log.error(invite.error);
    return 1;
  }
  const shareFlags = parseShareFlags({ share: parsed.values.share, shareAll: parsed.values['share-all'] === true });
  if (!shareFlags.ok) {
    log.error(shareFlags.error);
    return 1;
  }
  if (parsed.values.defaults && (shareFlags.choice || parsed.values['no-share'] || parsed.values.apps !== undefined)) {
    log.error('Use --defaults by itself.');
    return 1;
  }
  if ((parsed.values['no-share'] && shareFlags.choice) || (parsed.values.apps !== undefined && !shareFlags.choice)) {
    log.error('Use --no-share by itself. To include apps, specify --share or --share-all.');
    return 1;
  }
  // Checked before the browser, so nobody signs in for a join that cannot be saved.
  const settingsProblem = unreadableSettingsProblem();
  if (settingsProblem) {
    log.error(settingsFileProblemMessage(settingsProblem, 'the join'));
    return 1;
  }
  await warnMismatchedHookStack();

  const pairing = await startInstallerOAuthPairing({ source: 'teambrain_join', teamInvite: invite.token });
  if (!pairing) {
    log.error(startFailureMessage());
    return 1;
  }
  log.info(`Sign in, then approve this device on the page to join the team: ${pairing.authorizationUrl}`);
  noteDeviceCode(pairing, 'Approving this device on the page, which names the team, joins it.');
  if (isInteractive) {
    await waitForReturnToOpenBrowser('Hit return to open it in your browser…');
    openBrowser(pairing.authorizationUrl);
  } else {
    log.info('AGENT: show this link to the user. This command waits until they approve this device.');
  }

  const outcome = await waitForInstallerPairing(pairing, 'teambrain_join', CLI_VERSION);
  if (!outcome || outcome.kind !== 'ready') return 1;

  const settingsProblemNow = unreadableSettingsProblem();
  if (settingsProblemNow) {
    log.error(settingsFileProblemMessage(settingsProblemNow, 'the join'));
    return 1;
  }
  const saved = readSavedSettings();
  const effective = readEffectiveSettings();
  const refusal = differentSyncAccountRefusal(
    [saved.CLAUDE_MEM_CLOUD_SYNC_USER_ID, effective.CLAUDE_MEM_CLOUD_SYNC_USER_ID],
    outcome.userId,
  );
  let switchedAccount = false;
  if (refusal) {
    const envUser = process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID?.trim() ?? '';
    const envConflict = envUser !== '' && envUser !== outcome.userId;
    if (envConflict) {
      log.error(`${refusal}\nCLAUDE_MEM_CLOUD_SYNC_USER_ID is set in your environment to user ${printable(envUser)}; unset it before switching accounts.`);
      return 1;
    }
    const previousUser = [saved.CLAUDE_MEM_CLOUD_SYNC_USER_ID, effective.CLAUDE_MEM_CLOUD_SYNC_USER_ID]
      .map(id => id.trim())
      .find(id => id !== '' && id !== outcome.userId) ?? '';
    let switchConfirmed = parsed.values['switch-account'] === true;
    if (!switchConfirmed && isInteractive) {
      const answer = await p.confirm({
        message: `This install currently syncs as user ${printable(previousUser)}. Switch this install to user ${printable(outcome.userId)}? Existing local memories stay on this machine and will not upload to the new account; only new memories created after switching sync to it.`,
        initialValue: false,
      });
      switchConfirmed = !p.isCancel(answer) && answer === true;
    }
    if (!switchConfirmed) {
      log.error(refusal);
      return 1;
    }
    switchedAccount = true;
    clearTeamApps();
    log.info(`Switching this install from user ${printable(previousUser)} to user ${printable(outcome.userId)}. Existing local memories stay on this machine and will not upload to the new account; only new memories created after switching sync to it.`);
  }
  const teambrainUrl = resolveTeamBrainUrl(outcome.teambrainUrl);
  if (!teambrainUrl.ok) {
    log.error(teambrainUrl.error);
    return 1;
  }

  // The connection works before it is saved, so the team can be confirmed first.
  const connection: TeamBrainConnection = {
    teambrainUrl: teambrainUrl.url,
    syncToken: outcome.setupToken,
    syncUserId: outcome.userId,
    teamId: outcome.team?.id ?? '',
  };
  let team: TeamBrainTeamRef | null = outcome.team;
  let membership: TeamBrainMembership | null = null;
  if (!team) {
    const chosen = await chooseTeam(connection, undefined);
    if (!chosen) return 1;
    team = chosen.team;
    membership = chosen.team;
    connection.teamId = team.id;
  }

  const restartNeeded = syncConnectionChanged(effective, outcome);
  const joinUpdates = buildTeamBrainJoinSettings(outcome, saved, { teambrainUrl: connection.teambrainUrl, teamId: team.id });
  const previousUserAfterLeave = saved.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID.trim();
  const existingUploadAfterEpoch = /^\d+$/.test(saved.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH.trim())
    ? Number(saved.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH.trim())
    : 0;
  if (switchedAccount) {
    joinUpdates.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH = String(Math.max(Date.now(), existingUploadAfterEpoch));
    if (saved.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID) {
      joinUpdates.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID = '';
    }
  } else if (previousUserAfterLeave !== '') {
    if (previousUserAfterLeave !== outcome.userId) {
      joinUpdates.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH = String(Math.max(Date.now(), existingUploadAfterEpoch));
    }
    joinUpdates.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID = '';
  }
  const writeProblem = writeSettings(joinUpdates);
  // An invite is also an install link on a new local worker computer, but never
  // fail or discard saved credentials on remote/server/autostart-off setups.
  if (!writeProblem && effective.CLAUDE_MEM_RUNTIME === 'worker' && !effective.CLAUDE_MEM_WORKER_URL.trim()) {
    try {
      const { ensureTeamRuntime } = await import('./teambrain-install.js');
      await ensureTeamRuntime();
    } catch (error: unknown) {
      const detail = error instanceof Error ? printable(error.message) : String(error);
      log.warn(`Your TeamBrain credentials were saved, but the local worker runtime could not be prepared automatically: ${detail}`);
    }
  }

  if (writeProblem) {
    log.error(`${writeProblem}. ${team.name} counts you as a member, but this install did not save the connection; fix the file and run the join again.`);
    return 1;
  }
  log.success(`Joined ${team.name}. Your memory stays private; you choose what the team sees.`);
  if (restartNeeded) await restartWorkerForSyncChange(true, log);

  if (shareFlags.choice) {
    if (!await applyShareChoice(connection, team, shareFlags.choice, { appsFlag: parsed.values.apps, ask: false, sharedBefore: false })) return 1;
  } else if (parsed.values.defaults) {
    if (await startCategories(connection, team, 'join', membership?.folderCatalog) !== 0) return 1;
  } else if (parsed.values['no-share']) {
    log.info('Not sharing any projects yet. Choose them with: npx claude-mem teambrain share');
  } else {
    // With a local API token on, the page opens only from a link that carries it, so ask here instead.
    const openPage = isInteractive && canOpenBrowser() && !readLocalApiToken()
      && await readWorkerSharing(team.id, TEAMBRAIN_REQUEST_TIMEOUT_MS) !== null;
    if (openPage) {
      const page = teamSharingUrl(getWorkerPort(), team.id);
      log.info(`Choose which folders and connected apps ${team.name} sees: ${page}`);
      openBrowser(page);
      log.info('Nothing is shared until you save that page. To choose here instead: npx claude-mem teambrain share');
    } else if (isInteractive) {
      if (!membership) {
        const status = await fetchTeamBrainStatus(connection, TEAMBRAIN_REQUEST_TIMEOUT_MS);
        if (status.ok) membership = status.value.find(candidate => candidate.id === team.id) ?? null;
      }
      const prompted = await promptShareChoice(team.name, membership, connection.teambrainUrl);
      const context = prompted ? await promptFolderContext(team.name, prompted.folders, readEffectiveSettings()) : {};
      if (prompted && context) {
        if (!await applyShareChoice(connection, team, prompted.choice, {
          appsFlag: parsed.values.apps, ask: true, sharedBefore: false, catalog: membership?.folderCatalog,
        })) return 1;
        if (!saveContextAnswers(team.name, context)) return 1;
      } else {
        log.info('Not sharing any projects yet. Choose them with: npx claude-mem teambrain share');
      }
    } else {
      log.info('Not sharing any projects yet. Choose them with: npx claude-mem teambrain share (or pass --defaults to share starter folders).');
    }
  }

  await afterTeamBrainSetup(connection.teambrainUrl, team.id);
  log.info('Give Guardrails: ask your agent to use team_guardrails to choose projects or Git repositories for automatic filing and backfills across devices. Direct folder sharing is separate.');
  log.info('Your next session starts with the team brief, and agents can use the team_search tool. Check anytime: npx claude-mem teambrain status');
  return 0;
}

async function runShare(argv: string[]): Promise<number> {
  const parsed = parseFlags(() => parseArgs({
    args: argv,
    options: { defaults: { type: 'boolean' }, share: { type: 'string' }, 'share-all': { type: 'boolean' }, apps: { type: 'string' }, team: { type: 'string' } },
    allowPositionals: false,
    strict: true,
  }));
  if (!parsed) return 1;
  const shareFlags = parseShareFlags({ share: parsed.values.share, shareAll: parsed.values['share-all'] === true });
  if (!shareFlags.ok) {
    log.error(shareFlags.error);
    return 1;
  }
  if (parsed.values.defaults && (shareFlags.choice || parsed.values.apps !== undefined)) {
    log.error('Use --defaults by itself or with --team <id>.');
    return 1;
  }
  if (!parsed.values.defaults && !shareFlags.choice && !isInteractive) {
    log.error('Without a terminal, name what to share: npx claude-mem teambrain share --share <a,b> (or --share-all)');
    return 1;
  }
  const connection = requireJoined(readEffectiveSettings());
  if (!connection) return 1;
  await warnMismatchedHookStack();
  const chosen = await chooseTeam(connection, parsed.values.team);
  if (!chosen) return 1;

  if (parsed.values.defaults) return startCategories(connection, chosen.team, 'enable', chosen.team.folderCatalog);
  const prompted = shareFlags.choice ? null : await promptShareChoice(chosen.team.name, chosen.team, connection.teambrainUrl);
  const choice = shareFlags.choice ?? prompted?.choice;
  const context = choice && prompted ? await promptFolderContext(chosen.team.name, prompted.folders, readEffectiveSettings()) : {};
  if (!choice || !context) {
    log.info('Nothing changed.');
    return 0;
  }
  const apps = {
    appsFlag: parsed.values.apps,
    ask: !shareFlags.choice,
    sharedBefore: chosen.team.broadcasting && chosen.team.projects?.length !== 0,
    catalog: chosen.team.folderCatalog,
  };
  if (!await applyShareChoice(connection, chosen.team, choice, apps)) return 1;
  return saveContextAnswers(chosen.team.name, context) ? 0 : 1;
}

/**
 * A backfill that times out may still commit on the server, and copies are
 * idempotent, so say so instead of implying nothing happened.
 */
export function backfillFailureMessage(teamName: string, failure: TeamBrainFailure): string {
  const line = `Could not backfill ${teamName}: ${failure.reason}`;
  if (failure.kind !== 'timeout') return line;
  return `${line}. The copy may still be finishing on the server. `
    + 'Running the same command again is safe (nothing is copied twice) and shows what is left.';
}

async function runBackfill(argv: string[]): Promise<number> {
  const parsed = parseFlags(() => parseArgs({
    args: argv,
    options: { days: { type: 'string' }, team: { type: 'string' } },
    allowPositionals: false,
    strict: true,
  }));
  if (!parsed) return 1;
  const daysText = parsed.values.days?.trim() ?? '';
  if (!/^\d+$/.test(daysText)) {
    log.error('Pass how many days of recent work to copy: npx claude-mem teambrain backfill --days 30 (1–90).');
    return 1;
  }
  const asked = Number(daysText);
  if (asked < 1 || asked > 90) {
    log.error('Pass a whole number of days from 1 to 90: npx claude-mem teambrain backfill --days 30.');
    return 1;
  }
  const connection = requireJoined(readEffectiveSettings());
  if (!connection) return 1;
  await warnMismatchedHookStack();
  const chosen = await chooseTeam(connection, parsed.values.team);
  if (!chosen) return 1;
  const { team, teams } = chosen;
  if (!team.broadcasting) {
    log.error(`${team.name} is not sharing projects with the team yet. Choose what to share first: npx claude-mem teambrain share`);
    return 1;
  }
  const apps = readTeamApps();
  const days = backfillDays(apps, teams, asked);
  if (days === 0) {
    log.error('Nothing can be copied yet. Notes saved before your current folder and app choices may include apps you left out, '
      + (isCutoffSaved(apps, teams)
        ? 'and backfill copies whole days, so try again a day after the last change.'
        : 'and this computer has not saved when those choices took effect. Save them with npx claude-mem teambrain share, then try again a day later.'));
    return 1;
  }
  if (days < asked) {
    log.info(`Copying ${days} day${days === 1 ? '' : 's'} instead of ${asked}: older notes may include apps you left out.`);
  }
  const result = await backfillTeamBrain(connection, { teamId: team.id, days, guardrails: team.guardrails }, TEAMBRAIN_BACKFILL_TIMEOUT_MS);
  if (!result.ok) {
    log.error(backfillFailureMessage(team.name, result));
    return 1;
  }
  const copied = result.value.copied;
  log.success(copied === 0
    ? `Nothing new to copy into the TeamBrain feed for ${team.name} from the last ${days} day${days === 1 ? '' : 's'}.`
    : `Copied ${copied} observation${copied === 1 ? '' : 's'} from the last ${days} day${days === 1 ? '' : 's'} into the TeamBrain feed for ${team.name}.`);
  if (result.value.truncated) log.warn("Stopped at this call's row cap; run the same command again to continue.");
  return 0;
}

async function printHookStack(): Promise<string[]> {
  const stack = await readHookStack();
  console.log(styleText('dim', describeHookStack(stack)));
  const problems = hookStackProblems(stack);
  if (problems.length > 0) {
    console.log(styleText('yellow', `Hooks do not match: ${problems.join('; ')}. ${hookStackFixHint()}`));
  }
  return problems;
}

/** A warning, not a refusal: old hooks change what is captured, not who may join or share. */
async function warnMismatchedHookStack(): Promise<void> {
  const problems = hookStackProblems(await readHookStack());
  if (problems.length > 0) log.warn(`This install's hooks do not match: ${problems.join('; ')}. ${hookStackFixHint()}`);
}

async function runStatus(): Promise<number> {
  const connection = teamBrainConnection(readEffectiveSettings());
  if (!connection) {
    console.log(`${styleText('bold', 'TeamBrain:')} not joined on this install`);
    console.log(`  Start a team:  ${styleText('cyan', 'npx claude-mem teambrain start')}`);
    console.log(`  Join a team:   ${styleText('cyan', 'npx claude-mem teambrain join <invite-link>')}`);
    await printHookStack();
    return 0;
  }
  console.log(`${styleText('bold', 'TeamBrain:')} ${printable(connection.teambrainUrl)}`);
  const status = await fetchTeamBrainStatus(connection, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  if (!status.ok) {
    console.error(styleText('red', `Could not read your teams: ${status.reason}`));
    await printHookStack();
    return 1;
  }
  if (status.value.length === 0) {
    console.log('  This account is not in a team. Join one: npx claude-mem teambrain join <invite-link>');
    await printHookStack();
    return 0;
  }
  const selected = recoverTeamDefault(connection, status.value);
  for (const team of status.value) console.log(describeTeam(team, team.id === selected));
  const sharing = selected ? await readWorkerSharing(selected, TEAMBRAIN_REQUEST_TIMEOUT_MS) : null;
  if (sharing && sharing.projects?.length !== 0) console.log(styleText('dim', describeApps(sharing)));
  const context = describeFolderContext(folderContextOf(readEffectiveSettings()));
  if (context) console.log(styleText('dim', context));
  console.log(describeSyncBacklog(await readSyncBacklog()));
  await printHookStack();
  console.log(styleText('dim', 'Change what you share: npx claude-mem teambrain share'));
  return 0;
}

/**
 * After a team is left, what this install keeps, from the teams the account
 * is still in (asked again, so it reflects the leave):
 * - still in a team: TeamBrain stays on, pointing at that team if the one it
 *   pointed at is gone;
 * - in no team: both TeamBrain keys are cleared, and a seat-only account
 *   (plan teambrain_seat at join) also loses its sync connection, which the
 *   seat was its only access to; a Pro account keeps syncing;
 * - unknown (the list could not be read): this install's own team is cleared
 *   from it, both keys, and sync is left as it is.
 * Every outcome says exactly what changed.
 */
async function settleInstallAfterLeave(
  connection: TeamBrainConnection,
  leftTeamId: string,
  settings: SettingsDefaults,
): Promise<number> {
  const leftInstallTeam = !connection.teamId || connection.teamId === leftTeamId;
  const after = await fetchTeamBrainStatus(connection, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  const save = (updates: Record<string, string>): boolean => {
    const problem = writeSettings(updates);
    if (problem) log.error(`${problem}. The team was left on cmem.ai, but this install still points at it; fix the file and run leave again.`);
    return !problem;
  };

  if (!after.ok) {
    log.warn(`Could not read which teams this account is still in: ${after.reason}`);
    if (!leftInstallTeam) {
      log.info('Nothing on this install changed: it stays connected to its own team. Cloud sync settings were not changed.');
      return 0;
    }
    if (!save(TEAMBRAIN_OFF)) return 1;
    clearTeamApps();
    log.info('Cleared CLAUDE_MEM_TEAMBRAIN_URL and CLAUDE_MEM_TEAMBRAIN_TEAM_ID on this install. Cloud sync settings were not changed. To use another team you are in, join it again with its invite link.');
    return 0;
  }

  const remaining = after.value;
  if (remaining.length > 0) {
    if (leftInstallTeam) {
      if (!save({ CLAUDE_MEM_TEAMBRAIN_TEAM_ID: remaining[0].id })) return 1;
      log.info(`This install now uses ${remaining[0].name}.`);
    }
    log.info(`Still in: ${remaining.map(team => team.name).join(', ')}. Cloud sync settings were not changed.`);
    return 0;
  }

  const seatOnly = settings.CLAUDE_MEM_PRO_PLAN.trim() === 'teambrain_seat';
  if (!save(seatOnly
    ? { ...TEAMBRAIN_OFF, ...SYNC_DISCONNECTED, CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: connection.syncUserId }
    : TEAMBRAIN_OFF)) return 1;
  clearTeamApps();
  log.info('This account is in no team now, so TeamBrain is off on this install (CLAUDE_MEM_TEAMBRAIN_URL and CLAUDE_MEM_TEAMBRAIN_TEAM_ID cleared).');
  if (!seatOnly) {
    log.info('Cloud sync settings were not changed.');
    return 0;
  }
  log.info('Cloud sync is off for this install too: a TeamBrain seat was its only sync access (CLAUDE_MEM_CLOUD_SYNC_* cleared). Your memory stays on this machine.');
  await restartWorkerForSyncChange(false, log);
  return 0;
}

async function runLeave(argv: string[]): Promise<number> {
  const parsed = parseFlags(() => parseArgs({ args: argv, options: {}, allowPositionals: true, strict: true }));
  if (!parsed) return 1;
  const settingsProblem = unreadableSettingsProblem();
  if (settingsProblem) {
    log.error(settingsFileProblemMessage(settingsProblem, 'leave'));
    return 1;
  }
  const settings = readEffectiveSettings();
  const connection = requireJoined(settings);
  if (!connection) return 1;

  const before = await fetchTeamBrainStatus(connection, TEAMBRAIN_REQUEST_TIMEOUT_MS);
  if (!before.ok) log.warn(`Could not read your teams before leaving: ${before.reason}`);
  const teams = before.ok ? before.value : null;
  const namedTeamId = parsed.positionals[0]?.trim() ?? '';
  const teamId = namedTeamId || connection.teamId || (teams?.length === 1 ? teams[0].id : '');
  if (!teamId) {
    log.error(before.ok
      ? 'Name the team to leave: npx claude-mem teambrain leave <team-id> (see npx claude-mem teambrain status)'
      : 'Name the team to leave: npx claude-mem teambrain leave <team-id>');
    return 1;
  }
  const team = teams?.find(candidate => candidate.id === teamId);
  const teamName = team?.name ?? `team ${printable(teamId)}`;

  if (teams && !team) {
    if (namedTeamId) {
      log.error(`This account is not in team ${printable(teamId)}.${teams.length > 0 ? ` Its teams:\n${teams.map(candidate => describeTeam(candidate, false)).join('\n')}` : ''}`);
      return 1;
    }
    // This install's team is already gone on the server (left in the web app,
    // or removed by its owner): only this install still points at it.
    log.info(`This account is no longer in ${teamName}; removing it from this install.`);
  } else {
    if (isInteractive) {
      const confirmed = await p.confirm({ message: `Leave ${teamName}? TeamBrain removes what you shared with it.`, initialValue: false });
      if (p.isCancel(confirmed) || !confirmed) {
        log.info('Still in the team. Nothing changed.');
        return 0;
      }
    }
    const left: TeamBrainResult<null> = await leaveTeamBrainTeam(connection, teamId, TEAMBRAIN_REQUEST_TIMEOUT_MS);
    if (!left.ok) {
      log.error(`Could not leave ${teamName}: ${left.reason}`);
      return 1;
    }
    log.success(`Left ${teamName}.`);
  }
  return settleInstallAfterLeave(connection, teamId, settings);
}

export function canOpenBrowser(): boolean {
  return process.stdout.isTTY === true && !process.env.CI
    && !process.env.SSH_CONNECTION && !process.env.SSH_TTY
    && (process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));
}

function runStart(): number {
  const url = teamBrainStartUrl(cmemProOrigin());
  console.log(`Create your team's TeamBrain: ${styleText('cyan', url)}`);
  if (canOpenBrowser()) {
    openBrowser(url);
  } else {
    console.log('Open that link in a browser to continue.');
  }
  return 0;
}

/** Resolves to the process exit code. */
export async function runTeamBrainCommand(argv: string[] = []): Promise<number> {
  const subCommand = argv[0]?.toLowerCase() ?? 'status';
  if (argv.slice(1).some(arg => arg === '--help' || arg === '-h')) {
    console.log(USAGE);
    return 0;
  }
  switch (subCommand) {
    case 'codex':
      return runTeamBrainCodex(argv.slice(1));
    case 'join':
      return runJoin(argv.slice(1));
    case 'start':
      return runStart();
    case 'status':
      return runStatus();
    case 'share':
      return runShare(argv.slice(1));
    case 'backfill':
      return runBackfill(argv.slice(1));
    case 'leave':
      return runLeave(argv.slice(1));
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return 0;
    default:
      console.error(styleText('red', `Unknown teambrain command: ${printable(subCommand)}`));
      console.error(USAGE);
      return 1;
  }
}

import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { planAllowsSyncSetup } from '../../shared/cloud-sync-plans.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { loadDocument, updateSettingsDocument } from '../../shared/settings-document.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { fetchTeamBrainStatus } from '../../shared/teambrain.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { isLoopbackHostname } from '../../shared/worker-url.js';
import { clearPortCache, compareVersionsDescending, ensureWorkerRunning, getWorkerBaseUrl, workerHttpRequest } from '../../shared/worker-utils.js';
import { readWorkerJson, restartWorkerForSyncChange, workerHealth } from '../install/worker-sync-restart.js';
import { marketplaceDirectory } from '../utils/paths.js';
import {
  installSyncCaptureHost, log, noteDeviceCode, openBrowser, runInstallCommand,
  startInstallerOAuthPairing, waitForInstallerPairing, type TrialReadyResult,
} from './install.js';
import { CAPTURE_HOSTS, existingAccountApprovalUrl, saveUnderConnectionLock, syncConfigured } from './sync-setup.js';
import { buildTeamBrainJoinSettings, parseTeamBrainInvite, resolveTeamBrainUrl } from './teambrain.js';

declare const __DEFAULT_PACKAGE_VERSION__: string;
const version = typeof __DEFAULT_PACKAGE_VERSION__ === 'undefined' ? '0.0.0-dev' : __DEFAULT_PACKAGE_VERSION__;
const settings = (env = true) => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, env, { readOnly: true });
const trimUrl = (value: string) => value.trim().replace(/\/+$/, '');

function localSettings() {
  if (loadDocument(USER_SETTINGS_PATH).error) throw new Error('Could not read the existing Claude-Mem settings.');
  const current = settings();
  clearPortCache();
  const url = new URL(getWorkerBaseUrl({ readOnly: true }));
  if (current.CLAUDE_MEM_RUNTIME !== 'worker' || current.CLAUDE_MEM_WORKER_URL.trim() ||
    url.protocol !== 'http:' || !isLoopbackHostname(url.hostname) || url.username || url.password || url.pathname !== '/') {
    throw new Error('Run TeamBrain setup on the computer running your local Claude-Mem worker.');
  }
  return current;
}

/** First install needs the plugin, launcher and capture host. Preserve an existing setup. */
export async function ensureTeamRuntime(ide?: string): Promise<void> {
  const current = localSettings();
  const health = await workerHealth();
  const manifest = join(marketplaceDirectory(), 'plugin', '.claude-plugin', 'plugin.json');
  const installed = existsSync(manifest);
  if (installed && !isWorkerAutostartDisabled(current) &&
      compareVersionsDescending(version, JSON.parse(readFileSync(manifest, 'utf8')).version ?? '') < 0) {
    await runInstallCommand({ teamBrainHost: ide ?? 'existing' });
    return;
  }
  if (health.state !== 'not_running') {
    if (ide) await installSyncCaptureHost(ide);
    return;
  }
  if (isWorkerAutostartDisabled(current)) throw new Error('Start the externally managed worker before connecting TeamBrain.');
  if (installed) {
    if (!await ensureWorkerRunning()) throw new Error('Could not start the installed worker. Run npx claude-mem doctor.');
    if (ide) await installSyncCaptureHost(ide);
    return;
  }
  const host = ide ?? (process.env.CODEX_THREAD_ID ? 'codex-cli' : process.env.CURSOR_AGENT ? 'cursor' : 'claude-code');
  await runInstallCommand({ teamBrainHost: host });
  if (process.exitCode || (await workerHealth()).state !== 'running') throw new Error('TeamBrain needs a running local worker.');
}

type Options = { alreadySaved?: boolean; noShare?: boolean; team?: string; ide?: string };

function matchesConnection(ready: TrialReadyResult) {
  const current = localSettings();
  return current.CLAUDE_MEM_CLOUD_SYNC_USER_ID === ready.userId && current.CLAUDE_MEM_CLOUD_SYNC_TOKEN === ready.setupToken
    && trimUrl(current.CLAUDE_MEM_CLOUD_SYNC_HUB_URL) === trimUrl(ready.hubUrl);
}

/** Device approval is the only account step. Never start an observer trial, import history or select all projects. */
export async function finishTeamInstall(ready: TrialReadyResult, options: Options): Promise<void> {
  const host = resolveTeamBrainUrl(ready.teambrainUrl);
  if (!host.ok) throw new Error(host.error);
  const checkOwner = () => {
    const current = localSettings();
    const saved = settings(false);
    for (const s of [saved, current]) {
      const owner = s.CLAUDE_MEM_CLOUD_SYNC_USER_ID.trim();
      if ((owner && owner !== ready.userId) || (!owner && s.CLAUDE_MEM_CLOUD_SYNC_TOKEN.trim())) {
        throw new Error('This installation already syncs a different account. Sign in with its owner.');
      }
    }
    if (options.alreadySaved && !matchesConnection(ready)) throw new Error('The approved Cloud Sync connection changed.');
    return saved;
  };
  const saved = checkOwner();
  const teamId = ready.team?.id ?? options.team ?? (trimUrl(saved.CLAUDE_MEM_TEAMBRAIN_URL) === host.url
    ? saved.CLAUDE_MEM_TEAMBRAIN_TEAM_ID.trim() : '');
  const connection = { teambrainUrl: host.url, syncUserId: ready.userId, syncToken: ready.setupToken, teamId };
  const status = await fetchTeamBrainStatus(connection, 15000, true);
  if (!status.ok) throw new Error('Could not verify active TeamBrain membership. Retry when connected.');
  const team = teamId ? status.value.find(t => t.id === teamId) : status.value.length === 1 ? status.value[0] : null;
  if (!team || (options.team && options.team !== team.id)) {
    throw new Error(status.value.length > 1 ? 'Several teams are available. Add --team <id> to select one.' : 'Could not confirm the selected TeamBrain seat.');
  }
  if (!options.alreadySaved) await ensureTeamRuntime(options.ide);
  const restart = !matchesConnection(ready);
  saveUnderConnectionLock(USER_SETTINGS_PATH, () => {
    const before = checkOwner();
    const selection = { CLAUDE_MEM_TEAMBRAIN_URL: host.url, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: team.id };
    const updates: Record<string, string> = options.alreadySaved ? selection : buildTeamBrainJoinSettings(ready, before, { teambrainUrl: host.url, teamId: team.id });
    const previous = before.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID.trim();
    if (!options.alreadySaved && previous) {
      if (previous !== ready.userId) updates.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH = String(Math.max(Date.now(), Number(before.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH) || 0));
      updates.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID = '';
    }
    const written = updateSettingsDocument(USER_SETTINGS_PATH, updates);
    if (written.status === 'refused') throw new Error('Could not save the approved TeamBrain device.');
  });
  if (restart && !isWorkerAutostartDisabled(localSettings()) && !await restartWorkerForSyncChange(true, log)) {
    throw new Error('The worker could not load your Cloud Sync connection.');
  }
  const canonical = trimUrl(ready.hubUrl) === CANONICAL_CLOUD_SYNC_HUB_URL;
  if (!matchesConnection(ready) || !await syncConfigured(canonical ? ready.userId : undefined)) {
    throw new Error('Cloud Sync has not confirmed this device. Check the worker and retry TeamBrain setup.');
  }
  if (!options.noShare) {
    const result = await workerHttpRequest('/api/teambrain/sharing', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, timeoutMs: 30000,
      body: JSON.stringify({ teamId: team.id, userId: ready.userId, origin: host.url, defaults: 'join' }),
    });
    const body = await readWorkerJson(result, 'team folders');
    if (!result.ok || !body.ok || body.value.configured !== true || (body.value.team as { id?: string })?.id !== team.id
      || !(body.value.projects === null || Array.isArray(body.value.projects))) {
      throw new Error('Cloud Sync is connected. Could not confirm the team folders. Check the worker version and TeamBrain status.');
    }
    log.info(Array.isArray(body.value.projects) && !body.value.projects.length ? 'Sharing remains off by your existing choice.' : 'Team sharing is on.');
  }
  log.success(`TeamBrain setup complete for ${team.name}. Cloud Sync is included and connected.`);
}

export async function runTeamInstall(args: string[]): Promise<number> {
  const parse = () => parseArgs({ args, allowPositionals: true, options: {
    teambrain: { type: 'boolean' }, team: { type: 'string' }, ide: { type: 'string' }, 'no-share': { type: 'boolean' },
  } });
  let parsed: ReturnType<typeof parse>;
  try { parsed = parse(); } catch { throw new Error('Invalid TeamBrain options. Use install --teambrain [invite-link] [--ide <agent>] [--no-share].'); }
  const { positionals, values } = parsed;
  if (!values.teambrain || positionals.length > 1 || (values.ide !== undefined && !CAPTURE_HOSTS.includes(values.ide)) ||
      (values.team !== undefined && (!values.team.trim() || positionals.length))) {
    throw new Error('Use install --teambrain [invite-link] [--ide <agent>] [--no-share]. Use --team <id> only without an invite.');
  }
  const invite = positionals.length ? parseTeamBrainInvite(positionals[0]) : null;
  if (invite && !invite.ok) throw new Error(invite.error);
  const current = localSettings();
  const noShare = values['no-share'];
  log.info('TeamBrain includes personal Cloud Sync, which can sync existing records. Your memory provider stays the same.');
  if (!noShare) log.info('New organization work is shared in team folders. Use --no-share to skip sharing setup.');
  if (!invite && current.CLAUDE_MEM_CLOUD_SYNC_TOKEN && current.CLAUDE_MEM_CLOUD_SYNC_USER_ID
      && current.CLAUDE_MEM_CLOUD_SYNC_HUB_URL && current.CLAUDE_MEM_PRO_PLAN === 'teambrain_seat') {
    await ensureTeamRuntime(values.ide);
    await finishTeamInstall({
      userId: current.CLAUDE_MEM_CLOUD_SYNC_USER_ID, setupToken: current.CLAUDE_MEM_CLOUD_SYNC_TOKEN,
      hubUrl: current.CLAUDE_MEM_CLOUD_SYNC_HUB_URL, teambrainUrl: current.CLAUDE_MEM_TEAMBRAIN_URL || null,
      plan: 'teambrain_seat', team: null, memory: null, trialEndsAt: null,
    }, { alreadySaved: true, team: values.team, noShare });
    return 0;
  }
  const pairing = await startInstallerOAuthPairing(invite ? { source: 'teambrain_join', teamInvite: invite.token } : {});
  if (!pairing) throw new Error('Could not start TeamBrain device approval.');
  const url = invite ? pairing.authorizationUrl : existingAccountApprovalUrl(pairing.checkoutUrl, pairing.pairingId);
  log.info(`Approve this device with your TeamBrain account at ${url}`);
  noteDeviceCode(pairing);
  if (process.stdin.isTTY) openBrowser(url);
  const ready = await waitForInstallerPairing(pairing, invite ? 'teambrain_join' : 'sync_connect', version);
  if (ready?.kind !== 'ready') return 1;
  if (!planAllowsSyncSetup(ready.plan)) throw new Error('The approved account does not have active Cloud Sync access.');
  await finishTeamInstall(ready, { team: values.team, ide: values.ide, noShare });
  return 0;
}

import { existsSync, mkdirSync, realpathSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { planAllowsSyncSetup } from '../../shared/cloud-sync-plans.js';
import { resolveDataDir, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { loadDocument, settingsTarget, updateSettingsDocument, type SettingsDocument } from '../../shared/settings-document.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { isLoopbackHostname } from '../../shared/worker-url.js';
import { clearPortCache, compareVersionsDescending, ensureWorkerRunning, getWorkerBaseUrl, getWorkerSettingsPath, resolvePluginRoot, workerHttpRequest } from '../../shared/worker-utils.js';
import { localWorkspaceRoot } from '../../utils/project-name.js';
import { restartWorkerToPickUpCloudSync } from '../install/worker-sync-restart.js';
import { marketplaceDirectory, readPluginVersion } from '../utils/paths.js';
import { buildSyncConnectionSettings, installSyncCaptureHost, keepPreviousAccountRecordsLocal, log, noteDeviceCode, openBrowser, runInstallCommand, startInstallerOAuthPairing, waitForInstallerPairing } from './install.js';

export const CAPTURE_HOSTS = ['claude-code', 'codex-cli', 'gemini-cli', 'cursor', 'opencode', 'antigravity-cli'];

export const SYNC_SETUP_HELP = 'Usage: npx claude-mem sync connect --account <account-id>\nConnect this installation without importing history. Copy the command from your signed-in Cloud Sync page.\n'
  + '       npx claude-mem sync setup [--account <account-id>] [--agent <host>]\nConnect this local workspace to your existing cmem.ai account and sync its last 30 days of attributable user prompts.\nHosts: ' + CAPTURE_HOSTS.join(', ');

export async function syncConfigured(expectedAccount?: string): Promise<boolean> {
  const response = expectedAccount
    ? await workerHttpRequest('/api/sync/setup/verify', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedAccount }), timeoutMs: 30_000,
    })
    : await workerHttpRequest('/api/sync/status', { timeoutMs: 30_000 });
  if (expectedAccount && response.status === 409) throw new Error('The active worker is connected to a different account or sync server. Check which installation you are using.');
  const updateWorker = 'Update this computer with npx claude-mem@latest update, then run the connection command again.';
  if (expectedAccount && [404, 405].includes(response.status)) throw new Error(updateWorker);
  if (!response.ok) throw new Error(`The local worker could not verify Cloud Sync (HTTP ${response.status}).`);
  // Older workers and proxies can return a viewer page with HTTP 200.
  // Keep its contents out of the terminal and stop before opening approval.
  const parsed = z.object({
    configured: z.boolean(), hub: z.object({ reachable: z.boolean().nullable() }).optional(),
  }).safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error(expectedAccount ? updateWorker : 'The local worker returned an invalid Cloud Sync status.');
  const status = parsed.data;
  if (status.configured === false) return false;
  if (status.configured !== true || status.hub?.reachable !== true) throw new Error('The local worker could not reach its authenticated SyncHub. Check the connection and retry.');
  return true;
}

/** Strip trial/offer parameters: the existing-entitlement route only authorizes a device. */
export function existingAccountApprovalUrl(validatedCheckoutUrl: string, pairingId: string): string {
  const url = new URL(validatedCheckoutUrl);
  url.search = '';
  url.searchParams.set('pairing', pairingId);
  return url.href;
}

async function requestApproval(expected?: string, phase: 'enrollment' | 'sync_connect' = 'enrollment') {
  const pairing = await startInstallerOAuthPairing();
  if (!pairing) throw new Error('Could not start device approval with cmem.ai. Retry when connected.');
  const url = existingAccountApprovalUrl(pairing.checkoutUrl, pairing.pairingId);
  noteDeviceCode(pairing);
  console.log(`Approve this computer using your existing cmem.ai account: ${url}`);
  openBrowser(url);
  const ready = await waitForInstallerPairing(pairing, phase, readPluginVersion());
  if (ready?.kind !== 'ready') throw new Error('Device approval did not finish. Rerun the same command for a new code.');
  if (!planAllowsSyncSetup(ready.plan)) throw new Error('Check that this account has active Cloud Sync access before trying again.');
  if (expected && ready.userId !== expected) throw new Error('The approved account differs from the account that opened setup. Open device approval with that account.');
  return ready;
}

function approvedSettings(ready: Awaited<ReturnType<typeof requestApproval>>, savedId: unknown) {
  const connection = buildSyncConnectionSettings(ready);
  // An interrupted approval on this account must not mint a second device.
  if (savedId === ready.userId) {
    delete connection.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID;
    delete connection.CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME;
  }
  return { ...connection, CLAUDE_MEM_PRO_PLAN: ready.plan };
}

async function approveExistingAccount(expected: string | undefined, configured: boolean, managed: boolean): Promise<string> {
  const ready = await requestApproval(expected);
  const saved = loadDocument(USER_SETTINGS_PATH);
  if (saved.error) throw new Error('Could not read the existing Claude-Mem settings.');
  const savedId = settingsTarget(saved.document ?? {}).CLAUDE_MEM_CLOUD_SYNC_USER_ID;
  if ([savedId, process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID].some(id => typeof id === 'string' && id.trim() && id.trim() !== ready.userId)) {
    throw new Error('This installation belongs to another Cloud Sync account. Open the workspace for the account you just approved.');
  }
  if (configured) {
    if (savedId !== ready.userId && process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID !== ready.userId) throw new Error('Could not match the approved account to this worker.');
    const attested = updateSettingsDocument(USER_SETTINGS_PATH, { CLAUDE_MEM_PRO_PLAN: ready.plan });
    if (attested.status === 'refused') throw new Error('Could not save the confirmed personal Cloud Sync plan.');
    return ready.userId;
  }
  const written = updateSettingsDocument(USER_SETTINGS_PATH, approvedSettings(ready, savedId), {}, target => {
    keepPreviousAccountRecordsLocal(target, ready.userId);
  });
  if (written.status === 'refused') throw new Error('Device approval succeeded, but the sync connection could not be saved.');
  if (!await restartWorkerToPickUpCloudSync({ log, managedExternally: managed }) || !await syncConfigured()) {
    throw new Error('The local worker has not confirmed this connection. Restart it and rerun sync setup.');
  }
  return ready.userId;
}

const connection = {
  settingsPath: USER_SETTINGS_PATH,
  start: ensureWorkerRunning,
  verify: syncConfigured,
  approve: requestApproval,
  restart: restartWorkerToPickUpCloudSync,
};

// An atomic file replacement alone cannot protect two processes that both
// read an unpaired profile. Only lock the synchronous final read and write.
// Never steal an old lock by age: the owning process could be suspended.
export function saveUnderConnectionLock<T>(settingsPath: string, save: () => T): T {
  const lock = `${settingsPath}.sync-connect.lock`;
  mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error('Another Cloud Sync connection is being saved. Retry when it finishes. If all connection commands have exited, remove the empty settings.json.sync-connect.lock directory beside your settings.');
  }
  try {
    return save();
  } finally {
    rmdirSync(lock);
  }
}

// A review runs against an existing installation. Never open a workspace,
// enroll a host or import transcripts as a side effect of connecting it.
export async function connectExistingInstallation(expected: string, deps = connection): Promise<void> {
  function assertCompatible(saved: SettingsDocument, unpaired: boolean) {
    for (const source of [saved, process.env]) {
      const owner = source.CLAUDE_MEM_CLOUD_SYNC_USER_ID;
      const hub = source.CLAUDE_MEM_CLOUD_SYNC_HUB_URL;
      if (owner !== undefined && owner !== expected && (owner !== '' || source === process.env)) {
        throw new Error('This installation has a different Cloud Sync account setting. Check the account before connecting.');
      }
      if (hub !== undefined && (hub !== '' || source === process.env)
        && (typeof hub !== 'string' || hub.replace(/\/+$/, '') !== CANONICAL_CLOUD_SYNC_HUB_URL)) {
        throw new Error('This installation uses a different sync server. Review its settings before connecting.');
      }
    }
    if (unpaired && (saved.CLAUDE_MEM_CLOUD_SYNC_TOKEN || process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN !== undefined)) {
      throw new Error('Existing sync settings were found. Restart your worker and verify the current connection before trying again.');
    }
  }
  function readLocal(unpaired = false) {
    const localOnly = 'Run the connection command on a computer with a local Claude-Mem worker.';
    if (join(resolveDataDir(), 'settings.json') !== deps.settingsPath) throw new Error(localOnly);
    const stored = loadDocument(deps.settingsPath);
    if (stored.error) throw new Error('Could not read the existing Claude-Mem settings.');
    assertCompatible(settingsTarget(stored.document ?? {}), unpaired);
    const settings = SettingsDefaultsManager.loadFromFile(deps.settingsPath, true, { readOnly: true });
    // A redirected data directory holds the account settings, while the
    // worker address can still come from the bootstrap file. Even a local
    // URL override may be a forwarded remote worker.
    const workerPath = getWorkerSettingsPath();
    const worker = workerPath === deps.settingsPath ? stored : loadDocument(workerPath);
    if (worker.error || settingsTarget(worker.document ?? {}).CLAUDE_MEM_WORKER_URL
      || settings.CLAUDE_MEM_WORKER_URL.trim() || !isLoopbackHostname(settings.CLAUDE_MEM_WORKER_HOST)
      || settings.CLAUDE_MEM_RUNTIME !== 'worker') throw new Error(localOnly);
    let url: URL;
    try {
      url = new URL(getWorkerBaseUrl({ readOnly: true }));
    } catch {
      throw new Error(localOnly);
    }
    if (url.protocol !== 'http:' || !isLoopbackHostname(url.hostname) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw new Error(localOnly);
    if (origin && url.origin !== origin) throw new Error('The local worker address changed. Check the connection and retry.');
    origin = url.origin;
    return settings;
  }

  let origin: string | undefined;
  clearPortCache();
  readLocal();
  if (!await deps.start()) throw new Error('The local worker did not start. Run npx claude-mem doctor and retry.');
  readLocal();
  if (await deps.verify(expected)) {
    readLocal();
    console.log('This computer is already connected to your account. No new approval is needed.');
    return;
  }
  readLocal(true);
  console.log('Approving this computer can sync full prompts, memories, summaries and Work View data, including queued records. Saved screenshots and images sync if Keep images is on. No transcript import will run.');
  const ready = await deps.approve(expected, 'sync_connect');
  if (ready.userId !== expected || ready.hubUrl.replace(/\/+$/, '') !== CANONICAL_CLOUD_SYNC_HUB_URL || !planAllowsSyncSetup(ready.plan)) {
    throw new Error('Approval did not match this Cloud Sync account. Check your signed-in account and retry.');
  }
  // Recheck after the browser round trip. A concurrent connection must win.
  const settings = saveUnderConnectionLock(deps.settingsPath, () => {
    const current = readLocal(true);
    const written = updateSettingsDocument(deps.settingsPath, {}, {}, target => {
      assertCompatible(target, true);
      Object.assign(target, approvedSettings(ready, target.CLAUDE_MEM_CLOUD_SYNC_USER_ID));
      keepPreviousAccountRecordsLocal(target, ready.userId);
    });
    if (written.status === 'refused') throw new Error('Could not save the approved Cloud Sync connection.');
    return current;
  });
  readLocal();
  // The restart reports configured before the worker proves which account
  // it loaded. Delay the success message until the owner and hub both match.
  const restarted = await deps.restart({ log: { ...log, success: () => {} }, managedExternally: isWorkerAutostartDisabled(settings) });
  readLocal();
  if (!restarted || !await deps.verify(expected)) {
    throw new Error('The worker has not confirmed the saved connection. Restart it and run the same command to check again.');
  }
  readLocal();
  console.log('Cloud Sync is connected. Save a new memory, then return to your Cloud Sync page to check its arrival.');
}

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const importCounts = z.object({
  eligible: count, confirmed: count, queued: count, failed: count, skippedSources: count, detectedAgents: z.array(z.string()),
  // Absent from workers that predate the bounded sync wait.
  syncWaitTimedOut: z.boolean().optional(),
});

export function importSummary(data: z.infer<typeof importCounts>): string {
  if (!importCounts.safeParse(data).success) throw new Error('The worker returned incomplete import counts. Rerun sync setup to verify.');
  const counts = data.eligible === 0 ? 'No attributable prompts in this workspace during the last 30 days.'
    : `${data.eligible} eligible prompts. ${data.confirmed} confirmed synced, ${data.queued} queued, ${data.failed} failed.`;
  return [counts, data.detectedAgents.length === 0 ? 'No supported transcript source was detected on this computer.' : '',
    data.skippedSources ? `${data.skippedSources} sources could not be read.` : '',
    data.syncWaitTimedOut ? 'Cloud Sync was still sending when setup stopped waiting; the queued prompts keep syncing in the background.' : '',
  ].filter(Boolean).join(' ');
}

export async function runSyncCommand(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) { console.log(SYNC_SETUP_HELP); return 0; }
  const { positionals, values, tokens } = parseArgs({ args: argv, allowPositionals: true, tokens: true, options: { account: { type: 'string' }, agent: { type: 'string' } } });
  if (positionals[0] === 'connect') {
    if (positionals.length !== 1 || tokens.filter(t => t.kind === 'option').length !== 1
      || !values.account || !z.string().uuid().safeParse(values.account).success) {
      console.error(SYNC_SETUP_HELP);
      return 1;
    }
    await connectExistingInstallation(values.account);
    return 0;
  }
  if (positionals.length !== 1 || positionals[0] !== 'setup' || (values.agent !== undefined && !CAPTURE_HOSTS.includes(values.agent))
    || (values.account !== undefined && !z.string().uuid().safeParse(values.account).success)) {
    console.error(SYNC_SETUP_HELP); return 1;
  }
  const workspace = realpathSync(localWorkspaceRoot(process.cwd()) ?? process.cwd());
  if ([parse(workspace).root, realpathSync(homedir())].includes(workspace)) throw new Error('Run sync setup inside the project folder you want to sync.');
  const doc = loadDocument(USER_SETTINGS_PATH);
  if (doc.error) throw new Error('Could not read the existing Claude-Mem settings.');
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (settings.CLAUDE_MEM_WORKER_URL.trim() || !isLoopbackHostname(new URL(getWorkerBaseUrl({ readOnly: true })).hostname)
    || settings.CLAUDE_MEM_RUNTIME !== 'worker') throw new Error('Open a local agent workspace with a local Claude-Mem worker to import its transcripts.');
  const managed = isWorkerAutostartDisabled(settings);
  const root = resolvePluginRoot();
  if (!managed && !root) await runInstallCommand({ setup: 'defer' });
  else if (!managed && root?.version && compareVersionsDescending(readPluginVersion(), root.version) < 0) await runInstallCommand({ update: true });
  if (process.exitCode || !await ensureWorkerRunning()) throw new Error('The local Claude-Mem worker did not start. Run npx claude-mem doctor and retry.');
  // A host chosen on the receipt, or one identifying its own shell, is a reliable install target.
  // Never turn on hooks in every app that happened to leave transcripts on disk.
  const host = values.agent ?? (process.env.CODEX_THREAD_ID ? 'codex-cli'
    : process.env.CLAUDECODE === '1' ? 'claude-code' : process.env.CURSOR_AGENT ? 'cursor' : undefined);
  const configured = await syncConfigured();
  const hasPersonalConnection = configured && planAllowsSyncSetup(settings.CLAUDE_MEM_PRO_PLAN);
  const account = hasPersonalConnection && values.account ? values.account : await approveExistingAccount(values.account, configured, managed);
  console.log('Checking this workspace’s last 30 days of prompts…');
  const response = await workerHttpRequest('/api/sync/setup/import-prompts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspace, expectedAccount: account }),
    // No client deadline on purpose: the import is a local scan of the last 30 days of
    // transcripts, whose length depends on how much history is on disk, and the worker
    // bounds its only network wait (WORKSPACE_IMPORT_SYNC_WAIT_MS). Ctrl-C stops waiting;
    // the worker finishes the import, and a rerun for the same workspace joins it.
    timeoutMs: 0,
  });
  if (!response.ok) {
    if (response.status === 404) throw new Error('Update your local worker with npx claude-mem@latest update, then run sync setup again.');
    if (response.status === 403 || response.status === 409) throw new Error('The worker could not authorize this import. Check your personal Cloud Sync account and retry.');
    throw new Error(`The workspace import did not finish (HTTP ${response.status}). Rerun sync setup to verify.`);
  }
  const counts = importCounts.parse(await response.json());
  console.log(importSummary(counts));
  if (host && (values.agent || !root)) {
    const needsLocalPlugin = managed && (!root || (host === 'codex-cli' &&
      !existsSync(join(marketplaceDirectory(), '.agents', 'plugins', 'marketplace.json'))));
    if (needsLocalPlugin) {
      console.log('Future capture still needs the local agent plugin. Run npx --yes claude-mem@latest install --setup defer --no-auto-start, then rerun this sync setup command with --agent ' + host + '.');
    } else {
      await installSyncCaptureHost(host);
    }
  }
  if (!root && !host) {
    console.log('For future sessions, rerun sync setup with --agent and your host: ' + CAPTURE_HOSTS.join(', ') + '.');
  }
  return counts.failed || counts.skippedSources ? 1 : 0;
}

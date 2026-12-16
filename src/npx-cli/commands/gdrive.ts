import { parseArgs, styleText } from 'node:util';
import { GDRIVE_MODES, type GDriveMode } from '../../shared/gdrive.js';
import { getWorkerBaseUrl, withWorkerAuth } from '../../shared/worker-utils.js';
import { openBrowser } from './install.js';
import { runRestartCommand } from './runtime.js';

export const GDRIVE_HELP = `Usage: npx claude-mem gdrive <subcommand>

Subcommands:
  status                         Show Google Drive connection, sync, and backup status
  connect [--client-id <id>] [--mode both|sync|backup]
                                 Sign in with your personal Google account (optional)
  disconnect                     Unlink your Google account (local data stays intact)
  sync                           Push and pull memories via your Google Drive now
  backup                         Upload a verified SQLite snapshot to your Google Drive
  list                           List snapshots stored in your Google Drive
  restore <file-id> [--restart]  Download, verify, and stage a Google Drive snapshot for restore`;

async function gdriveFetch(pathname: string, init?: RequestInit): Promise<Response> {
  const baseUrl = getWorkerBaseUrl({ readOnly: true });
  try {
    return await fetch(`${baseUrl}${pathname}`, withWorkerAuth(init, { readOnly: true }));
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error ? (error as { cause?: { code?: string } }).cause : undefined;
    if (cause?.code === 'ECONNREFUSED' || message.includes('ECONNREFUSED')) {
      console.error(styleText('red', 'Worker is not running.'));
      console.error(`Start it with: ${styleText('bold', 'npx claude-mem start')}`);
      process.exit(1);
    }
    throw error;
  }
}

async function readJson(response: Response): Promise<Record<string, any>> {
  const data = (await response.json().catch(() => null)) as Record<string, any> | null;
  if (!data || typeof data !== 'object') {
    console.error(styleText('red', `Unexpected response from worker (HTTP ${response.status})`));
    process.exit(1);
  }
  return data;
}

async function runGDriveStatus(): Promise<void> {
  const res = await gdriveFetch('/api/gdrive/status');
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  console.log(styleText('bold', '\nclaude-mem Google Drive status\n'));
  console.log(`  Connected:     ${data.configured ? styleText('green', 'yes') : 'no (optional)'}`);
  console.log(`  Account:       ${data.accountEmail ?? 'none'}`);
  console.log(`  State:         ${data.state}`);
  console.log(`  Mode:          ${data.mode}`);
  console.log(`  Pending ops:   ${data.sync?.pending ?? 0}`);
  console.log(`  Last sync:     ${data.sync?.lastSyncAt ? new Date(data.sync.lastSyncAt).toLocaleString() : 'never'}`);
  console.log(`  Last backup:   ${data.backup?.lastBackupAt ? new Date(data.backup.lastBackupAt).toLocaleString() : 'never'}`);
  if (data.lastError) {
    console.log(`  Last error:    ${styleText('red', String(data.lastError))}`);
  }
}

async function runGDriveConnect(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      'client-id': { type: 'string' },
      'client-secret': { type: 'string' },
      mode: { type: 'string' },
    },
    allowPositionals: true,
  });
  const body: Record<string, string> = {};
  if (values['client-id']) body.clientId = values['client-id'];
  if (values['client-secret']) body.clientSecret = values['client-secret'];
  if (values.mode) {
    if (!(GDRIVE_MODES as readonly string[]).includes(values.mode)) {
      console.error(styleText('red', `Invalid --mode "${values.mode}". Expected one of: ${GDRIVE_MODES.join(', ')}`));
      process.exit(1);
    }
    body.mode = values.mode as GDriveMode;
  }

  const res = await gdriveFetch('/api/gdrive/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  console.log('Open this URL in your browser to link your personal Google Drive:');
  console.log(`  ${data.authUrl}\n`);
  openBrowser(String(data.authUrl));

  console.log('Waiting for Google sign-in...');
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const statusRes = await gdriveFetch('/api/gdrive/status');
    const status = await readJson(statusRes);
    if (status.connectError) {
      console.error(styleText('red', `Google Drive connection failed: ${status.connectError}`));
      process.exit(1);
    }
    if (status.configured) {
      console.log(styleText('green', `Connected Google Drive as ${status.accountEmail ?? 'your Google account'}.`));
      return;
    }
    if (!status.connecting) {
      break;
    }
  }
  console.error(styleText('red', 'Google Drive sign-in did not complete in time.'));
  process.exit(1);
}

async function runGDriveDisconnect(): Promise<void> {
  const res = await gdriveFetch('/api/gdrive/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  console.log(styleText('green', 'Google Drive disconnected. Local memories were kept on this computer.'));
}

async function runGDriveSync(): Promise<void> {
  const res = await gdriveFetch('/api/gdrive/sync/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  console.log(styleText('green', `Google Drive sync complete (pushed ${data.pushedOps ?? 0} ops, pulled ${data.pulledOps ?? 0} ops, uploaded ${data.uploadedMedia ?? 0} media).`));
}

async function runGDriveBackup(): Promise<void> {
  const res = await gdriveFetch('/api/gdrive/backup/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  const snap = data.snapshot ?? {};
  console.log(styleText('green', `Uploaded snapshot to Google Drive: ${snap.name} (${snap.bytes ?? 0} bytes, id=${snap.id})`));
}

async function runGDriveList(): Promise<void> {
  const res = await gdriveFetch('/api/gdrive/backup/list');
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
  if (snapshots.length === 0) {
    console.log('No Google Drive snapshots found.');
    return;
  }
  console.log(styleText('bold', '\nGoogle Drive snapshots:\n'));
  for (const snap of snapshots) {
    console.log(`  ${snap.id}  ${snap.name}  device=${snap.deviceId}  ${snap.bytes} B`);
  }
  console.log(`\nRestore one with: ${styleText('bold', 'npx claude-mem gdrive restore <file-id>')}`);
}

async function runGDriveRestore(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { restart: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const fileId = positionals[0];
  if (!fileId) {
    console.error('Usage: npx claude-mem gdrive restore <file-id> [--restart]');
    process.exit(1);
  }
  const res = await gdriveFetch('/api/gdrive/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId }),
  });
  const data = await readJson(res);
  if (!res.ok) {
    console.error(styleText('red', data.error ?? `HTTP ${res.status}`));
    process.exit(1);
  }
  console.log(styleText('green', `Snapshot ${data.staged?.snapshot ?? ''} verified and staged.`));
  if (values.restart) {
    runRestartCommand();
  } else {
    console.log(`Run ${styleText('bold', 'npx claude-mem restart')} to apply the restore.`);
  }
}

export async function runGDriveCommand(argv: string[] = []): Promise<void> {
  const sub = argv[0]?.toLowerCase() ?? 'status';
  const rest = argv.slice(1);
  switch (sub) {
    case 'status':
      await runGDriveStatus();
      break;
    case 'connect':
      await runGDriveConnect(rest);
      break;
    case 'disconnect':
      await runGDriveDisconnect();
      break;
    case 'sync':
      await runGDriveSync();
      break;
    case 'backup':
      await runGDriveBackup();
      break;
    case 'list':
      await runGDriveList();
      break;
    case 'restore':
      await runGDriveRestore(rest);
      break;
    case '-h':
    case '--help':
    case 'help':
      console.log(GDRIVE_HELP);
      break;
    default:
      console.error(styleText('red', `Unknown gdrive subcommand: ${sub}`));
      console.error(GDRIVE_HELP);
      process.exit(1);
  }
}

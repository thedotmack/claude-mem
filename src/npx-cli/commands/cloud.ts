/**
 * `npx claude-mem cloud trial --approve-code <code>`.
 *
 * The code is the device code the human reads back. This command does not open a card checkout.
 * A ready poll is stored with saveReadyPairing, the same writer the browser pairing uses.
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { stdin, stdout } from 'node:process';
import {
  pollInstallerPairingOnce,
  readyForPairing,
  saveReadyPairing,
  type InstallerOAuthPairing,
  type InstallerPollOutcome,
} from './install.js';
import {
  AGENT_FLOW_EXIT,
  AGENT_REQUEST_ERROR_WORDS,
  deleteAgentPairing,
  postCloudSyncTrial,
  readAgentPairing,
  type AgentPairingFile,
} from '../install/agent-cloud-sync.js';
import { DEFAULT_CLOUD_SYNC_OFFER } from '../../shared/setup-funnel.js';

const USAGE = `Start the no-card Cloud Sync trial after the human approves.

  npx claude-mem cloud trial --approve-code <device-code>

The device code is the one \`claude-mem login --email\` printed. Ask the human to read it.
This command does not open a card checkout.
`;

const POLL_CAP_MS = 60_000;
const DEFAULT_POLL_MS = 3_000;

function toInstallerPairing(file: AgentPairingFile): InstallerOAuthPairing {
  return {
    pairingId: file.pairing_id,
    secret: file.secret,
    userCode: file.user_code,
    authorizationUrl: file.authorization_url,
    // Poll and saveReadyPairing do not open this URL. The type still requires one.
    checkoutUrl: file.authorization_url,
    cloudSyncOffer: DEFAULT_CLOUD_SYNC_OFFER,
    shareWorkView: true,
    pollIntervalMs: DEFAULT_POLL_MS,
    ...(file.expires_at !== undefined ? { expiresAt: file.expires_at } : {}),
  };
}

async function readApprovalCode(flag: string | undefined): Promise<string | null> {
  if (flag !== undefined) return flag.trim();
  if (stdin.isTTY !== true || stdout.isTTY !== true) return null;
  const prompts = createInterface({ input: stdin, output: stdout });
  try {
    return (await prompts.question('Type the device code the installer showed: ')).trim();
  } finally {
    prompts.close();
  }
}

async function pollForReady(pairing: InstallerOAuthPairing): Promise<InstallerPollOutcome | 'timeout'> {
  const deadline = Math.min(pairing.expiresAt ?? Number.POSITIVE_INFINITY, Date.now() + POLL_CAP_MS);
  while (Date.now() < deadline) {
    const result = await pollInstallerPairingOnce(pairing);
    if (result.kind === 'ready' || result.kind === 'gone' || result.kind === 'join_failed') return result;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(pairing.pollIntervalMs, remaining)));
  }
  return 'timeout';
}

export async function runCloudCommand(argv: string[]): Promise<number> {
  const sub = argv[0]?.toLowerCase();
  if (sub === 'help' || sub === '--help' || sub === '-h' || argv.some(arg => arg === '--help' || arg === '-h')) {
    console.log(USAGE);
    return AGENT_FLOW_EXIT.ok;
  }
  if (sub !== 'trial') {
    console.error(`Unknown cloud command: ${sub ?? '(none)'}`);
    console.error(USAGE);
    return AGENT_FLOW_EXIT.failed;
  }
  return runTrial(argv.slice(1));
}

async function runTrial(argv: string[]): Promise<number> {
  let approveCode: string | undefined;
  try {
    const parsed = parseArgs({
      args: argv,
      options: { 'approve-code': { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    approveCode = parsed.values['approve-code'];
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return AGENT_FLOW_EXIT.failed;
  }

  const file = readAgentPairing();
  if (!file?.access_token) {
    console.error('Sign in first: npx claude-mem login --code <code-from-the-human>');
    return AGENT_FLOW_EXIT.pairing_unusable;
  }
  if (file.expires_at !== undefined && file.expires_at <= Date.now()) {
    console.error(AGENT_REQUEST_ERROR_WORDS.pairing_expired);
    return AGENT_FLOW_EXIT.pairing_unusable;
  }

  const given = await readApprovalCode(approveCode);
  if (!given || given !== file.user_code) {
    console.error('The trial was not started. The device code did not match.');
    return AGENT_FLOW_EXIT.approval_required;
  }

  const trial = await postCloudSyncTrial({ accessToken: file.access_token, pairing: file });
  if (!trial.ok) {
    console.error(trial.message);
    return trial.exitCode;
  }

  const polled = await pollForReady(toInstallerPairing(file));
  if (polled === 'timeout') {
    console.error('The trial request was accepted, but this machine did not receive a setup token yet. Run npx claude-mem cloud trial --approve-code again with the same device code.');
    return AGENT_FLOW_EXIT.failed;
  }
  if (polled.kind === 'gone') {
    console.error('This browser authorization expired. Run npx claude-mem login --email again.');
    return AGENT_FLOW_EXIT.failed;
  }
  if (polled.kind === 'join_failed') {
    console.error('cmem.ai refused the trial.');
    return AGENT_FLOW_EXIT.failed;
  }
  if (polled.kind !== 'ready') {
    console.error('cmem.ai did not finish the trial.');
    return AGENT_FLOW_EXIT.failed;
  }
  const accepted = readyForPairing(toInstallerPairing(file), polled);
  if (!accepted || !saveReadyPairing(toInstallerPairing(file), accepted)) {
    console.error('The trial was accepted, but this machine could not store the Cloud Sync connection.');
    return AGENT_FLOW_EXIT.failed;
  }
  deleteAgentPairing();
  console.log('Cloud Sync trial is on for this machine.');
  return AGENT_FLOW_EXIT.ok;
}

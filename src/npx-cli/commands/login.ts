/**
 * `npx claude-mem login --email <addr>` then `npx claude-mem login --code <code>`.
 *
 * The pairing is the installer's existing device flow (startInstallerOAuthPairing).
 * Email and the code go to the agent signup endpoints, not to the OAuth start body.
 */
import { parseArgs } from 'node:util';
import {
  lastOAuthStartErrorMessage,
  startInstallerOAuthPairing,
  type InstallerOAuthPairing,
} from './install.js';
import {
  acceptableAgentEmail,
  AGENT_FLOW_EXIT,
  AGENT_REQUEST_ERROR_WORDS,
  postAgentSignupEmail,
  postAgentSignupVerify,
  readAgentPairing,
  writeAgentPairing,
  type AgentPairingFile,
} from '../install/agent-cloud-sync.js';
import { DEFAULT_CLOUD_SYNC_OFFER } from '../../shared/setup-funnel.js';

const USAGE = `Sign in to cmem.ai from the terminal.

  npx claude-mem login --email <address>
  npx claude-mem login --code <code-from-the-human>

The email command sends a one-time code and prints a cmem.ai sign-in link.
The code command exchanges the code the human reads back. It does not start a trial.
`;

const CODE_SENT_LINE = 'A sign-in code was sent to that email.';

function printPairing(file: AgentPairingFile): void {
  console.log(`Sign in at cmem.ai: ${file.authorization_url}`);
  console.log(`Device code (the human reads this): ${file.user_code}`);
}

export function pairingFromStart(started: InstallerOAuthPairing, email: string): AgentPairingFile {
  return {
    pairing_id: started.pairingId,
    secret: started.secret,
    user_code: started.userCode,
    authorization_url: started.authorizationUrl,
    ...(started.expiresAt !== undefined ? { expires_at: started.expiresAt } : {}),
    email,
  };
}

export async function runLoginCommand(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv.some(arg => arg === '--help' || arg === '-h')) {
    console.log(USAGE);
    return argv.length === 0 ? AGENT_FLOW_EXIT.failed : AGENT_FLOW_EXIT.ok;
  }
  let email: string | undefined;
  let code: string | undefined;
  try {
    const parsed = parseArgs({
      args: argv,
      options: { email: { type: 'string' }, code: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    email = parsed.values.email;
    code = parsed.values.code;
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return AGENT_FLOW_EXIT.failed;
  }
  if (email !== undefined && code !== undefined) {
    console.error('Pass --email and --code in separate commands. The code arrives after the email.');
    return AGENT_FLOW_EXIT.failed;
  }
  if (email !== undefined) return sendLoginEmail(email);
  if (code !== undefined) return verifyLoginCode(code);
  console.error(USAGE);
  return AGENT_FLOW_EXIT.failed;
}

async function sendLoginEmail(email: string): Promise<number> {
  if (!acceptableAgentEmail(email)) {
    console.error(AGENT_REQUEST_ERROR_WORDS.invalid_email);
    return AGENT_FLOW_EXIT.email_not_sent;
  }
  const started = await startInstallerOAuthPairing({
    source: 'npx-installer',
    cloudSyncOffer: DEFAULT_CLOUD_SYNC_OFFER,
  });
  if (!started) {
    console.error(lastOAuthStartErrorMessage() ?? 'Could not start a sign-in with cmem.ai.');
    return AGENT_FLOW_EXIT.failed;
  }
  const file = pairingFromStart(started, email.trim());
  try {
    writeAgentPairing(file);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : 'Could not store the sign-in on this machine.');
    return AGENT_FLOW_EXIT.failed;
  }
  printPairing(file);
  const sent = await postAgentSignupEmail({ email: email.trim(), pairingId: started.pairingId });
  if (!sent.ok) {
    console.error(sent.message);
    return sent.exitCode;
  }
  console.log(CODE_SENT_LINE);
  return AGENT_FLOW_EXIT.ok;
}

async function verifyLoginCode(code: string): Promise<number> {
  const pairing = readAgentPairing();
  if (!pairing?.email) {
    console.error(AGENT_REQUEST_ERROR_WORDS.unknown_pairing);
    return AGENT_FLOW_EXIT.pairing_unusable;
  }
  const verified = await postAgentSignupVerify({ email: pairing.email, code, pairing });
  if (!verified.ok) {
    console.error(verified.message);
    return verified.exitCode;
  }
  console.log('Signed in. The trial has not started.');
  return AGENT_FLOW_EXIT.ok;
}

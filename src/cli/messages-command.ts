import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { acknowledgeClaudeMemMessage } from '../shared/claude-mem-messages.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { loadDocument, settingsTarget, updateSettingsDocument } from '../shared/settings-document.js';
import { isWelcomeHintEnabled } from '../shared/welcome-hint-setting.js';

/** The existing opt-out the session-start hook reads (#6589); this command only makes it easy to find. */
const MESSAGES_SETTING = 'CLAUDE_MEM_WELCOME_HINT_ENABLED';
const SHARED_SETTING_NOTE = `${MESSAGES_SETTING} also controls the first-run welcome hint.`;

const usage = [
  'Usage: claude-mem messages <command>',
  '',
  'The "Messages from Claude-Mem" note is on by default.',
  '  status                    Show whether it is on and which messages were dispatched locally',
  `  enable                    Turn it on (writes ${MESSAGES_SETTING}=true to settings.json)`,
  `  disable                   Turn it off (writes ${MESSAGES_SETTING}=false to settings.json)`,
  '  acknowledge <message-id>  Record a local acknowledgment for a dispatched message',
  '',
  SHARED_SETTING_NOTE,
].join('\n');

const failureMessages = {
  unknown: 'Unknown Claude-Mem message.',
  'not-dispatched': 'This Claude-Mem message has not been dispatched on this installation.',
  unavailable: 'Could not record the acknowledgment on this installation.',
} satisfies Record<Exclude<ReturnType<typeof acknowledgeClaudeMemMessage>, 'acknowledged' | 'already-acknowledged'>, string>;

/** settings.json is the only settings file read; resolveDataDir honors CLAUDE_MEM_DATA_DIR at call time. */
function settingsPath(): string {
  return join(resolveDataDir(), 'settings.json');
}

function receiptIds(suffix: string, names: string[]): string[] {
  return names.filter(name => name.endsWith(suffix)).map(name => name.slice(0, -suffix.length)).sort();
}

/** Same precedence the hook reads with: the environment over settings.json, else the default. */
function statusLines(): string[] {
  const env = process.env[MESSAGES_SETTING];
  const path = settingsPath();
  let value = 'true';
  let source = 'default';
  const loaded = loadDocument(path);
  if (env !== undefined) {
    value = env;
    source = 'environment';
  } else if (loaded.error) {
    source = `default (unreadable ${path})`;
  } else if (loaded.exists && loaded.document) {
    const raw = settingsTarget(loaded.document)[MESSAGES_SETTING];
    const coerced = typeof raw === 'boolean' ? String(raw) : raw;
    if (typeof coerced === 'string' && coerced !== '') {
      value = coerced;
      source = path;
    }
  }
  const lines = [
    `Messages from Claude-Mem: ${isWelcomeHintEnabled(value) ? 'enabled' : 'disabled'} (${MESSAGES_SETTING}=${value}, from ${source})`,
    SHARED_SETTING_NOTE,
  ];
  const receipts = join(resolveDataDir(), 'messages-from-claude-mem');
  if (existsSync(receipts)) {
    const names = readdirSync(receipts);
    const dispatched = receiptIds('.dispatched.json', names);
    const acknowledged = receiptIds('.acknowledged.json', names);
    if (dispatched.length) lines.push(`Dispatched: ${dispatched.join(', ')}`);
    if (acknowledged.length) lines.push(`Acknowledged: ${acknowledged.join(', ')}`);
  }
  return lines;
}

function writeMessagesSetting(enabled: boolean): number {
  const path = settingsPath();
  try { mkdirSync(join(path, '..'), { recursive: true }); } catch { /* updateSettingsDocument reports write failures */ }
  const result = updateSettingsDocument(path, { [MESSAGES_SETTING]: enabled ? 'true' : 'false' });
  if (result.status === 'refused') {
    const detail = result.error instanceof Error ? result.error.message : String(result.error);
    process.stderr.write(`Could not update ${path}: ${detail}\n`);
    return 1;
  }
  process.stdout.write(`Messages from Claude-Mem are now ${enabled ? 'enabled' : 'disabled'} (${path}). ${SHARED_SETTING_NOTE}\n`);
  return 0;
}

/** Only an issued first-party message can be acknowledged. Every command here is local. */
export function runMessagesCommand(args: string[]): number {
  const [action, id] = args;
  if (args.length === 1 && (action === '--help' || action === '-h')) {
    process.stdout.write(usage + '\n');
    return 0;
  }
  if (action === 'status' && args.length === 1) {
    process.stdout.write(statusLines().join('\n') + '\n');
    return 0;
  }
  if (action === 'enable' && args.length === 1) return writeMessagesSetting(true);
  if (action === 'disable' && args.length === 1) return writeMessagesSetting(false);
  if (action !== 'acknowledge' || !id || args.length !== 2) {
    process.stderr.write(usage + '\n');
    return 1;
  }

  const status = acknowledgeClaudeMemMessage(id);
  if (status === 'acknowledged' || status === 'already-acknowledged') {
    process.stdout.write(`Acknowledged Claude-Mem message ${id}.\n`);
    return 0;
  }
  process.stderr.write(failureMessages[status] + '\n');
  return 1;
}

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { acknowledgeClaudeMemMessage, isMessagesDeliveryEnabled } from '../shared/claude-mem-messages.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { loadDocument, settingsTarget, updateSettingsDocument } from '../shared/settings-document.js';

const usage = [
  'Usage: claude-mem messages <command>',
  '',
  'In-session messages are off by default (CLAUDE_MEM_MESSAGES).',
  '  status                    Show whether they are enabled and which were dispatched locally',
  '  enable                    Turn them on (writes CLAUDE_MEM_MESSAGES=on to settings.json)',
  '  disable                   Turn them off (writes CLAUDE_MEM_MESSAGES=off to settings.json)',
  '  acknowledge <message-id>  Record a local acknowledgment for a dispatched message',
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
  const env = process.env.CLAUDE_MEM_MESSAGES;
  const path = settingsPath();
  let value = 'off';
  let source = 'default';
  const loaded = loadDocument(path);
  if (env !== undefined) {
    value = env;
    source = 'environment';
  } else if (loaded.error) {
    source = `default (unreadable ${path})`;
  } else if (loaded.exists && loaded.document) {
    const raw = settingsTarget(loaded.document).CLAUDE_MEM_MESSAGES;
    const coerced = typeof raw === 'boolean' ? String(raw) : raw;
    if (typeof coerced === 'string' && coerced !== '') {
      value = coerced;
      source = path;
    }
  }
  const lines = [`In-session messages: ${isMessagesDeliveryEnabled(value) ? 'enabled' : 'disabled'} (CLAUDE_MEM_MESSAGES=${value}, from ${source})`];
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

function writeMessagesSetting(value: 'on' | 'off'): number {
  const path = settingsPath();
  try { mkdirSync(join(path, '..'), { recursive: true }); } catch { /* updateSettingsDocument reports write failures */ }
  const result = updateSettingsDocument(path, { CLAUDE_MEM_MESSAGES: value });
  if (result.status === 'refused') {
    const detail = result.error instanceof Error ? result.error.message : String(result.error);
    process.stderr.write(`Could not update ${path}: ${detail}\n`);
    return 1;
  }
  process.stdout.write(`In-session messages are now ${value === 'on' ? 'enabled' : 'disabled'} (${path}).\n`);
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
  if (action === 'enable' && args.length === 1) return writeMessagesSetting('on');
  if (action === 'disable' && args.length === 1) return writeMessagesSetting('off');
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

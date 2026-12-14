import { createHash } from 'node:crypto';
import { existsSync, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { readContainedFile, readContainedJsonlWindow } from '../services/media/files.js';
import { isDeliverablesCaptureEnabled } from '../shared/deliverables-transcript.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { shouldTrackProject } from '../shared/should-track-project.js';
import type { NormalizedHookInput } from './types.js';

const MAX_LOG_BYTES = 8 * 1024 * 1024;
export type SourceRow = Record<string, any>;
class AmbiguousSessionFile extends Error {}

function logRows(root: string, file: string, at: number, eventTime: (row: SourceRow) => number): SourceRow[] {
  const {first, tail} = readContainedJsonlWindow(root,file,MAX_LOG_BYTES);
  const rows = tail.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  if (first) {
    // The skipped part predates this request only when the oldest complete
    // tail record itself predates the acknowledged submit.
    const oldest = eventTime(rows[0]);
    if (!(oldest > 0 && oldest < at)) return [];
    rows.unshift(JSON.parse(first.toString('utf8')));
  }
  return rows;
}

// Open only the indicated session's files. Kiro chooses the workspace directory
// name internally. Two matching session directories cannot decide ownership.
function sessionFile(root: string, name: string): string | undefined {
  if (basename(name) !== name || name === '.' || name === '..') return;
  const dirs = opendirSync(root);
  let match: string | undefined;
  try {
    for (let count=0, entry; (entry=dirs.readSync()); count++) {
      if (count >= 256) throw new AmbiguousSessionFile();
      if (!entry.isDirectory() || !/^[a-f0-9]{16}$/i.test(entry.name)) continue;
      const path = join(root,entry.name,name);
      if (!existsSync(path)) continue;
      if (match) throw new AmbiguousSessionFile();
      match=path;
    }
  } finally { dirs.closeSync(); }
  return match;
}

export function kiroRows(input: NormalizedHookInput, at: number): SourceRow[] | undefined {
  if (!/^sess_[a-f0-9-]{36}$/i.test(input.sessionId)) return;
  const root = realpathSync(join(process.env.KIRO_HOME || join(homedir(), '.kiro'), 'sessions'));
  const match = sessionFile(root,input.sessionId);
  if (!match) return;
  const meta = JSON.parse(readContainedFile(root, join(match,'session.json'), 256*1024).toString('utf8'));
  if (meta.id !== input.sessionId || meta.workspacePaths?.length !== 1 || meta.workspacePaths[0] !== input.cwd) return;
  return logRows(root,join(match,'messages.jsonl'),at,row => Date.parse(row.timestamp));
}


export function atomRows(input: NormalizedHookInput, at: number, atSubmit = false): SourceRow[] | undefined {
  const root = resolve(process.env.ATOMCODE_HOME || join(homedir(),'.atomcode'), 'sessions');
  const filename = input.sessionId + '.events';
  const path = sessionFile(root,filename);
  if (!path || (!atSubmit && (!input.transcriptPath || resolve(input.transcriptPath) !== path))) return;
  const [header,...rows] = logRows(root,path,at,row => row.at);
  if (header?.header?.id !== input.sessionId || header.header.cwd !== input.cwd || header.header.parent ||
      header.header.inherited || header.header.member || header.header.label) return;
  return rows;
}

export function boundaryId(input: NormalizedHookInput, row: SourceRow): string | undefined {
  const fields = input.platform === 'kiro' ? [row.id,row.timestamp] : [row.event.turn,row.seq,row.at];
  if (fields.some(value => value === undefined || value === null)) return;
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/** Look only for a freshly opened boundary during the synchronous submit.
 * AtomCode commits TurnStart before the external hooks and logs the modified
 * UserMessage afterwards. Kiro may already have committed its user row. */
export function nativeSubmitBoundary(input: NormalizedHookInput): string | undefined {
  const now=Date.now();
  try {
    if (!input.cwd || !shouldTrackProject(input.cwd) ||
        !isDeliverablesCaptureEnabled(loadFromFileOnce().CLAUDE_MEM_DELIVERABLES_ENABLED)) return;
    if (input.platform === 'kiro') {
      const rows=kiroRows(input,now) ?? [];
      const index=rows.map(row=>row.payload.type).lastIndexOf('user');
      if (index<0) return;
      const user=rows[index], time=Date.parse(user.timestamp);
      if (user.payload.content !== input.prompt || typeof user.id !== 'string' || !user.id ||
          !(time<=now && now-time<60_000) || rows.slice(index+1).some(row=>row.payload.type!=='turn_start')) return;
      return boundaryId(input,user);
    }
    if (input.platform === 'atomcode') {
      const row=atomRows(input,now,true)?.at(-1);
      if (row?.event.kind !== 'turn_start' || !Number.isSafeInteger(row.seq) || !Number.isSafeInteger(row.event.turn)
          || !Number.isSafeInteger(row.at) || row.at>now || now-row.at>=60_000) return;
      return boundaryId(input,row);
    }
  } catch (error) {
    // Once multiple locations could own a submit, removing one cannot prove
    // which log was authoritative. Leave the new submit without a receipt.
    if (error instanceof AmbiguousSessionFile) throw error;
    // A missing log can still record a subsequently committed, unmodified prompt.
  }
}

import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, isAbsolute } from 'node:path';
import { readTranscriptTail } from '../shared/advisor-transcript.js';
import { AgentTextIndex, isAgentWritten, provenanceFingerprint } from '../services/prompt-import/owner-prompt-filter.js';

function contentText(value:unknown):string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.flatMap(part=>part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n') : '';
}

/** Claude's regular UserPromptSubmit can omit origin metadata. Bind the hook to
 * the newest native turn; an older equal string, sidechain or scheduled turn
 * cannot attest a submission. Never scan a whole transcript in a hook. */
export function nativeClaudeOwnerTurn(path:string|undefined,session:string,prompt:string,now:number,
  configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude')):string|undefined {
  if (!path || basename(path) !== session+'.jsonl') return;
  try {
    const native = realpathSync(path);
    const under = relative(realpathSync(join(configDir,'projects')),native);
    if (under.startsWith('..') || isAbsolute(under) || !statSync(native).isFile()) return;
    const records = readTranscriptTail(native,128*1024).text.split('\n').filter(line=>line.trim()).map(line=>JSON.parse(line));
    const record = [...records].reverse().find(row=>row?.type === 'user' || row?.type === 'assistant');
    const index = records.indexOf(record);
    const at = Date.parse(record?.timestamp);
    if (record?.type !== 'user' || record.sessionId !== session || !Number.isSafeInteger(at)
      || now-at<0 || now-at>30_000 || record.origin?.kind !== 'human' || record.isMeta || record.isSidechain
      || !['cli','claude-desktop'].includes(record.entrypoint) || !/^[a-zA-Z0-9_-]{1,128}$/.test(record.uuid ?? '')
      || contentText(record.message?.content).trim() !== prompt.trim()) return;
    const fingerprint = provenanceFingerprint(prompt);
    const agent = new AgentTextIndex(fingerprint ? [fingerprint] : []);
    if (fingerprint) for (const earlier of records.slice(0,index)) {
      if (earlier?.type === 'assistant') agent.add(Math.floor(Date.parse(earlier.timestamp)/1000),contentText(earlier.message?.content));
    }
    if (!isAgentWritten(Math.floor(at/1000),prompt,agent)) return 'live-claude:'+record.uuid;
  } catch { /* Missing, torn or unreadable transcript: origin is unknown. */ }
}

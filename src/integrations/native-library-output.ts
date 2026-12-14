import { resolveDataDir } from '../shared/data-dir.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { NormalizedHookInput } from '../cli/types.js';
import { WORK_STATE_WRITE_TOOL } from '../shared/work-state-tool.js';
import { stripMemoryTags } from '../utils/tag-stripping.js';
import { isPublicationTool } from '../services/work-view/work-product.mjs';

export type NativeWorkerTarget = {host:string;port:number;url:string;script?:string;dataDir?:string;ingestToken?:string;transport?:string};
type NativeServerTarget = {mode:'server';baseUrl:string;apiKey:string;projectId:string;dataDir:string};

/** OpenClaw posts directly to its plugin-configured HTTP endpoint. An explicitly
 * configured tunnel to that endpoint still needs the remote transport and grant. */
export function openClawLibraryTarget(host: string, port: number, url: string, script: string): NativeWorkerTarget | undefined {
  const settings = loadFromFileOnce();
  const configured = settings.CLAUDE_MEM_WORKER_URL.trim().replace(/\/$/,'');
  if (configured && configured !== url) return;
  const remote = !!configured || settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT === 'http';
  if (remote && !settings.CLAUDE_MEM_WORKER_INGEST_TOKEN) return;
  return {host,port,script,url:configured,transport:remote?'http':'filesystem',
    dataDir:resolveDataDir(),
    ingestToken:remote?settings.CLAUDE_MEM_WORKER_INGEST_TOKEN:''};
}

/** The extension verified this completion against its live public request.
 * Keep its host process small and its credentials/bytes on the producing host. */
export async function captureNativeLibraryOutput(input: NormalizedHookInput, target?: NativeWorkerTarget | NativeServerTarget): Promise<void> {
  const finalAnswer = input.platform === 'openclaw' && input.turnId && input.lastAssistantMessage?.includes('](');
  if (finalAnswer && !stripMemoryTags(input.prompt || '').trim()) return;
  if (!finalAnswer && (!input.toolUseId || !input.toolName)) return;
  const image = Array.isArray(input.toolResponse) && input.toolResponse.some(part => part?.type === 'image');
  const name = input.toolName || '';
  if (!finalAnswer && !image && !['write','edit','multiedit','notebookedit','apply_patch','write_file','edit_file'].includes(name.toLowerCase())
      && !WORK_STATE_WRITE_TOOL.test(name) && !isPublicationTool(name)) return;
  // A standalone OpenClaw package can own both installed bundles beside each other.
  const worker = target && 'host' in target ? target : undefined;
  const server = target && 'apiKey' in target ? target : undefined;
  if (input.platform === 'openclaw' && worker && !['127.0.0.1','localhost','::1','[::1]'].includes(worker.host)) return;
  const sibling = worker?.script || (typeof __dirname === 'string' ? join(__dirname,'hook-service.cjs') : '');
  const script = sibling && existsSync(sibling) ? sibling : join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'hook-service.cjs');
  if (!existsSync(script)) return;
  const timeout = finalAnswer ? 20_000 : 3_000;
  const args = [script, 'hook', input.platform!, 'library-output'];
  const payload = JSON.stringify(finalAnswer ? {...input,prompt:undefined,lastAssistantMessage:stripMemoryTags(input.lastAssistantMessage!)} : input);
  const env = {...sanitizeEnv(process.env), ...(process.versions.bun && {BUN_BE_BUN:'1'}),
    ...(target?.dataDir && {CLAUDE_MEM_DATA_DIR:target.dataDir}),
    ...(worker && {CLAUDE_MEM_RUNTIME:'worker',CLAUDE_MEM_WORKER_URL:worker.url,CLAUDE_MEM_WORKER_HOST:worker.host,CLAUDE_MEM_WORKER_PORT:String(worker.port)}),
    ...(worker?.transport && {CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:worker.transport}),
    ...(worker?.ingestToken !== undefined && {CLAUDE_MEM_WORKER_INGEST_TOKEN:worker.ingestToken}),
    ...(server && {CLAUDE_MEM_RUNTIME:'server',CLAUDE_MEM_SERVER_URL:server.baseUrl,CLAUDE_MEM_SERVER_API_KEY:server.apiKey,CLAUDE_MEM_SERVER_PROJECT_ID:server.projectId})};
  // Bun can supply a bounded in-memory stdin directly. Keep host output out of
  // command lines and files on both runtimes.
  if (typeof Bun !== 'undefined' && process.versions.bun) {
    try {
      const child = Bun.spawn([process.execPath, ...args], {stdin: new Blob([payload]), stdout: 'ignore', stderr: 'ignore', env});
      const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
      try { await child.exited; } finally { clearTimeout(timer); }
    } catch { /* Capture is best effort. */ }
    return;
  }
  await new Promise<void>(resolve => {
    const child = spawn(process.execPath, args, {
      stdio: ['pipe','ignore','ignore'], windowsHide: true, timeout, env,
    });
    child.on('error', () => resolve());
    child.on('close', () => resolve());
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}

/** One live scope per host session. Forget a call on a new prompt, even when
 * the new prompt has the same text. A result after restart has no scope. */
export class NativeLibraryTurns {
  private readonly turns = new Map<string, {calls: Map<string, string | null>; stamp?: number}>();
  prompt(session: string, publicPrompt: boolean): ((stamp: number) => void) | undefined {
    this.turns.delete(session);
    if (!publicPrompt) return;
    if (this.turns.size >= 1000) this.turns.delete(this.turns.keys().next().value!);
    const turn: {calls: Map<string, string | null>; stamp?: number} = {calls: new Map()};
    this.turns.set(session, turn);
    // A delayed acknowledgement can only update the turn that sent the request.
    return stamp => { turn.stamp = stamp; };
  }
  requestStartedAt(session: string): number | undefined {
    return this.turns.get(session)?.stamp;
  }
  begin(session: string, id?: string, tool = ''): void {
    const calls = this.turns.get(session)?.calls;
    if (!calls || !id) return;
    if (calls.has(id)) {
      calls.set(id, null);
      return;
    }
    if (calls.size >= 256) calls.delete(calls.keys().next().value!);
    calls.set(id, tool);
  }
  complete(session: string, id?: string, tool = ''): boolean {
    const calls = this.turns.get(session)?.calls;
    if (!calls || !id) return false;
    const matched = calls.get(id) === tool;
    calls.delete(id);
    return matched;
  }
}

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import type { CloudSync } from '../../src/services/sync/CloudSync.js';
import type { FeedPrincipal } from '../../src/services/work-view/feed-reader.js';
import type { IngestContext } from '../../src/services/worker/http/shared.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
export const unmentionedTitle = 'Draft appendix.html';

export function libraryWriteSpool(directory: string) {
  return new HookSpool(join(directory, 'producer', 'state', 'hook-spool'));
}

export function libraryIngestContext(store: SessionStore, sync: CloudSync, principal: () => FeedPrincipal): IngestContext {
  return {dbManager: {getSessionStore: () => store, getCloudSync: () => sync} as IngestContext['dbManager'],
    libraryPolicy: () => ({principal:principal(), capture:true, media:true, share:true}),
    sessionManager:null!, eventBroadcaster:null!};
}

export function capturedAssetId(store: SessionStore, digest: string) {
  return store.db.query<{id:string},[string,string]>(`SELECT r.asset_id AS id FROM library_source_refs r
    JOIN deliverables d ON d.id=r.deliverable_id JOIN library_output_details o ON o.deliverable_id=d.id
    WHERE d.title=? AND d.sha256=? AND d.declared=0 AND o.signal='write' AND o.failure_code='mime_mismatch'`)
    .get(unmentionedTitle,digest)?.id;
}

/** The real Stop Library collector sees a confirmed write, followed by a final answer without a file link. */
export async function unmentionedLibraryWrite(directory: string, contentSessionId: string, prompt: string, originDeviceId: string, workerOrigin?: string, nativePromptUuid?: string) {
  const title = unmentionedTitle;
  const cwd = join(directory, 'outputs');
  mkdirSync(cwd, {recursive:true});
  const path = join(cwd, title);
  const bytes = Buffer.from('This draft has no HTML markup.');
  writeFileSync(path, bytes);
  const transcriptPath = join(directory, 'output-turn.jsonl');
  const timestamp = new Date().toISOString();
  const finalAnswer = 'Finished preparing the notes.';
  const rows = [
    { ...(nativePromptUuid && {sessionId:contentSessionId, uuid:nativePromptUuid, entrypoint:'cli', origin:{kind:'human'}}), type:'user',message:{role:'user',content:prompt}},
    {type:'assistant',timestamp,message:{role:'assistant',content:[{type:'tool_use',id:'write-appendix',name:'Write',input:{file_path:path}}]}},
    {type:'user',timestamp,message:{role:'user',content:[{type:'tool_result',tool_use_id:'write-appendix',content:'File written'}]}},
    {type:'assistant',sessionId:contentSessionId,uuid:'notes-complete',timestamp,message:{role:'assistant',content:finalAnswer}},
  ];
  writeFileSync(transcriptPath,rows.map(row => JSON.stringify(row)).join('\n'));
  const input = {sessionId:contentSessionId, cwd, transcriptPath, platform:'claude-code', lastAssistantMessage:finalAnswer};
  const child = Bun.spawn([process.execPath, import.meta.path, JSON.stringify(input), workerOrigin ?? ''], {
    stdout:'ignore', stderr:'pipe', env:{
      PATH:process.env.PATH, HOME:directory, CLAUDE_MEM_DATA_DIR:join(directory,'producer'),
      CLAUDE_MEM_RUNTIME:'worker', CLAUDE_MEM_OBSERVER_ENABLED:'false', CLAUDE_MEM_DELIVERABLES_ENABLED:'true',
      CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true', CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:originDeviceId,
      CLAUDE_MEM_WORKER_HOST:'127.0.0.1', CLAUDE_MEM_WORKER_PORT:workerOrigin ? new URL(workerOrigin).port : '1',
    },
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (exitCode !== 0) throw new Error('Library collector failed: '+stderr);
  return {title,digest:createHash('sha256').update(bytes).digest('hex'),reason:'The file contents do not match the declared format.'};
}

if (import.meta.main) {
  const [raw, origin] = process.argv.slice(2);
  const nativeFetch = fetch;
  globalThis.fetch = ((target: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : String(target));
    if (url.hostname !== '127.0.0.1' || url.origin !== origin || url.pathname !== '/api/spool/nudge') {
      throw new Error('Only the fixture worker can receive a spool nudge');
    }
    return nativeFetch(target, {...init, redirect:'error'});
  }) as typeof fetch;
  const {captureDeliverables} = await import('../../src/cli/deliverables-capture.js');
  const {settleHookSpoolNudges} = await import('../../src/cli/spool-hook-event.js');
  await captureDeliverables(JSON.parse(raw));
  await settleHookSpoolNudges();
}

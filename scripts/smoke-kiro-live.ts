// Run on the local worker host with installed Kiro IDE hooks, Library media capture,
// and a My Work writer configured to publish delivery inspections.
// bun scripts/smoke-kiro-live.ts <worker-data-directory>
// Output timestamps are epoch milliseconds. The hook receipt records the acknowledged submit time.
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { kiroRows, boundaryId } from '../src/cli/native-stop-log.js';
import { offeredPaths } from '../src/cli/native-stop-outputs.js';
import { readContainedFile } from '../src/services/media/files.js';
import { inspectDeliveryFile } from '../src/services/work-view/inspect-delivery-file.js';
import { libraryOutputIdentity } from '../src/shared/library-output-identity.js';
import { inspectCriteria, inspectionDigest, requestedFiles } from '../src/services/work-view/delivery-criteria.js';
import { canonicalJson } from '../src/services/sync/CanonicalContent.js';

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
interface Probe {
  cwd: string;
  dataDir: string;
  prompt: string;
  file: string;
  text: string;
}
interface Submit { id: number; sessionId: string; at: number; binding: string; revision: string }

export function kiroProbePrompt(file: string, text: string) {
  return `Create "${file}".\nInclude the exact text "${text}".`;
}

export async function verifyKiroTurn(db: Database, probe: Probe) {
  const { cwd, dataDir, prompt, file, text } = probe;
  const requestHash = hash(prompt);
  const submits = db.query<Submit, [string, string, string]>(`
    SELECT p.id, s.content_session_id sessionId, p.created_at_epoch at, p.sync_rev revision, i.binding
    FROM user_prompts p JOIN sdk_sessions s ON s.id=p.session_db_id
    JOIN library_inspection_requests i ON i.prompt_id=p.id AND i.request_hash=?
    WHERE s.platform_source='kiro' AND s.cwd=? AND p.prompt_text=? LIMIT 2`).all(requestHash, cwd, prompt);
  if (submits.length !== 1) throw Error('Expected one public Kiro submit with a matching worker grant');
  const submit = submits[0];

  const receiptPath = join(dataDir, 'state', 'library-requests', hash(JSON.stringify(['kiro', submit.sessionId])));
  const [receipt, ack, ...events] = readContainedFile(dataDir, receiptPath, 256 * 1024).toString()
    .trimEnd().split('\n').map(line => JSON.parse(line));
  if (receipt.originalDigest !== hash(JSON.stringify(prompt)) || !receipt.token || ack?.at !== submit.at ||
      hash(hash(JSON.stringify(receipt.token))) !== submit.binding) throw Error('Missing matching local hook acknowledgement');

  const input = { cwd, sessionId: submit.sessionId, platform: 'kiro' };
  const rows = kiroRows(input, submit.at) ?? [];
  const users = rows.filter(row => row.payload.type === 'user');
  const user = users.at(-1);
  if (user?.payload.content !== prompt || (ack.boundary ? boundaryId(input, user) !== ack.boundary :
      !(Date.parse(user.timestamp) >= submit.at && users.filter(row => Date.parse(row.timestamp) >= submit.at).length === 1))) {
    throw Error('Missing acknowledged native user row');
  }
  const turn = rows.slice(rows.indexOf(user) + 1);
  const starts = turn.filter(row => row.payload.type === 'turn_start');
  const execution = starts[0]?.payload.executionId;
  if (starts.length !== 1 || typeof execution !== 'string' || !execution ||
      turn.some(row => row.payload.executionId && row.payload.executionId !== execution)) {
    throw Error('Expected one native execution');
  }
  const path = join(cwd, file);
  const writes = turn.slice(turn.indexOf(starts[0]) + 1).filter(row => row.payload.type === 'tool_call' && row.payload.executionId === execution &&
    ['fsWrite', 'fs_write'].includes(row.payload.toolName) && typeof row.payload.args?.path === 'string' &&
    resolve(cwd, row.payload.args.path) === path);
  const callId = writes[0]?.payload.toolCallId;
  const calls = turn.filter(row => row.payload.type === 'tool_call' && row.payload.toolCallId === callId);
  const results = turn.filter(row => row.payload.type === 'tool_result' && row.payload.toolCallId === callId);
  const result = results[0];
  if (writes.length !== 1 || typeof callId !== 'string' || !callId || calls.length !== 1 || results.length !== 1 ||
      result.payload.executionId !== execution || result.payload.success !== true || turn.indexOf(result) <= turn.indexOf(writes[0])) {
    throw Error('Missing unique successful native write result');
  }
  const nativeWriteResultAt = Date.parse(result.timestamp);

  const ends = turn.filter(row => row.payload.type === 'turn_end');
  const end = ends[0];
  if (ends.length !== 1 || end.payload.executionId !== execution || end.payload.stopReason !== 'end_turn' ||
      turn.indexOf(end) <= turn.indexOf(result) || turn.slice(turn.indexOf(end) + 1).some(row => row.payload.executionId)) {
    throw Error('Missing unique completed native turn');
  }
  const nativeUserAt = Date.parse(user.timestamp);
  const nativeStartAt = Date.parse(starts[0].timestamp);
  const nativeCallAt = Date.parse(writes[0].timestamp);
  const nativeTurnEndAt = Date.parse(end.timestamp);
  if (!(nativeUserAt <= nativeStartAt && nativeStartAt <= nativeCallAt && submit.at < nativeCallAt &&
      nativeCallAt <= nativeWriteResultAt && nativeWriteResultAt <= nativeTurnEndAt && nativeTurnEndAt <= Date.now())) {
    throw Error('Invalid native event timestamps');
  }
  const nativeTiming = {
    acknowledgedSubmitStartedAt: ack.at,
    nativeUserAt,
    nativeTurnStartAt: nativeStartAt,
    nativeWriteCallAt: nativeCallAt,
    nativeWriteResultAt,
    nativeTurnEndAt,
  };
  const stopReceiptClosed = events.some(event => event.closed === true);

  const source = readContainedFile(cwd, path, 4096);
  const writeText = writes[0].payload.args.text;
  if (typeof writeText !== 'string' || !source.equals(Buffer.from(writeText, 'utf8'))) {
    throw Error('Workspace file differs from the successful native write text');
  }
  if (!source.includes(Buffer.from(text))) throw Error('Workspace file is missing the requested text');
  const version = hash(source);
  const originDeviceId = readContainedFile(dataDir, join(dataDir, 'library-producer-id'), 160).toString('utf8');
  const outputSlot = hash(path);
  const registered = db.query<{id:number; registered:number; writer:string; stored:string; body:Uint8Array; recipe:string}, Array<string|number>>(`
    SELECT d.id, d.created_at_epoch registered, r.origin writer, o.stored_hash stored, b.content body, json_extract(o.manifest,'$.recipe') recipe
    FROM deliverables d JOIN library_output_details o ON o.deliverable_id=d.id
    JOIN library_source_refs r ON r.deliverable_id=d.id
    JOIN library_representations b ON b.sha256=o.stored_hash
    WHERE d.platform_source='kiro' AND d.content_session_id=? AND o.prompt_id=? AND o.request_revision=? AND o.request_hash=?
      AND d.title=? AND d.output_slot=? AND d.sha256=? AND d.asset_version=? AND d.occurred_at_epoch=?
      AND d.source_event_id=? AND o.producer=? AND o.signal=? AND length(b.content)<=65536 LIMIT 2`);
  const findCapture = (signal:'write'|'attachment', eventId:string, at:number) => {
    const sourceEventId = hash(JSON.stringify([submit.sessionId, null, eventId, submit.at]));
    const identity = libraryOutputIdentity({originDeviceId, platformSource:'kiro', contentSessionId:submit.sessionId},
      {sourceEventId, outputSlot, version});
    return registered.all(submit.sessionId, submit.id, submit.revision, requestHash, file, outputSlot, version, version, at,
      identity.sourceEventId, originDeviceId, signal);
  };
  let captureSignal:'write'|'attachment' = 'write';
  let nativeCaptureEventAt = nativeWriteResultAt;
  let matches = findCapture(captureSignal,callId,nativeCaptureEventAt);
  if (!matches.length) {
    // A terminal Stop registers the final answer's attachment when it offers the same path.
    // A later tool call invalidates a previous answer, just as it does in the native hook.
    const last = turn.slice(turn.indexOf(result)+1,turn.indexOf(end)).filter(row =>
      row.payload.type === 'tool_call' || (row.payload.type === 'assistant' && row.payload.operationType === 'Say')).at(-1);
    const answerAt = Date.parse(last?.timestamp);
    if (last?.payload.type === 'assistant' && last.payload.executionId === execution &&
        typeof last.id === 'string' && last.id && turn.filter(row=>row.id===last.id).length===1 &&
        nativeWriteResultAt <= answerAt && answerAt <= nativeTurnEndAt && typeof last.payload.content === 'string' &&
        offeredPaths(last.payload.content).some(offered=>resolve(cwd,offered)===path)) {
      captureSignal = 'attachment';
      nativeCaptureEventAt = answerAt;
      matches = findCapture(captureSignal,last.id,answerAt);
    }
  }
  if (matches.length !== 1) {
    throw Error('Missing exact request-bound native write and its viewing copy. ' + JSON.stringify({stopReceiptClosed, ...nativeTiming}));
  }
  const saved = matches[0];
  const copy = Buffer.from(saved.body);
  const content = await inspectDeliveryFile(copy, saved.recipe, { title:file, contentHash:version }, 'text file');
  if (hash(copy) !== saved.stored || !content?.text?.includes(text)) {
    throw Error('Stored viewing copy differs from the workspace file or lacks the requested text');
  }
  const items = requestedFiles(prompt);
  if (items.length !== 1 || items[0].name !== file) throw Error('Expected a request for this named file');
  const findings = inspectCriteria(items[0], undefined, content);
  if (!findings.length || findings.some(f => f.result !== 'met')) throw Error('Viewing copy does not meet every requested criterion');
  const expected = {request:{kind:'prompt' as const,device:saved.writer,row:String(submit.id)},requestHash,
    requestRevision:submit.revision,assetVersion:version,inspectedHash:saved.stored,
    deliveredToLibrary:captureSignal==='attachment' && items[0].library,findings};
  // verifyLiveDelivery publishes the inspection and its delivery fact in one batch.
  // The feed's display time is the native event time. The work-state row records
  // when the worker published its finding, independently of this manual byte check.
  const inspections = db.query<{at:number; entry:string}, Array<string|number>>(`
    SELECT e.created_at_epoch at, fact.key entry
    FROM library_source_refs r
    JOIN work_feed_candidates asset ON asset.kind='feed-asset' AND asset.key=r.asset_id AND asset.writer=r.origin
    JOIN work_state_entries e ON e.id=asset.source_id
    JOIN work_feed_candidates fact ON fact.writer=asset.writer AND fact.batch=asset.batch AND fact.kind='feed-entry' AND fact.revision='1'
    JOIN work_state_entries f ON f.id=fact.source_id
    WHERE r.deliverable_id=? AND f.fields ->> '$.payload' ->> '$.deliveryFacts[0].assetId'=r.asset_id
      AND f.fields ->> '$.payload' ->> '$.deliveryFacts[0].digest'=?
      AND e.fields ->> '$.payload' ->> '$.inspection'=? LIMIT 2`)
    .all(saved.id, inspectionDigest(expected), canonicalJson(expected));
  if (inspections.length !== 1) throw Error('Missing unique worker inspection of the request-bound viewing copy');
  const inspection = inspections[0];
  const verifiedAt = Date.now();
  const firstPossibleRegistrationAt = captureSignal === 'attachment' ? nativeTurnEndAt : nativeWriteResultAt;
  if (!Number.isSafeInteger(saved.registered) || saved.registered < firstPossibleRegistrationAt || saved.registered > verifiedAt) {
    throw Error('Worker registration time is outside the interval from available native evidence to verification');
  }
  if (!Number.isSafeInteger(inspection.at) || inspection.at < saved.registered || inspection.at > verifiedAt) {
    throw Error('Worker inspection time is outside the interval from registration to probe verification');
  }
  return {session:submit.sessionId, execution, callId, promptId:submit.id, deliverableId:saved.id, workerInspectionEntry:inspection.entry,
    requestHash, sourceSha256:version, captureSignal,
    viewingCopySha256:saved.stored, stopReceiptClosed,
    timing:{...nativeTiming, nativeCaptureEventAt, workerMetadataRegisteredAt:saved.registered, workerInspectionRecordedAt:inspection.at, verifiedAt}};
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] === '--help') {
    console.error('Usage: bun scripts/smoke-kiro-live.ts <worker-data-directory>');
    return process.argv[2] === '--help' ? 0 : 2;
  }
  const dataDir = realpathSync(process.argv[2]);
  const db = new Database(join(dataDir, 'claude-mem.db'), { readonly:true });
  try {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kiro-library-')));
    const id = randomUUID(), file = 'report.txt', text = 'Kiro acceptance ' + id;
    const prompt = kiroProbePrompt(file,text);
    console.error(`Open and trust this empty workspace in Kiro IDE: ${cwd}\nSubmit this public prompt in a fresh chat:\n${prompt}`);
    const terminal = createInterface({input:process.stdin, output:process.stderr});
    try { await terminal.question('After Kiro finishes this turn, press Enter to check it once.\n'); }
    finally { terminal.close(); }
    const evidence = await verifyKiroTurn(db, {dataDir,cwd,prompt,file,text});
    console.log(JSON.stringify(evidence, null, 2));
    return 0;
  } finally { db.close(); }
}

if (import.meta.main) process.exitCode = await main();

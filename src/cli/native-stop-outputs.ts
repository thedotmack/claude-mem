import { finalAnswerPaths } from '../shared/codex-deliverables-transcript.js';
import type { TranscriptFileActivity } from '../shared/deliverables-transcript.js';
import { isToolSkipped } from '../shared/is-tool-skipped.js';
import { finishTranscriptRequest, openTranscriptRequest, matchesStopPrompt, type NativeStopRequest } from './library-request.js';
import type { NormalizedHookInput } from './types.js';

import { atomRows, boundaryId, kiroRows, type SourceRow } from './native-stop-log.js';
import { containsPrivateMarker } from '../services/work-view/inspection-privacy.js';
import { stripMemoryTags } from '../utils/tag-stripping.js';

const emptyActivity = (): TranscriptFileActivity => ({promptSeen:true,privateTurn:false,writes:[],workStateWrites:[]});
interface StopEvidence {
  terminal: boolean;
  started: number;
  activity: TranscriptFileActivity;
}

// Complete private blocks are redacted first. A residual partial or
// case-varied delimiter makes the rest of an assistant answer ambiguous.
export function offeredPaths(text: string): string[] {
  const visible=stripMemoryTags(text);
  return containsPrivateMarker([visible]) ? [] : finalAnswerPaths(visible);
}

function kiroEvidence(input: NormalizedHookInput, request: NativeStopRequest, skipTools: string): StopEvidence | undefined {
  const {at}=request;
  const rows = kiroRows(input,at);
  if (!rows) return;
  const users = rows.filter(row => row.payload.type === 'user');
  const user = users.at(-1);
  const prompt = user?.payload.content;
  if (!user || !matchesStopPrompt(request,prompt)) return;
  if (request.boundary ? boundaryId(input,user)!==request.boundary :
      !(Date.parse(user.timestamp)>=at && users.filter(row=>Date.parse(row.timestamp)>=at).length===1)) return;
  const turn = rows.slice(rows.indexOf(user) + 1);
  const starts = turn.filter(row => row.payload.type === 'turn_start');
  const execution = starts[0]?.payload.executionId;
  if (starts.length !== 1 || typeof execution !== 'string' || !execution) return;
  const ends=turn.filter(row=>row.payload.type==='turn_end');
  const end=ends[0];
  const endTime = end ? Date.parse(end.timestamp) : Date.now();
  if (ends.length>1 || (end && (end.payload.executionId!==execution || end.payload.stopReason!=='end_turn' ||
      !(endTime >= at && endTime <= Date.now()) || turn.indexOf(end) < turn.indexOf(starts[0]) ||
      turn.slice(turn.indexOf(end) + 1).some(row => row.payload.executionId))) ||
      turn.some(row=>row.payload.executionId && row.payload.executionId!==execution)) return;
  const activity = emptyActivity();
  let answer: SourceRow | undefined;
  const calls = new Map<string, SourceRow>();
  const seenResults = new Set<string>();
  for (const row of turn.slice(turn.indexOf(starts[0])+1,end ? turn.indexOf(end) : turn.length)) {
    const p = row.payload;
    if (!['tool_call','tool_result','assistant'].includes(p.type)) continue;
    if (p.executionId !== execution || !(Date.parse(row.timestamp) > at) || Date.parse(row.timestamp) > endTime) return;
    if (!row.id || typeof row.id !== 'string') return;
    if (p.type === 'assistant') {
      if (p.operationType === 'Say') answer = row;
    } else if (p.type === 'tool_call') {
      answer = undefined;
      if (typeof p.toolCallId !== 'string' || !p.toolCallId || calls.has(p.toolCallId)) return;
      calls.set(p.toolCallId,p);
    } else {
      const call = calls.get(p.toolCallId);
      if (!call || seenResults.has(p.toolCallId)) return;
      seenResults.add(p.toolCallId);
      if (p.success !== true || !['fs_write','fsWrite','str_replace','strReplace'].includes(call.toolName)) continue;
      const name = ['fs_write','fsWrite'].includes(call.toolName) ? 'Write' : 'Edit';
      if (isToolSkipped(name,skipTools,call.toolName) || isToolSkipped(name==='Write'?'fs_write':'str_replace',skipTools) || typeof call.args?.path !== 'string') continue;
      activity.writes.push({path:call.args.path,toolName:name,toolUseId:p.toolCallId,occurredAtEpoch:Date.parse(row.timestamp)});
    }
  }
  if (end && answer && typeof answer.id === 'string' && typeof answer.payload.content === 'string') {
    for (const path of offeredPaths(answer.payload.content)) activity.writes.push({path,toolName:'final_answer',
      toolUseId:answer.id,occurredAtEpoch:Date.parse(answer.timestamp)});
  }
  return {terminal:!!end,started:at,activity};
}

function atomEvidence(input: NormalizedHookInput, request: NativeStopRequest, skipTools: string): StopEvidence | undefined {
  if (input.reason !== 'Stopped') return;
  const {at}=request;
  const rows=atomRows(input,at);
  if (!rows) return;
  const users=rows.filter(row=>row.event.kind==='user_message');
  const user=users.at(-1);
  if (!user || !matchesStopPrompt(request,user.event.text,true)) return;
  const turn=user.event.turn;
  const starts=rows.filter(row=>row.event.kind==='turn_start' && row.event.turn===turn);
  if (starts.length!==1 || starts[0].seq>=user.seq || !Number.isSafeInteger(turn) || !Number.isSafeInteger(user.seq)) return;
  if (request.boundary ? boundaryId(input,starts[0])!==request.boundary :
      !(Number.isSafeInteger(user.at) && user.at>=at && users.filter(row=>row.at>=at).length===1)) return;
  if (users.filter(row=>row.event.turn===turn).length!==1) return;
  const end=rows.at(-1);
  if (end?.event.kind!=='turn_end' || end.event.turn!==turn || end.event.stop!=='Stopped' || end.event.error ||
      !Number.isSafeInteger(end.at) || end.at<at || end.at>Date.now() || rows.filter(row=>row.event.kind==='turn_end' && row.event.turn===turn).length!==1) return;
  const activity = emptyActivity();
  let seq = user.seq;
  let answer: SourceRow | undefined;
  const calls = new Map<string, SourceRow>();
  const seenResults = new Set<string>();
  for (const row of rows.slice(rows.indexOf(user) + 1)) {
    const e = row.event;
    if (e.turn !== turn || !Number.isSafeInteger(row.seq) || row.seq <= seq ||
        ['turn_start','rewound','interrupted','messages_rewritten','injected','partial_reply'].includes(e.kind)) return;
    seq = row.seq;
    if (!['assistant_message','tool_started','tool_result_logged'].includes(e.kind)) continue;
    if (!Number.isSafeInteger(row.at) || row.at <= at || row.at > end.at) return;
    if (e.kind === 'assistant_message') {
      answer = e.tool_calls?.length ? undefined : row;
    } else if (e.kind === 'tool_started') {
      answer = undefined;
      if (typeof e.call?.id !== 'string' || !e.call.id || calls.has(e.call.id)) return;
      calls.set(e.call.id,e);
    } else {
      const start = calls.get(e.call_id);
      if (!start || start.round !== e.round || seenResults.has(e.call_id)) return;
      seenResults.add(e.call_id);
      if (e.is_error !== false || !['write_file','edit_file'].includes(start.call.name)) continue;
      const name = start.call.name === 'write_file' ? 'Write' : 'Edit';
      if (isToolSkipped(name,skipTools,start.call.name)) continue;
      const args = JSON.parse(start.call.arguments);
      if (typeof args?.file_path === 'string') activity.writes.push({path:args.file_path,toolName:name,
        toolUseId:e.call_id,occurredAtEpoch:row.at});
    }
  }
  if (answer && typeof answer.event.text === 'string') {
    for (const path of offeredPaths(answer.event.text)) activity.writes.push({path,toolName:'final_answer',
      toolUseId:String(answer.seq),occurredAtEpoch:answer.at});
  }
  return {terminal:true,started:at,activity};
}

/** The Stop triggers carry no trusted output path. Only a public submit
 * acknowledgement and its original session's last unambiguous turn can grant one. */
export function nativeStopOutputs(input: NormalizedHookInput, skipTools: string): (StopEvidence & {
  receipt: NonNullable<NormalizedHookInput['nativeStopReceipt']>;
}) | undefined {
  if (input.hookEventName !== 'Stop' || input.agentId || input.agentType) return;
  const request = openTranscriptRequest(input);
  if (!request) return;
  try {
    const evidence = input.platform === 'kiro' ? kiroEvidence(input,request,skipTools) : atomEvidence(input,request,skipTools);
    if (!evidence) return;
    const receipt = finishTranscriptRequest(input, request, evidence.terminal);
    if (receipt) return {...evidence, receipt};
  } catch { /* Unavailable, truncated or unrecognized native evidence grants nothing. */ }
}

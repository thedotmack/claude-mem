import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { WIRE_GATEWAY_DIR } from '../../src/shared/paths.js';
import { addWireGatewayRoute, readWireGatewayRoutesFile, setWireGatewayRouteFeature } from '../../src/services/wire-gateway/routes.js';
import { WireConversationLedger, conversationKeyOf } from '../../src/services/wire-gateway/ledger/conversation-ledger.js';
import { WireUsageLedger } from '../../src/services/wire-gateway/metrics/usage-ledger.js';
import { parseWireRequest } from '../../src/services/wire-gateway/ir/request-parsers.js';
import { startsUserTurn } from '../../src/services/wire-gateway/identity/turn-start.js';
import { TIMELINE_CLOSE_TAG, TIMELINE_OPEN_TAG, userWordsInMessage, userWordsInText } from '../../src/services/wire-gateway/identity/user-words.js';
import { decodeValue, getSpan } from '../../src/services/wire-gateway/json/scanner.js';
import { toolPairingProblem } from '../../src/services/wire-gateway/rewrite/tool-pairing.js';
import type { WireProtocol } from '../../src/services/wire-gateway/relay/protocols.js';
import {
  WireObservationLookup,
  fetchToolObservationsFromWorker,
  type WireToolObservation,
  type WireToolObservationQuery,
} from '../../src/services/wire-gateway/endless/observation-lookup.js';
import { TIMELINE_INTRO, timelineBlockTextsOf, timelineRowsBlockText } from '../../src/services/wire-gateway/endless/endless-mode-stage.js';
import { buildEndlessModeReport, formatEndlessModeReport, readEndlessModeReport } from '../../src/services/wire-gateway/endless/endless-report.js';
import { validateWireGatewayListenSettings } from '../../src/services/wire-gateway/config.js';
import { ENDLESS_TIMELINE_ROW_FORMATS, endlessTimelineRowFormatOf } from '../../src/shared/endless-timeline-row-format.js';
import { stripMemoryTags } from '../../src/utils/tag-stripping.js';
import { startFakeUpstream, type FakeUpstream } from './helpers/fake-upstream.js';
import { startWireGatewayForTest, type StartedWireGateway } from './helpers/start-wire-gateway.js';
import { expectMatchesGoldenFile } from './golden/golden-harness.js';

// Endless Mode v2, one growing timeline, through the real relay: per
// protocol, a conversation born under the gateway goes upstream as
// [timeline][live tail]. A finished turn folds into the timeline as rows
// (its prompt, its observations, its final reply); inside the current turn,
// covered tool calls fold as their observations land. Every growth leaves
// each byte before the timeline's end as it was, on every later request and
// after a restart.

const testRoot = join(WIRE_GATEWAY_DIR, 'endless-mode-test');
const routesFilePath = join(testRoot, 'routes.json');
const ledgerDirectory = join(testRoot, 'ledger');
const usageDirectory = join(testRoot, 'usage');
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const textOf = (bytes: Uint8Array) => decoder.decode(bytes);

/** How long a turn-start request waits for observations here: short, so the hanging-worker test stays quick. */
const CONTEXT_TIMEOUT_MS = 200;
const ENDLESS_SETTINGS = { CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE: 'true', CLAUDE_MEM_WIRE_GATEWAY_CONTEXT_TIMEOUT_MS: String(CONTEXT_TIMEOUT_MS) };

// ---------------------------------------------------------------------------
// The fake worker behind the observation lookup

type FetcherMode = 'table' | 'hang' | 'down';
let fetcherMode: FetcherMode = 'table';
/** tool_use_id → the observations of its batch. */
const observationsByToolUseId = new Map<string, WireToolObservation[]>();
const pendingLookups = new Set<Promise<unknown>>();
const askedRowFormats: string[] = [];
const askedQueries: WireToolObservationQuery[] = [];
/** When set, every tool use asked about has these observations (for ids the test cannot know, such as Gemini's derived ones). */
let observationsForEveryToolUse: WireToolObservation[] | null = null;

async function fakeFetchToolObservations(query: WireToolObservationQuery): Promise<Map<string, WireToolObservation[]>> {
  askedRowFormats.push(query.rowFormat);
  askedQueries.push(query);
  if (fetcherMode === 'hang') return new Promise(() => undefined);
  if (fetcherMode === 'down') throw new Error('connect ECONNREFUSED');
  const found = new Map<string, WireToolObservation[]>();
  for (const toolUseId of query.toolUseIds) {
    const observations = observationsForEveryToolUse ?? observationsByToolUseId.get(toolUseId);
    if (observations) found.set(toolUseId, observations.map(observation => ({ ...observation, row: `${observation.row}${query.rowFormat === 'timeline' ? '' : ` [${query.rowFormat}]`}` })));
  }
  return found;
}

function trackedFetcher(query: WireToolObservationQuery): Promise<Map<string, WireToolObservation[]>> {
  const pending = fakeFetchToolObservations(query);
  if (fetcherMode !== 'hang') {
    pendingLookups.add(pending);
    pending.finally(() => pendingLookups.delete(pending)).catch(() => undefined);
  }
  return pending;
}

/** Let the background lookups the last request asked for finish. */
async function settleLookups(): Promise<void> {
  await Promise.allSettled([...pendingLookups]);
  await new Promise(resolve => setTimeout(resolve, 5));
}

/** An observation as the worker answers it; the title has markup, quotes and non-ASCII, kept as they are. */
function observationFor(observationId: number): WireToolObservation {
  return { observationId, row: `#${observationId} 3:04p 🔵 File ${observationId} read <b> & "q" é` };
}
const rowOf = (observationId: number) => observationFor(observationId).row;
const observe = (callId: string, ...observationIds: number[]) => observationsByToolUseId.set(callId, observationIds.map(observationFor));

// ---------------------------------------------------------------------------
// Conversations in each protocol

interface Call {
  id: string;
  resultText?: string;
}

interface ProtocolCase {
  protocol: WireProtocol;
  routeId: string;
  agentId: string;
  path: string;
  /** The array each item below is an element of. */
  turnsKey: string;
  user(text: string): unknown[];
  /** One model message making these calls at once; with `reasoning`, it carries thinking / sealed reasoning / a signature. */
  calls(calls: Call[], reasoning: boolean): unknown[];
  results(calls: Call[]): unknown[];
  final(text: string, reasoning: boolean): unknown[];
  body(items: unknown[]): string;
}

const resultTextOf = (call: Call) => call.resultText ?? `contents of ${call.id} <x>\n${'lorem ipsum '.repeat(20)}`;

const protocolCases: ProtocolCase[] = [
  {
    protocol: 'anthropic', routeId: 'endless-anthropic', agentId: 'claude-code', path: '/v1/messages', turnsKey: 'messages',
    user: text => [{ role: 'user', content: text }],
    calls: (calls, reasoning) => [{ role: 'assistant', content: [
      ...(reasoning ? [{ type: 'thinking', thinking: `thinking before ${calls[0].id}`, signature: `sig-${calls[0].id}` }] : []),
      ...calls.map(call => ({ type: 'tool_use', id: call.id, name: 'read_file', input: { path: `/repo/${call.id}` } })),
    ] }],
    results: calls => [{ role: 'user', content: calls.map(call => ({ type: 'tool_result', tool_use_id: call.id, content: resultTextOf(call) })) }],
    final: (text, reasoning) => [{ role: 'assistant', content: [
      ...(reasoning ? [{ type: 'thinking', thinking: `wrapping up: ${text}`, signature: `sig-final-${text}` }] : []),
      { type: 'text', text },
    ] }],
    body: items => JSON.stringify({ model: 'claude-x', max_tokens: 8192, system: [{ type: 'text', text: 'You are careful.' }], messages: items }),
  },
  {
    protocol: 'openai-chat', routeId: 'endless-chat', agentId: 'opencode', path: '/v1/chat/completions', turnsKey: 'messages',
    user: text => [{ role: 'user', content: text }],
    calls: (calls, reasoning) => [{
      role: 'assistant', content: null,
      ...(reasoning ? { reasoning_content: `thinking before ${calls[0].id}` } : {}),
      tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `/repo/${call.id}` }) } })),
    }],
    results: calls => calls.map(call => ({ role: 'tool', tool_call_id: call.id, content: resultTextOf(call) })),
    final: (text, reasoning) => [{ role: 'assistant', content: text, ...(reasoning ? { reasoning_content: `wrapping up: ${text}` } : {}) }],
    body: items => JSON.stringify({ model: 'gpt-x', messages: [{ role: 'system', content: 'You are careful.' }, ...items] }),
  },
  {
    protocol: 'openai-responses', routeId: 'endless-responses', agentId: 'codex', path: '/v1/responses', turnsKey: 'input',
    user: text => [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
    calls: (calls, reasoning) => [
      ...(reasoning ? [{ type: 'reasoning', id: `rs_${calls[0].id}`, summary: [], encrypted_content: `enc-${calls[0].id}` }] : []),
      ...calls.map(call => ({ type: 'function_call', call_id: call.id, name: 'read_file', arguments: JSON.stringify({ path: `/repo/${call.id}` }) })),
    ],
    results: calls => calls.map(call => ({ type: 'function_call_output', call_id: call.id, output: resultTextOf(call) })),
    final: (text, reasoning) => [
      ...(reasoning ? [{ type: 'reasoning', id: `rs_final_${text.length}`, summary: [], encrypted_content: `enc-final-${text}` }] : []),
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    ],
    body: items => JSON.stringify({ model: 'gpt-x', instructions: 'You are careful.', input: items }),
  },
  {
    protocol: 'gemini', routeId: 'endless-gemini', agentId: 'gemini-cli', path: '/v1beta/models/gemini-x:generateContent', turnsKey: 'contents',
    user: text => [{ role: 'user', parts: [{ text }] }],
    calls: (calls, reasoning) => [{ role: 'model', parts: calls.map((call, index) => ({
      functionCall: { id: call.id, name: 'read_file', args: { path: `/repo/${call.id}` } },
      ...(reasoning && index === 0 ? { thoughtSignature: `ts-${call.id}` } : {}),
    })) }],
    results: calls => [{ role: 'user', parts: calls.map(call => ({ functionResponse: { id: call.id, name: 'read_file', response: { output: resultTextOf(call) } } })) }],
    final: (text, reasoning) => [{ role: 'model', parts: [{ text, ...(reasoning ? { thoughtSignature: `ts-final-${text}` } : {}) }] }],
    body: items => JSON.stringify({ contents: items }),
  },
];
const anthropicCase = protocolCases[0];

/** A conversation built item by item, and each request's body. */
class Conversation {
  readonly items: unknown[] = [];
  constructor(readonly protocolCase: ProtocolCase) {}

  add(items: unknown[]): this {
    this.items.push(...items);
    return this;
  }

  body(): string {
    return this.protocolCase.body(this.items);
  }
}

// ---------------------------------------------------------------------------
// The gateway

let upstream: FakeUpstream;
let gateway: StartedWireGateway;
let observationLookup: WireObservationLookup;

async function startGateway(): Promise<void> {
  observationLookup = new WireObservationLookup({ fetchToolObservations: trackedFetcher, missBackoffBaseMs: 0 });
  gateway = await startWireGatewayForTest({
    routesFilePath,
    routesReloadCheckIntervalMs: 0,
    rewriteSettings: ENDLESS_SETTINGS,
    observationLookup,
    conversationLedger: new WireConversationLedger({ directory: ledgerDirectory }),
    capture: { usageLedger: new WireUsageLedger({ directory: usageDirectory }) },
  });
}

beforeAll(async () => {
  rmSync(testRoot, { recursive: true, force: true });
  upstream = await startFakeUpstream({ kind: 'json', body: { ok: true } });
  for (const protocolCase of protocolCases) {
    addWireGatewayRoute({ routeId: protocolCase.routeId, agentId: protocolCase.agentId, upstreamBaseUrl: upstream.url, captureSource: 'native' }, routesFilePath);
  }
  addWireGatewayRoute({ routeId: 'endless-off', agentId: 'claude-code', upstreamBaseUrl: upstream.url, captureSource: 'native', features: { endlessMode: false } }, routesFilePath);
  addWireGatewayRoute({ routeId: 'endless-kill', agentId: 'claude-code', upstreamBaseUrl: upstream.url, captureSource: 'native' }, routesFilePath);
  await startGateway();
});

afterAll(async () => {
  await gateway?.stop();
  await upstream?.stop();
  rmSync(testRoot, { recursive: true, force: true });
});

let sessionCounter = 0;
const nextSession = (tag: string) => `endless-${tag}-${++sessionCounter}`;

/** Sends `body` and returns what the vendor got. */
async function send(protocolCase: ProtocolCase, body: string, session: string, routeId = protocolCase.routeId, to: StartedWireGateway = gateway): Promise<string> {
  const before = upstream.requests.length;
  const response = await fetch(`${to.baseUrl}/r/${routeId}${protocolCase.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': 'test-key', 'x-claude-mem-session': session },
    body,
  });
  await response.arrayBuffer();
  expect(response.status).toBe(200);
  expect(upstream.requests.length).toBe(before + 1);
  return textOf(upstream.requests.at(-1)!.body);
}

/** Sends `body`, then lets the lookups it asked for finish. */
async function sendAndSettle(protocolCase: ProtocolCase, body: string, session: string, routeId?: string, to?: StartedWireGateway): Promise<string> {
  const sent = await send(protocolCase, body, session, routeId, to);
  await settleLookups();
  return sent;
}

function ledgerEntriesOf(agentId: string, session: string): Array<Record<string, unknown>> {
  const filePath = join(ledgerDirectory, `${conversationKeyOf({ agentId, sessionId: session })}.jsonl`);
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Record<string, unknown>);
}
const foldsOf = (agentId: string, session: string) => ledgerEntriesOf(agentId, session).filter(entry => entry.type === 'timelineFold');

/** The JSON of the timeline's closing part, as each protocol writes it. */
function closingPartJsonOf(protocol: WireProtocol): string {
  const encoded = JSON.stringify(TIMELINE_CLOSE_TAG);
  if (protocol === 'gemini') return `{"text":${encoded}}`;
  if (protocol === 'openai-responses') return `{"type":"input_text","text":${encoded}}`;
  return `{"type":"text","text":${encoded}}`;
}

/** Breakpoint markers taken out: Anthropic's cache does not count them in the prefix, and the timeline's moves to its new last block. */
const withoutMarkers = (body: string) => body.replace(/,"cache_control":\{[^}]*\}/g, '');

/** The bytes of a sent body up to the end of its timeline's last rows block (markers out): what every later request must start with. */
function throughTimelineEnd(protocol: WireProtocol, body: string): string {
  const unmarked = withoutMarkers(body);
  const closingAt = unmarked.indexOf(`,${closingPartJsonOf(protocol)}`);
  expect(closingAt).toBeGreaterThan(0);
  return unmarked.slice(0, closingAt);
}

function expectGrowsOnlyAfterTimelineEnd(protocol: WireProtocol, earlier: string, later: string): void {
  expect(withoutMarkers(later).startsWith(throughTimelineEnd(protocol, earlier))).toBe(true);
}

/** The conversation as the vendor got it: each element's JSON. */
function conversationOf(protocolCase: ProtocolCase, sent: string): unknown[] {
  const bytes = encoder.encode(sent);
  return decodeValue(bytes, getSpan(bytes, [protocolCase.turnsKey])!) as unknown[];
}

/** The timeline's text blocks as sent (closing one included). */
function timelineBlocksOf(protocolCase: ProtocolCase, sent: string): string[] {
  // Chat bodies here open with a system message: the timeline follows it.
  const first = conversationOf(protocolCase, sent)[protocolCase.protocol === 'openai-chat' ? 1 : 0] as Record<string, unknown>;
  const parts = (protocolCase.protocol === 'gemini' ? first.parts : first.content) as Array<{ text: string }>;
  const closingIndex = parts.findIndex(part => part.text === TIMELINE_CLOSE_TAG);
  expect(closingIndex).toBeGreaterThan(0);
  return parts.slice(0, closingIndex + 1).map(part => part.text);
}

const blockOfRows = (...rows: string[]) => timelineRowsBlockText(rows);

function expectPairsWhole(protocolCase: ProtocolCase, original: string, rewritten: string): void {
  const parse = (body: string) => parseWireRequest(protocolCase.protocol, encoder.encode(body), protocolCase.path);
  const originalRequest = parse(original);
  const rewrittenRequest = parse(rewritten);
  expect(toolPairingProblem(originalRequest, rewrittenRequest)).toBeNull();
  expect(rewrittenRequest.system).toEqual(originalRequest.system);
  expect(rewrittenRequest.tools).toEqual(originalRequest.tools);
}

/** What the vendor gets after the timeline: the original items from `fromIndex` on (Gemini: the first user content's parts follow the timeline's). */
function expectTailIs(protocolCase: ProtocolCase, sent: string, originalItems: unknown[]): void {
  const sentItems = conversationOf(protocolCase, sent);
  const leading = protocolCase.protocol === 'openai-chat' ? 1 : 0;
  // Chat bodies here open with a system message (leading context): it stays in front of the timeline.
  expect(sentItems.slice(0, leading)).toEqual((JSON.parse(protocolCase.body([])) as Record<string, unknown[]>)[protocolCase.turnsKey].slice(0, leading));
  const afterTimeline = sentItems.slice(leading + 1);
  if (protocolCase.protocol === 'gemini' && (originalItems[0] as { role?: string } | undefined)?.role === 'user') {
    const merged = sentItems[leading] as { parts: unknown[] };
    const userParts = (originalItems[0] as { parts: unknown[] }).parts;
    expect(merged.parts.slice(-userParts.length)).toEqual(userParts);
    expect(afterTimeline).toEqual(originalItems.slice(1));
    return;
  }
  expect(afterTimeline).toEqual(originalItems);
}

// ---------------------------------------------------------------------------

describe('Endless Mode: one growing timeline, per protocol', () => {
  for (const protocolCase of protocolCases) {
    it(`${protocolCase.protocol}: across several turns, each finished turn folds into the timeline as its prompt, observations and reply; the tail is the current turn`, async () => {
      fetcherMode = 'table';
      const tag = `layout-${protocolCase.protocol}`;
      const session = nextSession(tag);
      const callA = { id: `call_${tag}_a` };
      const callB = { id: `call_${tag}_b` };
      const callC = { id: `call_${tag}_c` };
      observe(callA.id, 101);
      observe(callB.id, 102);
      observe(callC.id, 103);
      const conversation = new Conversation(protocolCase).add(protocolCase.user(`${tag}: read two files`));
      const requests: string[] = [conversation.body()];
      conversation.add(protocolCase.calls([callA], true)).add(protocolCase.results([callA]));
      requests.push(conversation.body());
      conversation.add(protocolCase.calls([callB], true)).add(protocolCase.results([callB]));
      requests.push(conversation.body());
      const turn2Start = conversation.items.length + protocolCase.final('read both', true).length;
      conversation.add(protocolCase.final('read both', true)).add(protocolCase.user(`${tag}: now another`));
      requests.push(conversation.body());
      conversation.add(protocolCase.calls([callC], true)).add(protocolCase.results([callC]));
      requests.push(conversation.body());
      const turn3Start = conversation.items.length + protocolCase.final('read it', true).length;
      conversation.add(protocolCase.final('read it', true)).add(protocolCase.user(`${tag}: and finally`));
      requests.push(conversation.body());

      const sent: string[] = [];
      for (const body of requests) sent.push(await sendAndSettle(protocolCase, body, session));

      // From the first request: the timeline first (intro only: no memory injection here), then the turn as it came.
      expect(timelineBlocksOf(protocolCase, sent[0])).toEqual([...timelineBlockTextsOf(null, []), TIMELINE_CLOSE_TAG]);
      expect(timelineBlocksOf(protocolCase, sent[0])[0]).toBe(`${TIMELINE_OPEN_TAG}\n${TIMELINE_INTRO}`);
      // Mid-turn with reasoning: nothing folds, the tail is the whole turn.
      for (const index of [0, 1, 2]) {
        expectTailIs(protocolCase, sent[index], (JSON.parse(requests[index]) as Record<string, unknown[]>)[protocolCase.turnsKey].slice(protocolCase.protocol === 'openai-chat' ? 1 : 0));
      }

      // Turn 2's start folds turn 1 whole: prompt, both observations, reply. The tail is turn 2's prompt alone.
      expect(timelineBlocksOf(protocolCase, sent[3])).toEqual([
        ...timelineBlockTextsOf(null, [[`U: ${tag}: read two files`, rowOf(101), rowOf(102), 'A: read both']]), TIMELINE_CLOSE_TAG,
      ]);
      expectTailIs(protocolCase, sent[3], conversation.items.slice(turn2Start, turn2Start + protocolCase.user('x').length));
      for (const call of [callA, callB]) expect(sent[3]).not.toContain(call.id);
      expectMatchesGoldenFile(`endless-timeline-${protocolCase.protocol}`, encoder.encode(sent[3]));
      // Each growth leaves every byte through the timeline's end as it was.
      for (let index = 1; index < sent.length; index++) expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, sent[index - 1], sent[index]);

      // Turn 3's start folds turn 2: one more block, appended.
      expect(timelineBlocksOf(protocolCase, sent[5])).toEqual([
        ...timelineBlockTextsOf(null, [[`U: ${tag}: read two files`, rowOf(101), rowOf(102), 'A: read both'], [`U: ${tag}: now another`, rowOf(103), 'A: read it']]),
        TIMELINE_CLOSE_TAG,
      ]);
      expectTailIs(protocolCase, sent[5], conversation.items.slice(turn3Start));
      expect(sent[5]).not.toContain(callC.id);
      expectPairsWhole(protocolCase, requests[5], sent[5]);
      if (protocolCase.protocol === 'anthropic') expect(sent[5]).not.toContain('"type":"thinking"');
      // Sealed reasoning of the current turn is the agent's, untouched (mid-turn 4 kept turn 2's own).
      if (protocolCase.protocol === 'openai-responses') expect(sent[4]).toContain(`"encrypted_content":"enc-${callC.id}"`);
      if (protocolCase.protocol === 'gemini') expect(sent[4]).toContain(`"thoughtSignature":"ts-${callC.id}"`);

      const entries = ledgerEntriesOf(protocolCase.agentId, session);
      expect(foldsOf(protocolCase.agentId, session).map(fold => [fold.sequence, fold.throughTurnOrdinal, fold.throughCallId, fold.observationIds]))
        .toEqual([[0, 0, null, []], [1, 1, null, [101, 102]], [2, 2, null, [103]]]);
      if (protocolCase.protocol === 'anthropic') {
        // Recorded before the fold that needs it.
        const cutAt = entries.findIndex(entry => entry.type === 'thinkingCut' && entry.untilTurnOrdinal === 2);
        expect(cutAt).toBeGreaterThan(0);
        expect(cutAt).toBeLessThan(entries.findIndex(entry => entry.type === 'timelineFold' && entry.sequence === 1));
      }

      // A restart with an empty observation cache puts back the same bytes from the ledger.
      await gateway.stop();
      fetcherMode = 'down';
      await startGateway();
      expect(await send(protocolCase, requests[5], session)).toBe(sent[5]);
      expect(await send(protocolCase, requests[4], session)).toBe(sent[4]);
      fetcherMode = 'table';
    });

    it(`${protocolCase.protocol}: with reasoning off, the timeline eats into the current turn as observations land, never its latest call`, async () => {
      fetcherMode = 'table';
      const tag = `mid-turn-${protocolCase.protocol}`;
      const session = nextSession(tag);
      const callA = { id: `call_${tag}_a` };
      const callB = { id: `call_${tag}_b` };
      const callC = { id: `call_${tag}_c` };
      observe(callA.id, 201);
      observe(callB.id, 202);
      const prompt = protocolCase.user(`${tag}: keep going`);
      const conversation = new Conversation(protocolCase).add(prompt);
      const sent = [await sendAndSettle(protocolCase, conversation.body(), session)];
      conversation.add(protocolCase.calls([callA], false)).add(protocolCase.results([callA]));
      // a's observation is asked for only now, so this request goes with the timeline as it was.
      sent.push(await sendAndSettle(protocolCase, conversation.body(), session));
      expect(sent[1]).toContain(callA.id);
      const callBItems = [...protocolCase.calls([callB], false), ...protocolCase.results([callB])];
      conversation.add(callBItems);
      // b is the in-flight loop's latest call: a folds (the prompt row first, the prompt itself stays raw), b stays.
      sent.push(await sendAndSettle(protocolCase, conversation.body(), session));
      expect(timelineBlocksOf(protocolCase, sent[2]).slice(1, -1)).toEqual([blockOfRows(`U: ${tag}: keep going`, rowOf(201))]);
      expectTailIs(protocolCase, sent[2], [...prompt, ...callBItems]);
      expectPairsWhole(protocolCase, conversation.body(), sent[2]);

      // The next step of the loop: b is no longer the latest, so it folds too, its row appended as a block of its own.
      const callCItems = [...protocolCase.calls([callC], false), ...protocolCase.results([callC])];
      conversation.add(callCItems);
      sent.push(await sendAndSettle(protocolCase, conversation.body(), session));
      expect(timelineBlocksOf(protocolCase, sent[3]).slice(1, -1)).toEqual([blockOfRows(`U: ${tag}: keep going`, rowOf(201)), blockOfRows(rowOf(202))]);
      expectTailIs(protocolCase, sent[3], [...prompt, ...callCItems]);
      expectPairsWhole(protocolCase, conversation.body(), sent[3]);
      for (let index = 1; index < sent.length; index++) expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, sent[index - 1], sent[index]);
      expect(foldsOf(protocolCase.agentId, session).map(fold => [fold.throughTurnOrdinal, fold.throughCallId, fold.observationIds]))
        .toEqual([[0, null, []], [1, callA.id, [201]], [1, callB.id, [202]]]);

      // The turn ends: the next turn start folds the rest of it (c had no observation, but nothing after it is
      // covered either, so it stays), and the same request again gives the same bytes.
      expect(await send(protocolCase, conversation.body(), session)).toBe(sent[3]);
    });

    it(`${protocolCase.protocol}: the in-flight loop is never folded, even sent twice with its latest call's observation cached`, async () => {
      fetcherMode = 'table';
      const tag = `in-flight-${protocolCase.protocol}`;
      const session = nextSession(tag);
      const call = { id: `call_${tag}` };
      observe(call.id, 251);
      const conversation = new Conversation(protocolCase).add(protocolCase.user(`${tag}: go`));
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.calls([call], false)).add(protocolCase.results([call]));
      const first = await sendAndSettle(protocolCase, conversation.body(), session);
      // The observation is cached now; the same request (a retry) is still the loop the model is in.
      expect(await send(protocolCase, conversation.body(), session)).toBe(first);
      expect(first).toContain(call.id);
      expect(foldsOf(protocolCase.agentId, session)).toHaveLength(1);
    });

    it(`${protocolCase.protocol}: calls the observer skipped fold with the next covered call; a partly covered parallel-call message waits; every observation of a batch is a row`, async () => {
      fetcherMode = 'table';
      const tag = `coverage-${protocolCase.protocol}`;
      const session = nextSession(tag);
      const skipped = { id: `call_${tag}_skipped` };
      const covered = { id: `call_${tag}_covered` };
      const parallelA = { id: `call_${tag}_pa` };
      const parallelB = { id: `call_${tag}_pb` };
      // The covered call's batch stored two observations: both are rows.
      observe(covered.id, 301, 304);
      observe(parallelA.id, 302);
      const prompt = protocolCase.user(`${tag}: do it all`);
      const conversation = new Conversation(protocolCase).add(prompt);
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation
        .add(protocolCase.calls([skipped], true)).add(protocolCase.results([skipped]))
        .add(protocolCase.calls([covered], true)).add(protocolCase.results([covered]));
      const parallelItems = [...protocolCase.calls([parallelA, parallelB], true), ...protocolCase.results([parallelA, parallelB])];
      conversation.add(parallelItems);
      await sendAndSettle(protocolCase, conversation.body(), session);
      const reply = protocolCase.final('all done', true);
      const nextPrompt = protocolCase.user(`${tag}: next`);
      conversation.add(reply).add(nextPrompt);
      const turn2 = await sendAndSettle(protocolCase, conversation.body(), session);
      // Turn 1 folds through the covered call; its prompt, the parallel message (b has no observation) and the rest stay
      // (Anthropic: with their thinking cut, as every turn start cuts the thinking before it).
      expect(timelineBlocksOf(protocolCase, turn2).slice(1, -1)).toEqual([blockOfRows(`U: ${tag}: do it all`, rowOf(301), rowOf(304))]);
      const thinkingCut = (items: unknown[]) => protocolCase.protocol !== 'anthropic' ? items : items.map(item => {
        const message = item as { role: string; content: unknown };
        return Array.isArray(message.content) ? { ...message, content: message.content.filter((block: { type: string }) => block.type !== 'thinking') } : item;
      });
      expectTailIs(protocolCase, turn2, [...prompt, ...thinkingCut([...parallelItems, ...reply]), ...nextPrompt]);
      expectPairsWhole(protocolCase, conversation.body(), turn2);

      // b's observation arrives; the next turn start folds the rest of turn 1 and turn 2.
      observe(parallelB.id, 303);
      conversation.add(protocolCase.final('ok', true)).add(protocolCase.user(`${tag}: and more`));
      await sendAndSettle(protocolCase, conversation.body(), session);
      const turn3 = await send(protocolCase, conversation.body(), session);
      expect(timelineBlocksOf(protocolCase, turn3).slice(1, -1)).toEqual([
        blockOfRows(`U: ${tag}: do it all`, rowOf(301), rowOf(304)),
        blockOfRows(rowOf(302), rowOf(303), 'A: all done', `U: ${tag}: next`, 'A: ok'),
      ]);
      expectTailIs(protocolCase, turn3, protocolCase.user(`${tag}: and more`));
      expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, turn2, turn3);
    });
  }

  it('anthropic: thinking is cut only on a request that folds; a refused fold leaves earlier turns as the agent sent them', async () => {
    fetcherMode = 'table';
    const tag = 'thinking-cut';
    const session = nextSession(tag);
    const callA = { id: `call_${tag}_a` };
    const callB = { id: `call_${tag}_b` };
    const callC = { id: `call_${tag}_c` };
    // a never gets an observation, and nothing after it is covered until b: turn 1 cannot fold.
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation.add(anthropicCase.calls([callA], true)).add(anthropicCase.results([callA]))
      .add(anthropicCase.final('first', true)).add(anthropicCase.user(`${tag}: two`));
    const turn2 = await sendAndSettle(anthropicCase, conversation.body(), session);
    // No fold, so no cut: turn 1 goes byte for byte as the agent sent it, thinking included, after the timeline.
    expect(turn2).toContain(callA.id);
    expect((turn2.match(/"type":"thinking"/g) ?? []).length).toBe(2);
    expectTailIs(anthropicCase, turn2, conversation.items);
    expect(ledgerEntriesOf(anthropicCase.agentId, session).filter(entry => entry.type === 'thinkingCut')).toEqual([]);
    conversation.add(anthropicCase.calls([callC], true)).add(anthropicCase.results([callC]));
    const loop = await send(anthropicCase, conversation.body(), session);
    expect(loop).toContain(`"signature":"sig-call_${tag}_c"`);
    expectGrowsOnlyAfterTimelineEnd('anthropic', turn2, loop);
    // b's observation covers a too: turn 3's start folds turns 1 and 2, and only then is the leading thinking cut.
    observe(callB.id, 401);
    conversation.add(anthropicCase.calls([callB], true)).add(anthropicCase.results([callB])).add(anthropicCase.final('second', true)).add(anthropicCase.user(`${tag}: three`));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    const turn3 = await send(anthropicCase, conversation.body(), session);
    expect(turn3).not.toContain(callA.id);
    expect(turn3).not.toContain('"type":"thinking"');
    expect(timelineBlocksOf(anthropicCase, turn3).at(-2)).toBe(blockOfRows(`U: ${tag}: one`, 'A: first', `U: ${tag}: two`, rowOf(401), 'A: second'));
    const entries = ledgerEntriesOf(anthropicCase.agentId, session);
    expect(entries.filter(entry => entry.type === 'thinkingCut')).toEqual([{ type: 'thinkingCut', untilTurnOrdinal: 3 }]);
    expect(entries.findIndex(entry => entry.type === 'thinkingCut')).toBeLessThan(entries.findIndex(entry => entry.type === 'timelineFold' && entry.sequence === 1));
  });

  it('anthropic: Claude Code\'s text beside a tool result starts no turn, so the call and its result fold together and the in-flight thinking stays', async () => {
    fetcherMode = 'table';
    const tag = 'tool-loaded';
    const session = nextSession(tag);
    const search = { id: `call_${tag}_search` };
    const read = { id: `call_${tag}_read` };
    observe(search.id, 451);
    observe(read.id, 452);
    // ToolSearch's result comes back with Claude Code's "Tool loaded." beside it (backtest shape).
    const searchResult = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: search.id, content: [{ type: 'text', text: 'Found 1 tool' }] }, { type: 'text', text: 'Tool loaded.' }] }];
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: find the tool, then read`));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation.add(anthropicCase.calls([search], true)).add(searchResult);
    // The in-flight loop: its thinking is never touched (a false turn start used to cut it here).
    const inFlight = await sendAndSettle(anthropicCase, conversation.body(), session);
    expect(inFlight).toContain(`"signature":"sig-${search.id}"`);
    expect(ledgerEntriesOf(anthropicCase.agentId, session).filter(entry => entry.type === 'thinkingCut')).toEqual([]);
    conversation.add(anthropicCase.calls([read], true)).add(anthropicCase.results([read])).add(anthropicCase.final('read it', true)).add(anthropicCase.user(`${tag}: next`));
    const turn2 = await send(anthropicCase, conversation.body(), session);
    expect(timelineBlocksOf(anthropicCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: find the tool, then read`, rowOf(451), rowOf(452), 'A: read it'));
    expectTailIs(anthropicCase, turn2, anthropicCase.user(`${tag}: next`));
    expectPairsWhole(anthropicCase, conversation.body(), turn2);
  });

  it('openai-responses: a context item (a developer note sent again before a prompt, a web search) stays in the tail; the fold goes on around it', async () => {
    fetcherMode = 'table';
    const responsesCase = protocolCases[2];
    const tag = 'context-item';
    const session = nextSession(tag);
    const a = { id: `call_${tag}_a` };
    const b = { id: `call_${tag}_b` };
    observe(a.id, 281);
    observe(b.id, 282);
    const webSearch = { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'kept query' } };
    // Codex sends its developer instructions again before some prompts (seen live, codex-cli 0.163.0).
    const developerNote = { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<skills_instructions>kept note</skills_instructions>' }] };
    const conversation = new Conversation(responsesCase).add(responsesCase.user(`${tag}: look it up`));
    await sendAndSettle(responsesCase, conversation.body(), session);
    conversation.add(responsesCase.calls([a], true)).add(responsesCase.results([a])).add([webSearch])
      .add(responsesCase.calls([b], true)).add(responsesCase.results([b]));
    await sendAndSettle(responsesCase, conversation.body(), session);
    const prompt2 = responsesCase.user(`${tag}: thanks`);
    conversation.add(responsesCase.final('found', true)).add([developerNote]).add(prompt2);
    const turn2 = await send(responsesCase, conversation.body(), session);
    expect(timelineBlocksOf(responsesCase, turn2).slice(1, -1)).toEqual([blockOfRows(`U: ${tag}: look it up`, rowOf(281), rowOf(282), 'A: found')]);
    expectTailIs(responsesCase, turn2, [webSearch, developerNote, ...prompt2]);
    for (const call of [a, b]) expect(turn2).not.toContain(call.id);
    // (The developer note now comes before any reply in the request, so the IR reads it as instructions; the vendor gets the item as the agent wrote it.)
    const parse = (body: string) => parseWireRequest('openai-responses', encoder.encode(body), responsesCase.path);
    expect(toolPairingProblem(parse(conversation.body()), parse(turn2))).toBeNull();
    // The next turn folds turn 2 too; the kept items stay, in order, after the timeline.
    conversation.add(responsesCase.final('welcome', true)).add(responsesCase.user(`${tag}: bye`));
    const turn3 = await send(responsesCase, conversation.body(), session);
    expectGrowsOnlyAfterTimelineEnd('openai-responses', turn2, turn3);
    expectTailIs(responsesCase, turn3, [webSearch, developerNote, ...responsesCase.user(`${tag}: bye`)]);
  });

  it('openai-responses: a Codex code-mode script call folds on the observations of what its script did, looked up by when it ran', async () => {
    fetcherMode = 'table';
    const codexCase = protocolCases.find(protocolCase => protocolCase.protocol === 'openai-responses')!;
    const session = nextSession('code-mode');
    const conversation = new Conversation(codexCase).add(codexCase.user('fix the parser'));
    const beforeFirst = Date.now();
    await sendAndSettle(codexCase, conversation.body(), session);
    conversation.add([
      { type: 'custom_tool_call', call_id: 'call_script_1', name: 'exec', input: 'await tools.exec_command({cmd:"cat parser.ts"})' },
      { type: 'custom_tool_call_output', call_id: 'call_script_1', output: 'the whole parser '.repeat(50) },
    ]);
    askedQueries.length = 0;
    observe('call_script_1', 901);
    await sendAndSettle(codexCase, conversation.body(), session);
    const window = askedQueries.at(-1)!.scriptCallWindows!.get('call_script_1')!;
    expect(window.fromEpochMs).toBeGreaterThanOrEqual(beforeFirst);
    expect(window.untilEpochMs).toBeGreaterThanOrEqual(window.fromEpochMs);

    conversation.add(codexCase.final('Fixed.', false)).add(codexCase.user('now add a test'));
    const sent = await sendAndSettle(codexCase, conversation.body(), session);
    // The window stays as first seen, however often the call is sent again.
    expect(askedQueries.every(query => query.toolUseIds.every(id => id !== 'call_script_1' || query.scriptCallWindows!.get(id)!.untilEpochMs === window.untilEpochMs))).toBe(true);
    expect(timelineBlocksOf(codexCase, sent).join('\n')).toContain(rowOf(901));
    expect(sent).not.toContain('the whole parser');
    expectTailIs(codexCase, sent, codexCase.user('now add a test'));
  });

  it('anthropic: a turn with no tool folds whole at the next turn start, its thinking with it', async () => {
    fetcherMode = 'table';
    const tag = 'every-turn-cut';
    const session = nextSession(tag);
    const call = { id: `call_${tag}` };
    observe(call.id, 299);
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: explain`));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation.add(anthropicCase.final('explained', true)).add(anthropicCase.user(`${tag}: now read`));
    const turn2 = await sendAndSettle(anthropicCase, conversation.body(), session);
    expect(turn2).not.toContain('"type":"thinking"');
    expect(timelineBlocksOf(anthropicCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: explain`, 'A: explained'));
    conversation.add(anthropicCase.calls([call], true)).add(anthropicCase.results([call]));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation.add(anthropicCase.final('read', true)).add(anthropicCase.user(`${tag}: next`));
    const turn3 = await send(anthropicCase, conversation.body(), session);
    expect(timelineBlocksOf(anthropicCase, turn3).at(-2)).toBe(blockOfRows(`U: ${tag}: now read`, rowOf(299), 'A: read'));
    expectGrowsOnlyAfterTimelineEnd('anthropic', turn2, turn3);
  });

  describe('nothing the user or the agent told the model is lost to a fold', () => {
    const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, '../fixtures/wire-gateway/magpie/context', name), 'utf8')) as Record<string, unknown[]>;
    const responsesCase = protocolCases[2];

    it('Claude Code: the CLAUDE.md block, the environment system message and later reminders stay, once each', async () => {
      const session = nextSession('claude-code-shape');
      const body = fixture('claude-code.json');
      const [first, environment] = body.messages as Array<{ role: string; content: unknown }>;
      const [projectInstructions, userEmail, prompt] = (first.content as Array<{ text: string }>).map(part => part.text);
      const reminder = '<system-reminder>\nThe date has changed.\n</system-reminder>';
      const bodyOf = (messages: unknown[]) => JSON.stringify({ ...body, messages });
      const history: unknown[] = [first, environment];
      const opening = await send(anthropicCase, bodyOf(history), session);
      history.push({ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, { role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: 'second prompt' }] });
      const turn2 = await send(anthropicCase, bodyOf(history), session);
      expect(timelineBlocksOf(anthropicCase, turn2)[1]).toBe(blockOfRows(projectInstructions.trim(), userEmail.trim(), `U: ${prompt}`, (environment.content as string).trim(), 'A: Done.'));
      expectGrowsOnlyAfterTimelineEnd('anthropic', opening, turn2);
      history.push({ role: 'assistant', content: [{ type: 'text', text: 'Done again.' }] }, { role: 'user', content: [{ type: 'text', text: reminder }, { type: 'text', text: 'third prompt' }] });
      history.push({ role: 'assistant', content: [{ type: 'text', text: 'And again.' }] }, { role: 'user', content: 'fourth prompt' });
      const turn4 = await send(anthropicCase, bodyOf(history), session);
      expect(turn4.split('The date has changed.')).toHaveLength(2);
      expect(turn4).toContain(JSON.stringify(projectInstructions.trim()).slice(1, -1));
      expectGrowsOnlyAfterTimelineEnd('anthropic', turn2, turn4);
    });

    it('Codex: AGENTS.md and the environment context stay', async () => {
      const session = nextSession('codex-shape');
      const body = fixture('codex.json');
      const opening = (body.input as Array<{ type: string; role?: string; content: Array<{ text: string }> }>).slice(0, 7);
      const [agentsFile, environmentContext] = opening[5].content.map(part => part.text);
      const bodyOf = (input: unknown[]) => JSON.stringify({ ...body, input });
      await send(responsesCase, bodyOf(opening), session);
      const next = [...opening, ...responsesCase.final('Done.', false), ...responsesCase.user('second prompt')];
      const sent = JSON.parse(await send(responsesCase, bodyOf(next), session)) as { input: Array<{ content: Array<{ text: string }> }> };
      // The developer items in front of the first prompt stay in front of the timeline, as they came.
      expect(sent.input.slice(0, 5) as unknown[]).toEqual(opening.slice(0, 5));
      expect(sent.input[5].content[1].text).toBe(blockOfRows(agentsFile.trim(), environmentContext.trim(), `U: ${opening[6].content[0].text}`, 'A: Done.'));
      expect(sent.input.slice(6) as unknown[]).toEqual(responsesCase.user('second prompt'));
    });

    const pictures: Record<WireProtocol, unknown> = {
      anthropic: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      'openai-chat': { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      'openai-responses': { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
      gemini: { inlineData: { mimeType: 'image/png', data: 'AAAA' } },
    };
    for (const protocolCase of protocolCases) {
      it(`${protocolCase.protocol}: a picture the user sent follows the timeline on every later turn, named in its prompt's row`, async () => {
        const session = nextSession('picture');
        const [message] = protocolCase.user('what colour is the button?') as Array<Record<string, unknown>>;
        const partsKey = protocolCase.protocol === 'gemini' ? 'parts' : 'content';
        const textPart = protocolCase.protocol === 'openai-responses' ? { type: 'input_text', text: 'what colour is the button?' }
          : protocolCase.protocol === 'gemini' ? { text: 'what colour is the button?' } : { type: 'text', text: 'what colour is the button?' };
        const picture = pictures[protocolCase.protocol];
        const conversation = new Conversation(protocolCase).add([{ ...message, [partsKey]: [textPart, picture] }]);
        await send(protocolCase, conversation.body(), session);
        const label = '[picture or file 1, sent with the prompt of that name in the timeline]';
        let earlier: string | null = null;
        for (const reply of ['Green.', 'Still green.']) {
          conversation.add(protocolCase.final(reply, false)).add(protocolCase.user(`after ${reply}`));
          const sent = await send(protocolCase, conversation.body(), session);
          expect(timelineBlocksOf(protocolCase, sent)[1]).toBe(blockOfRows('U: what colour is the button?\n[picture or file 1]', 'A: Green.'));
          expect(sent.split('AAAA')).toHaveLength(2);
          const closingAt = sent.indexOf(closingPartJsonOf(protocolCase.protocol));
          const labelAt = sent.indexOf(JSON.stringify(label));
          expect(labelAt).toBeGreaterThan(closingAt);
          expect(sent.indexOf(JSON.stringify(picture))).toBeGreaterThan(labelAt);
          expect(sent.indexOf(JSON.stringify(`after ${reply}`))).toBeGreaterThan(sent.indexOf('AAAA'));
          if (earlier) expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, earlier, sent);
          earlier = sent;
        }
      });
    }

    it('anthropic: words typed while a tool ran keep their place among the rows', async () => {
      fetcherMode = 'table';
      const session = nextSession('mid-run-words');
      const [write, test] = [{ id: 'call_midrun_write' }, { id: 'call_midrun_test' }];
      observe(write.id, 801);
      observe(test.id, 802);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user('migrate the table'));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      const [result] = anthropicCase.results([write]) as Array<{ content: unknown[] }>;
      conversation.add(anthropicCase.calls([write], true)).add([{ role: 'user', content: [...result.content, { type: 'text', text: 'STOP: never touch the migrations folder' }] }]);
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.calls([test], true)).add(anthropicCase.results([test])).add(anthropicCase.final('left it alone', true)).add(anthropicCase.user('next'));
      const sent = await send(anthropicCase, conversation.body(), session);
      expect(timelineBlocksOf(anthropicCase, sent).at(-2)).toBe(blockOfRows('U: migrate the table', rowOf(801), 'U: STOP: never touch the migrations folder', rowOf(802), 'A: left it alone'));
    });

    // A turn folded in part keeps its prompt raw: what stood beside it gets its rows when the turn folds further.
    const projectNote = '<system-reminder>\nContents of /repo/CLAUDE.md:\n\nNever push to main.\n</system-reminder>';
    const laterNote = '<system-reminder>\nThe deploy key is read only.\n</system-reminder>';
    const occurrences = (sent: string, text: string) => sent.split(JSON.stringify(text).slice(1, -1)).length - 1;
    /** A prompt with the project's instructions in front of it and a picture after it, in one message. */
    function promptWithNotes(protocolCase: ProtocolCase, words: string, data: string): unknown[] {
      const [message] = protocolCase.user(words) as Array<Record<string, unknown>>;
      const partsKey = protocolCase.protocol === 'gemini' ? 'parts' : 'content';
      const textPartOf = (text: string) => protocolCase.protocol === 'gemini' ? { text } : { type: protocolCase.protocol === 'openai-responses' ? 'input_text' : 'text', text };
      const picture = JSON.parse(JSON.stringify(pictures[protocolCase.protocol]).replace('AAAA', data)) as unknown;
      return [{ ...message, [partsKey]: [textPartOf(projectNote), textPartOf(words), picture] }];
    }
    /** A note in a message of its own between the prompt and the first call, as each agent sends one. */
    const noteAfterPrompt: Record<WireProtocol, unknown> = {
      anthropic: { role: 'system', content: laterNote },
      'openai-chat': { role: 'user', content: laterNote },
      'openai-responses': { type: 'message', role: 'user', content: [{ type: 'input_text', text: laterNote }] },
      gemini: { role: 'user', parts: [{ text: laterNote }] },
    };

    for (const protocolCase of protocolCases) {
      for (const reasoning of [false, true]) {
        it(`${protocolCase.protocol}: the notes beside a prompt stay, once each, when its turn folds ${reasoning ? 'whole at once' : 'in part first'}`, async () => {
          fetcherMode = 'table';
          const tag = `notes-${protocolCase.protocol}-${reasoning}`;
          const session = nextSession(tag);
          const calls = ['a', 'b', 'c'].map(name => ({ id: `call_${tag}_${name}` }));
          for (const [index, call] of calls.entries()) observe(call.id, 850 + index);
          const conversation = new Conversation(protocolCase).add(promptWithNotes(protocolCase, 'fix the bug', 'AAAA')).add([noteAfterPrompt[protocolCase.protocol]]);
          const sent = [await sendAndSettle(protocolCase, conversation.body(), session)];
          for (const call of calls) {
            conversation.add(protocolCase.calls([call], reasoning)).add(protocolCase.results([call]));
            sent.push(await sendAndSettle(protocolCase, conversation.body(), session));
          }
          conversation.add(protocolCase.final('done', reasoning)).add(promptWithNotes(protocolCase, 'now push it', 'BBBB'));
          sent.push(await send(protocolCase, conversation.body(), session));
          expect(foldsOf(protocolCase.agentId, session).map(fold => fold.throughCallId)).toEqual(reasoning ? [null, null] : [null, calls[0].id, calls[1].id, null]);
          // The second prompt brings the same instructions again: the timeline's copy and the raw one.
          for (const body of sent) expect([occurrences(body, laterNote), occurrences(body, 'AAAA')]).toEqual([1, 1]);
          expect(sent.map(body => occurrences(body, projectNote))).toEqual([1, 1, 1, 1, 2]);
          for (let index = 1; index < sent.length; index++) expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, sent[index - 1], sent[index]);
          const rows = foldsOf(protocolCase.agentId, session).flatMap(fold => fold.rows as string[]);
          const promptRow = 'U: fix the bug\n[picture or file 1]';
          // Responses reads the prompt and the note after it as one message, whose words' row follows its notes.
          const asSent = protocolCase.protocol === 'openai-responses' ? [projectNote, laterNote, promptRow] : [projectNote, promptRow, laterNote];
          expect(rows).toEqual(reasoning
            ? [...asSent, rowOf(850), rowOf(851), rowOf(852), 'A: done']
            : [promptRow, rowOf(850), rowOf(851), projectNote, laterNote, rowOf(852), 'A: done']);
        });
      }
    }

    // The observer skips the first turn's last call, so that turn folds further only with a later turn's work.
    for (const reasoning of [false, true]) {
      it(`anthropic: a turn ${reasoning ? 'whose user typed more while a tool ran waits, in order, and' : 'folded in part while current and completed later'} writes its notes and prompt once, and pictures keep their numbers`, async () => {
        fetcherMode = 'table';
        const tag = `skipped-last-${reasoning}`;
        const session = nextSession(tag);
        const [first, skipped, third, fourth] = ['a', 'b', 'c', 'd'].map(name => ({ id: `call_${tag}_${name}` }));
        observe(first.id, 860);
        observe(third.id, 861);
        observe(fourth.id, 862);
        const conversation = new Conversation(anthropicCase);
        const sent: string[] = [];
        const step = async (items: unknown[]) => sent.push(await sendAndSettle(anthropicCase, conversation.add(items).body(), session));
        const toolStep = (call: Call) => step([...anthropicCase.calls([call], reasoning), ...anthropicCase.results([call])]);
        await step(promptWithNotes(anthropicCase, 'fix the bug', 'AAAA'));
        // Words typed while the first tool ran: no fold takes them out in front of the prompt that came before them.
        const typed = 'leave the migrations alone';
        if (reasoning) {
          const [result] = anthropicCase.results([first]) as Array<{ content: unknown[] }>;
          await step([...anthropicCase.calls([first], reasoning), { role: 'user', content: [...result.content, { type: 'text', text: typed }] }]);
        } else {
          await toolStep(first);
        }
        await toolStep(skipped);
        await step([...anthropicCase.final('done', reasoning), ...promptWithNotes(anthropicCase, 'now look', 'BBBB')]);
        await toolStep(third);
        await toolStep(fourth);
        await step([...anthropicCase.final('looked', reasoning), ...anthropicCase.user('thanks')]);
        const last = sent.at(-1)!;
        // Never without the instructions, also while the finished turn waits for its last call; the second prompt brings its own copy.
        expect(sent.map(body => occurrences(body, projectNote))).toEqual([1, 1, 1, 2, 2, 2, 1]);
        if (reasoning) for (const body of sent.slice(1)) expect(body.lastIndexOf('fix the bug')).toBeLessThan(body.indexOf(typed));
        const rows = foldsOf(anthropicCase.agentId, session).flatMap(fold => fold.rows as string[]);
        const [firstPrompt, secondPrompt] = ['U: fix the bug\n[picture or file 1]', 'U: now look\n[picture or file 2]'];
        expect(rows).toEqual([
          ...(reasoning ? [projectNote, firstPrompt, rowOf(860), `U: ${typed}`, 'A: done'] : [firstPrompt, rowOf(860), projectNote, 'A: done']),
          secondPrompt, rowOf(861), rowOf(862), 'A: looked',
        ]);
        expect([occurrences(last, projectNote), occurrences(last, 'AAAA'), occurrences(last, 'BBBB')]).toEqual([1, 1, 1]);
        expect(last).toContain('[picture or file 2, sent with the prompt of that name in the timeline]');
      });
    }
  });

  it('gemini: a turn whose calls have only position ids folds whole, never through one of them', async () => {
    fetcherMode = 'table';
    const geminiCase = protocolCases[3];
    const tag = 'positional';
    const session = nextSession(tag);
    observationsForEveryToolUse = [observationFor(295)];
    try {
      const conversation = new Conversation(geminiCase).add(geminiCase.user(`${tag}: read`));
      await sendAndSettle(geminiCase, conversation.body(), session);
      conversation.add([{ role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'go.mod' } } }] }])
        .add([{ role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'module x' } } }] }]);
      await sendAndSettle(geminiCase, conversation.body(), session);
      conversation.add([{ role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'go.sum' } } }] }])
        .add([{ role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'sums' } } }] }]);
      // Mid-turn, thinking off, the first call covered: it has only a position id, so nothing folds.
      expect(await sendAndSettle(geminiCase, conversation.body(), session)).toContain('go.mod');
      conversation.add(geminiCase.final('read', false)).add(geminiCase.user(`${tag}: next`));
      const turn2 = await send(geminiCase, conversation.body(), session);
      expect(turn2).not.toContain('go.mod');
      expect(timelineBlocksOf(geminiCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: read`, rowOf(295), 'A: read'));
      expect(foldsOf(geminiCase.agentId, session).map(fold => fold.throughCallId)).toEqual([null, null]);
    } finally {
      observationsForEveryToolUse = null;
    }
  });

  it('a conversation the earlier per-turn layout culled, or Endless Mode v1 swapped, is suspended: sent as it came, never folded', async () => {
    fetcherMode = 'table';
    for (const [tag, legacyEntry] of [
      ['legacy-cull', { type: 'cull', turnOrdinal: 1, throughCallId: 'call_old', lines: ['#1 3:04p 🔵 x'], observationIds: [1], culledTokensEst: 40, linesPlacement: 'own-message-at-cull-point' }],
      ['v1-swapped', { type: 'swap', callId: 'old_call', replacementText: '[claude-mem: replaced]', firstRequestAt: '2026-10-01T00:00:01.000Z', observationId: 9 }],
    ] as const) {
      const session = nextSession(tag);
      mkdirSync(ledgerDirectory, { recursive: true });
      writeFileSync(join(ledgerDirectory, `${conversationKeyOf({ agentId: anthropicCase.agentId, sessionId: session })}.jsonl`),
        [{ type: 'born', at: '2026-10-01T00:00:00.000Z' }, legacyEntry].map(entry => JSON.stringify(entry)).join('\n') + '\n');
      const call = { id: `call_${tag}` };
      observe(call.id, 603);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`))
        .add(anthropicCase.calls([call], true)).add(anthropicCase.results([call])).add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
      expect(await sendAndSettle(anthropicCase, conversation.body(), session)).toBe(conversation.body());
      expect(await send(anthropicCase, conversation.body(), session)).toBe(conversation.body());
      expect(ledgerEntriesOf(anthropicCase.agentId, session).filter(entry => entry.type === 'suspended').map(entry => entry.stage)).toEqual(['endless-mode']);
    }
  });

  describe('after the agent compacts', () => {
    const CLAUDE_SUMMARY = 'This session is being continued from a previous conversation that ran out of context. The summary below covers it.';
    const OPENCLAW_SUMMARY = 'The conversation history before this point was compacted into the following summary:\n\n<summary>\nwork so far\n</summary>';
    const HERMES_SUMMARY = '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.';
    const CODEX_SUMMARY = 'Another language model started to solve this problem and produced a summary of its thinking process. Here it is.';
    const SUMMARIZE_ASK = 'Your task is to create a detailed summary of the conversation so far, paying attention to the user\'s requests.';
    const timelineBlocksIn = (body: string) => body.split(TIMELINE_OPEN_TAG).length - 1;
    const restartsOf = (agentId: string, session: string) => ledgerEntriesOf(agentId, session).filter(entry => entry.type === 'timelineRestart');

    /** A conversation of one finished turn, folded into the timeline by the request that starts turn two. */
    async function foldedConversation(protocolCase: ProtocolCase, tag: string, session: string, observationId: number): Promise<Conversation> {
      const call = { id: `call_${tag}_old` };
      observe(call.id, observationId);
      const conversation = new Conversation(protocolCase).add(protocolCase.user(`${tag}: one`));
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.calls([call], false)).add(protocolCase.results([call]));
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.final('done', false)).add(protocolCase.user(`${tag}: two`));
      expect(await send(protocolCase, conversation.body(), session)).toContain(`#${observationId} `);
      return conversation;
    }

    it('the summarizing request goes with the timeline, not the raw history, and records nothing', async () => {
      fetcherMode = 'table';
      const tag = 'summarize-folded';
      const session = nextSession(tag);
      const conversation = await foldedConversation(anthropicCase, tag, session, 501);
      const entriesBefore = ledgerEntriesOf(anthropicCase.agentId, session).length;
      const raw = conversation.body();
      const lastWire = await send(anthropicCase, raw, session);
      const summarizing = anthropicCase.body([...conversation.items, ...anthropicCase.user(SUMMARIZE_ASK)]);
      const wire = await send(anthropicCase, summarizing, session);
      expect(wire).toContain('#501 ');
      expect(wire).toContain(SUMMARIZE_ASK);
      expect(wire).not.toContain(`call_${tag}_old`);
      expect(wire.length).toBeLessThan(summarizing.length);
      // What the model has been answering, byte for byte, then the ask.
      const lastWireMessages = JSON.parse(lastWire).messages as unknown[];
      expect((JSON.parse(wire).messages as unknown[]).slice(0, lastWireMessages.length)).toEqual(lastWireMessages);
      expect(ledgerEntriesOf(anthropicCase.agentId, session).length).toBe(entriesBefore);
    });

    it('a summarizing request of a conversation with no ledger goes as it came', async () => {
      fetcherMode = 'table';
      const body = anthropicCase.body(anthropicCase.user(SUMMARIZE_ASK));
      expect(await send(anthropicCase, body, nextSession('summarize-unknown'))).toBe(body);
    });

    for (const protocolCase of protocolCases.filter(candidate => candidate.protocol !== 'gemini')) {
      it(`${protocolCase.protocol}: the timeline restarts behind the summary and keeps folding, through a second compaction`, async () => {
        fetcherMode = 'table';
        const tag = `restart-${protocolCase.protocol}`;
        const session = nextSession(tag);
        await foldedConversation(protocolCase, tag, session, 510);

        // The first request after compacting: the summary leads, a new timeline follows, the old rows are gone.
        const afterCompaction = new Conversation(protocolCase).add(protocolCase.user(CLAUDE_SUMMARY)).add(protocolCase.user(`${tag}: three`));
        const firstWire = await sendAndSettle(protocolCase, afterCompaction.body(), session);
        expect(firstWire).not.toBe(afterCompaction.body());
        expect(timelineBlocksIn(firstWire)).toBe(1);
        expect(firstWire).not.toContain('#510 ');
        expect(firstWire).toContain(CLAUDE_SUMMARY);
        // The Responses parser merges consecutive user items into one message, so there the summary follows the timeline.
        if (protocolCase.protocol !== 'openai-responses') expect(firstWire.indexOf(CLAUDE_SUMMARY)).toBeLessThan(firstWire.indexOf(TIMELINE_OPEN_TAG));
        expect(firstWire).toContain(`${tag}: three`);
        expect(restartsOf(protocolCase.agentId, session).length).toBe(1);
        expect(ledgerEntriesOf(protocolCase.agentId, session).some(entry => entry.type === 'suspended')).toBe(false);
        // The same request again: the same bytes, no second restart.
        expect(await send(protocolCase, afterCompaction.body(), session)).toBe(firstWire);
        expect(restartsOf(protocolCase.agentId, session).length).toBe(1);

        // Work after the compaction folds into the new timeline; only the summary and what is new remain raw.
        const call = { id: `call_${tag}_new` };
        observe(call.id, 511);
        afterCompaction.add(protocolCase.calls([call], false)).add(protocolCase.results([call]));
        await sendAndSettle(protocolCase, afterCompaction.body(), session);
        afterCompaction.add(protocolCase.final('done too', false)).add(protocolCase.user(`${tag}: four`));
        const foldedWire = await send(protocolCase, afterCompaction.body(), session);
        expect(foldedWire).toContain('#511 ');
        expect(foldedWire).not.toContain(call.id);
        expect(foldedWire).not.toContain('#510 ');
        expect(foldedWire).toContain(CLAUDE_SUMMARY);

        // Sequences stay unique across the restart, so nothing written after it was lost to first-write-wins.
        const sequences = ledgerEntriesOf(protocolCase.agentId, session).flatMap(entry => (entry.type === 'timelineFold' ? [entry.sequence] : []));
        expect(new Set(sequences).size).toBe(sequences.length);

        // A second compaction: a different summary, another restart.
        const secondSummary = `${CLAUDE_SUMMARY} And the second part.`;
        const second = new Conversation(protocolCase).add(protocolCase.user(secondSummary)).add(protocolCase.user(`${tag}: five`));
        const secondWire = await send(protocolCase, second.body(), session);
        expect(restartsOf(protocolCase.agentId, session).length).toBe(2);
        expect(timelineBlocksIn(secondWire)).toBe(1);
        expect(secondWire).not.toContain('#511 ');

        // The ledger as written reads back after a restart of the gateway.
        const reread = new WireConversationLedger({ directory: ledgerDirectory }).openExisting({ agentId: protocolCase.agentId, sessionId: session, kind: 'turn' });
        expect(reread?.status).toBe('born');
      });
    }

    it('a compaction that keeps old turns (Hermes keeps the first prompt and the tail) restarts; it is not read as a retry', async () => {
      fetcherMode = 'table';
      const chatCase = protocolCases.find(candidate => candidate.protocol === 'openai-chat')!;
      const tag = 'keeps-turns';
      const session = nextSession(tag);
      await foldedConversation(chatCase, tag, session, 520);
      // Turn one survives, so the first fold's frontier still parses against this history.
      const kept = new Conversation(chatCase).add(chatCase.user(`${tag}: one`)).add(chatCase.final('first answer kept', false))
        .add(chatCase.user(HERMES_SUMMARY)).add(chatCase.final('understood', false)).add(chatCase.user(`${tag}: three`));
      const wire = await send(chatCase, kept.body(), session);
      expect(restartsOf(chatCase.agentId, session).length).toBe(1);
      expect(wire).toContain('understood');
      expect(wire).toContain(HERMES_SUMMARY);
      expect(wire).not.toContain('#520 ');
    });

    it('a compaction with no summary we know still restarts once no recorded fold matches', async () => {
      fetcherMode = 'table';
      const tag = 'unknown-summary';
      const session = nextSession(tag);
      await foldedConversation(anthropicCase, tag, session, 530);
      const wire = await send(anthropicCase, anthropicCase.body(anthropicCase.user(`${tag}: three`)), session);
      expect(restartsOf(anthropicCase.agentId, session).map(entry => entry.type === 'timelineRestart' && entry.summaryHash)).toEqual([null]);
      expect(timelineBlocksIn(wire)).toBe(1);
      expect(wire).not.toContain('#530 ');
    });

    it('turn ordinals start again: a thinking cut of the old numbering does not reach the new history', async () => {
      fetcherMode = 'table';
      const tag = 'cut-numbering';
      const session = nextSession(tag);
      const old = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, old.body(), session);
      const oldCall = { id: `call_${tag}_old` };
      observe(oldCall.id, 540);
      old.add(anthropicCase.calls([oldCall], true)).add(anthropicCase.results([oldCall])).add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
      await sendAndSettle(anthropicCase, old.body(), session);
      await send(anthropicCase, old.body(), session);
      expect(ledgerEntriesOf(anthropicCase.agentId, session).some(entry => entry.type === 'thinkingCut')).toBe(true);

      const newCall = { id: `call_${tag}_new` };
      const after = new Conversation(anthropicCase).add(anthropicCase.user(CLAUDE_SUMMARY)).add(anthropicCase.user(`${tag}: a`))
        .add(anthropicCase.calls([newCall], true)).add(anthropicCase.results([newCall])).add(anthropicCase.final('fine', true)).add(anthropicCase.user(`${tag}: b`));
      expect(await send(anthropicCase, after.body(), session)).toContain(`thinking before ${newCall.id}`);
    });

    for (const [name, agentCaseOf, summary] of [
      ['OpenClaw', (candidate: ProtocolCase) => candidate.protocol === 'openai-chat', OPENCLAW_SUMMARY],
      ['Hermes', (candidate: ProtocolCase) => candidate.protocol === 'openai-chat', HERMES_SUMMARY],
      ['Codex', (candidate: ProtocolCase) => candidate.protocol === 'openai-responses', CODEX_SUMMARY],
    ] as const) {
      it(`${name}: first seen continuing from its summary (a first-words session id changed), the conversation is born and gets a timeline`, async () => {
        fetcherMode = 'table';
        const protocolCase = protocolCases.find(agentCaseOf)!;
        const tag = `continued-${name}`;
        const session = nextSession(tag);
        const kept = { id: `call_${tag}_kept` };
        const conversation = new Conversation(protocolCase).add(protocolCase.user(summary))
          .add(protocolCase.calls([kept], false)).add(protocolCase.results([kept])).add(protocolCase.final('kept', false))
          .add(protocolCase.user(`${tag}: next`));
        const wire = await send(protocolCase, conversation.body(), session);
        expect(timelineBlocksIn(wire)).toBe(1);
        expect(wire.indexOf(kept.id)).toBeLessThan(wire.indexOf(TIMELINE_OPEN_TAG));
        expect(ledgerEntriesOf(protocolCase.agentId, session)[0]?.type).toBe('born');
      });
    }

    it('Claude Code\'s real shape after compacting (summary beside a reminder, system notes, a kept tool run) keeps the summary and kept run in front of the timeline', async () => {
      // Copied from page-claude's first request after its first compaction (Claude Code 2.1.316, transcript api-request blobs).
      fetcherMode = 'table';
      const tag = 'claude-shape';
      const session = nextSession(tag);
      await foldedConversation(anthropicCase, tag, session, 550);
      const kept = { id: `call_${tag}_kept` };
      const items = [
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nAs you answer the user\'s questions.\n</system-reminder>' }, { type: 'text', text: CLAUDE_SUMMARY }] },
        { role: 'system', content: 'Today\'s date is 2026-11-02.' },
        ...anthropicCase.calls([kept], true),
        ...anthropicCase.results([kept]),
        { role: 'system', content: [{ type: 'text', text: 'Note: a file was modified.' }] },
      ];
      // Still inside the turn that compacted: no user turn yet, so it goes as it comes and starts no timeline.
      const midTurn = anthropicCase.body(items);
      expect(await send(anthropicCase, midTurn, session)).toBe(midTurn);
      expect(restartsOf(anthropicCase.agentId, session).length).toBe(0);
      // The next prompt: restart, with everything the agent kept in front of a new timeline.
      const nextTurn = anthropicCase.body([...items, ...anthropicCase.final('finished', true), ...anthropicCase.user(`${tag}: next`)]);
      const wire = await send(anthropicCase, nextTurn, session);
      expect(restartsOf(anthropicCase.agentId, session).length).toBe(1);
      expect(wire.indexOf(CLAUDE_SUMMARY)).toBeLessThan(wire.indexOf(TIMELINE_OPEN_TAG));
      expect(wire.indexOf(kept.id)).toBeLessThan(wire.indexOf(TIMELINE_OPEN_TAG));
      expect(wire.indexOf(TIMELINE_OPEN_TAG)).toBeLessThan(wire.indexOf(`${tag}: next`));
      expect(wire).not.toContain('#550 ');
    });

    it('a summary is never the user\'s words: it starts no turn', () => {
      for (const summary of [CLAUDE_SUMMARY, OPENCLAW_SUMMARY, HERMES_SUMMARY, CODEX_SUMMARY]) expect(userWordsInText(summary)).toBe('');
    });
  });

  describe('after the user rewinds', () => {
    /**
     * Turn one, then a turn with a tool call, both folded by the start of turn
     * three; then cut back to the end of turn one. `afterTurnOne` is what was
     * sent while only turn one was folded.
     */
    async function rewoundToTurnTwo(protocolCase: ProtocolCase, tag: string, session: string, observationId: number) {
      const call = { id: `call_${tag}_old` };
      observe(call.id, observationId);
      const conversation = new Conversation(protocolCase).add(protocolCase.user(`${tag}: one`));
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.final('first answer', false));
      const turnOneLength = conversation.items.length;
      conversation.add(protocolCase.user(`${tag}: delete the database`));
      const afterTurnOne = await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.calls([call], false)).add(protocolCase.results([call]));
      await sendAndSettle(protocolCase, conversation.body(), session);
      conversation.add(protocolCase.final('done', false)).add(protocolCase.user(`${tag}: three`));
      expect(await sendAndSettle(protocolCase, conversation.body(), session)).toContain(`#${observationId} `);
      conversation.items.length = turnOneLength;
      return { conversation, afterTurnOne };
    }

    for (const protocolCase of protocolCases) {
      it(`${protocolCase.protocol}: the turn that replaced a folded one is sent, never the abandoned one`, async () => {
        fetcherMode = 'table';
        const tag = `rewind-${protocolCase.protocol}`;
        const session = nextSession(tag);
        const { conversation, afterTurnOne } = await rewoundToTurnTwo(protocolCase, tag, session, 701);

        conversation.add(protocolCase.user(`${tag}: back up the database`));
        await sendAndSettle(protocolCase, conversation.body(), session);
        conversation.add(protocolCase.final('backed it up', false)).add(protocolCase.user(`${tag}: what did you do?`));
        const wire = await sendAndSettle(protocolCase, conversation.body(), session);
        expect(wire).not.toContain(`${tag}: delete the database`);
        expect(wire).not.toContain('#701 ');
        // The fold before the rewind stays, byte for byte, and the turns after it go on folding.
        const kept = blockOfRows(`U: ${tag}: one`, 'A: first answer');
        const replaced = blockOfRows(`U: ${tag}: back up the database`, 'A: backed it up');
        expect(timelineBlocksOf(protocolCase, wire).slice(1, -1)).toEqual([kept, replaced]);
        expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, afterTurnOne, wire);
        conversation.add(protocolCase.final('a backup', false)).add(protocolCase.user(`${tag}: thanks`));
        const next = await send(protocolCase, conversation.body(), session);
        expect(timelineBlocksOf(protocolCase, next).slice(1, -1)).toEqual([kept, replaced, blockOfRows(`U: ${tag}: what did you do?`, 'A: a backup')]);
        expectGrowsOnlyAfterTimelineEnd(protocolCase.protocol, wire, next);
      });
    }

    it('the same words sent again are still another turn: its own tool work goes, not the old rows', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-same-words';
      const session = nextSession(tag);
      const { conversation } = await rewoundToTurnTwo(anthropicCase, tag, session, 711);

      const redone = { id: `call_${tag}_new` };
      conversation.add(anthropicCase.user(`${tag}: delete the database`))
        .add(anthropicCase.calls([redone], false)).add(anthropicCase.results([redone]));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('done', false)).add(anthropicCase.user(`${tag}: what did you do?`));
      const wire = await send(anthropicCase, conversation.body(), session);
      expect(wire).toContain(redone.id);
      expect(wire).not.toContain('#711 ');
    });

    // The prompt's words and the final reply are the same before and after the rewind; only this differs.
    const sameCall = { id: 'call_rewind_inside' };
    const typed = (words: string) => [
      ...anthropicCase.user('continue'), ...anthropicCase.calls([sameCall], false),
      { role: 'user', content: [...(anthropicCase.results([sameCall]) as Array<{ content: unknown[] }>)[0].content, { type: 'text', text: words }] },
    ];
    const reads = (path: string) => [
      { role: 'user', parts: [{ text: 'continue' }] },
      { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'ok' } } }] },
    ];
    const review = { type: 'text', text: 'hold for review' };
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
    for (const [what, protocolCase, before, after, abandoned, kept] of [
      ['words typed while a tool ran', anthropicCase, typed('allow the deploy'), typed('deny the deploy'), 'allow the deploy', 'deny the deploy'],
      ['a Gemini call without an id', protocolCases.find(candidate => candidate.protocol === 'gemini')!, reads('old.txt'), reads('new.txt'), '#741 ', '#742 '],
      ['a picture', anthropicCase, [{ role: 'user', content: [review, picture] }], [{ role: 'user', content: [review] }], '[picture or file 1]', 'U: hold for review'],
    ] as const) {
      it(`${what} makes it another turn`, async () => {
        fetcherMode = 'table';
        try {
          const session = nextSession(`rewind-inside-${what.replaceAll(' ', '-')}`);
          const conversation = new Conversation(protocolCase).add(protocolCase.user('one'));
          await sendAndSettle(protocolCase, conversation.body(), session);
          const turnOne = conversation.add(protocolCase.final('first', false)).items.length;
          for (const [index, turn] of [before, after].entries()) {
            observationsForEveryToolUse = [observationFor(741 + index)];
            conversation.items.length = turnOne;
            conversation.add([turn[0]]);
            await sendAndSettle(protocolCase, conversation.body(), session);
            conversation.add(turn.slice(1)).add(protocolCase.final('OK', false)).add(protocolCase.user('three'));
            await sendAndSettle(protocolCase, conversation.body(), session);
          }
          const wire = await send(protocolCase, conversation.body(), session);
          expect(wire).not.toContain(abandoned);
          expect(wire).toContain(kept);
        } finally {
          observationsForEveryToolUse = null;
        }
      });
    }

    it('the same words with another reply are another turn, also after a gateway restart', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-other-reply';
      const session = nextSession(tag);
      // No tool call in either turn: the reply is all that tells the two apart.
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: continue`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('first step', false)).add(anthropicCase.user(`${tag}: continue`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('dropped the table', false)).add(anthropicCase.user(`${tag}: three`));
      expect(await sendAndSettle(anthropicCase, conversation.body(), session)).toContain('A: dropped the table');
      await gateway.stop();
      await startGateway();

      conversation.items.length = 3;
      conversation.add(anthropicCase.final('copied the table', false)).add(anthropicCase.user(`${tag}: what did you do?`));
      const wire = await send(anthropicCase, conversation.body(), session);
      expect(wire).toContain('copied the table');
      expect(wire).not.toContain('dropped the table');
    });

    it('the summarizing request leaves the abandoned turn out too', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-summarize';
      const session = nextSession(tag);
      const { conversation } = await rewoundToTurnTwo(anthropicCase, tag, session, 731);

      conversation.add(anthropicCase.user(`${tag}: back up the database`)).add(anthropicCase.final('backed it up', false))
        .add(anthropicCase.user('Your task is to create a detailed summary of the conversation so far.'));
      const wire = await send(anthropicCase, conversation.body(), session);
      expect(wire).toContain(TIMELINE_OPEN_TAG);
      expect(wire).toContain('backed it up');
      expect(wire).not.toContain('#731 ');
    });

    it('a rewritten first prompt leaves no fold to keep, so the timeline restarts', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-first';
      const session = nextSession(tag);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: as first written`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('ok', false)).add(anthropicCase.user(`${tag}: two`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.items.splice(0, 1, ...anthropicCase.user(`${tag}: as rewritten`));
      const wire = await send(anthropicCase, conversation.body(), session);
      expect(wire).toContain(`${tag}: as rewritten`);
      expect(wire).not.toContain(`${tag}: as first written`);
      expect(ledgerEntriesOf(anthropicCase.agentId, session).filter(entry => entry.type === 'timelineRestart')).toHaveLength(1);
    });

    it('old messages rewritten without a rewind (markers, reminders, cleared results, stripped thinking) keep their folds', async () => {
      fetcherMode = 'table';
      const tag = 'rewrite-no-rewind';
      const session = nextSession(tag);
      const first = { id: `call_${tag}_a` };
      const second = { id: `call_${tag}_b` };
      observe(first.id, 741);
      observe(second.id, 742);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.calls([first], true)).add(anthropicCase.results([first]));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
      const folded = await sendAndSettle(anthropicCase, conversation.body(), session);
      expect(folded).toContain('#741 ');

      conversation.items.splice(0, 4,
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>new</system-reminder>' }, { type: 'text', text: `${tag}: one`, cache_control: { type: 'ephemeral' } }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: first.id, name: 'read_file', input: {} }] },
        ...anthropicCase.results([{ ...first, resultText: '[Old tool result content cleared]' }]),
        ...anthropicCase.final('done', false),
      );
      conversation.add(anthropicCase.calls([second], false)).add(anthropicCase.results([second]));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('done again', false)).add(anthropicCase.user(`${tag}: three`));
      const wire = await send(anthropicCase, conversation.body(), session);
      expect(wire).toContain('#742 ');
      expectGrowsOnlyAfterTimelineEnd('anthropic', folded, wire);
    });

    it('gemini: a reminder taken out of a folded turn moves its position ids, not its fold', async () => {
      const gemini = protocolCases.find(candidate => candidate.protocol === 'gemini')!;
      fetcherMode = 'table';
      observationsForEveryToolUse = [observationFor(751)];
      try {
        const session = nextSession('moved-positions');
        const withoutId = [
          { role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'ok' } } }] },
        ];
        const conversation = new Conversation(gemini).add(gemini.user('one'));
        await sendAndSettle(gemini, conversation.body(), session);
        conversation.add(gemini.user('<system-reminder>context</system-reminder>')).add(withoutId);
        await sendAndSettle(gemini, conversation.body(), session);
        conversation.add(gemini.final('done', false)).add(gemini.user('two'));
        const folded = await sendAndSettle(gemini, conversation.body(), session);
        expect(folded).toContain('#751 ');
        conversation.items.splice(1, 1);
        expect(await send(gemini, conversation.body(), session)).toContain('#751 ');
        expect(ledgerEntriesOf(gemini.agentId, session).some(entry => entry.type === 'timelineRestart')).toBe(false);
      } finally {
        observationsForEveryToolUse = null;
      }
    });

    it('an earlier request sent again gets the timeline it had, and the conversation folds on after it', async () => {
      fetcherMode = 'table';
      const tag = 'retry-earlier';
      const session = nextSession(tag);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('first', false)).add(anthropicCase.user(`${tag}: two`));
      const earlier = conversation.body();
      const earlierWire = await sendAndSettle(anthropicCase, earlier, session);
      conversation.add(anthropicCase.final('second', false)).add(anthropicCase.user(`${tag}: three`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      expect(await send(anthropicCase, earlier, session)).toBe(earlierWire);
      conversation.add(anthropicCase.final('third', false)).add(anthropicCase.user(`${tag}: four`));
      expect(await send(anthropicCase, conversation.body(), session)).toContain('A: third');
    });

    it('folding goes on when the abandoned turn had folded in part, also after a gateway restart', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-partial';
      const session = nextSession(tag);
      const [covered, open] = [{ id: `call_${tag}_a` }, { id: `call_${tag}_b` }];
      observe(covered.id, 751);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      const turnOneLength = conversation.add(anthropicCase.final('first', false)).items.length;
      conversation.add(anthropicCase.user(`${tag}: old`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      for (const call of [covered, open]) {
        conversation.add(anthropicCase.calls([call], false)).add(anthropicCase.results([call]));
        await sendAndSettle(anthropicCase, conversation.body(), session);
      }
      expect(foldsOf(anthropicCase.agentId, session).at(-1)!.throughCallId).toBe(covered.id);
      conversation.items.length = turnOneLength;
      const rows = [blockOfRows(`U: ${tag}: one`, 'A: first')];
      conversation.add(anthropicCase.user(`${tag}: new 0`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      for (const turn of [1, 2, 3]) {
        if (turn === 3) { await gateway.stop(); await startGateway(); }
        conversation.add(anthropicCase.final(`reply ${turn}`, false)).add(anthropicCase.user(`${tag}: new ${turn}`));
        rows.push(blockOfRows(`U: ${tag}: new ${turn - 1}`, `A: reply ${turn}`));
        expect(timelineBlocksOf(anthropicCase, await sendAndSettle(anthropicCase, conversation.body(), session)).slice(1, -1)).toEqual(rows);
      }
    });

    it('thinking a kept fold left out stays out', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-thinking';
      const session = nextSession(tag);
      const [covered, skipped, later, other] = ['covered', 'skipped', 'later', 'other'].map(name => ({ id: `call_${tag}_${name}` }));
      observe(covered.id, 771);
      observe(later.id, 772);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      const turn = async (call: Call, next: string) => {
        conversation.add(anthropicCase.calls([call], true)).add(anthropicCase.results([call])).add(anthropicCase.final(next, true)).add(anthropicCase.user(next));
        return sendAndSettle(anthropicCase, conversation.body(), session);
      };
      conversation.add(anthropicCase.calls([covered], true)).add(anthropicCase.results([covered]));
      const cut = await turn(skipped, `${tag}: two`);
      expect(cut).toContain(skipped.id);
      expect(cut).not.toContain('"type":"thinking"');
      const turnTwoLength = conversation.items.length;
      await turn(later, `${tag}: three`);
      expect(foldsOf(anthropicCase.agentId, session).at(-1)).toMatchObject({ throughTurnOrdinal: 2, throughCallId: null });
      // Nothing covers the skipped call now that the turn after it is another one, so nothing folds here.
      conversation.items.length = turnTwoLength;
      const wire = await turn(other, `${tag}: other three`);
      expect(wire).toContain(skipped.id);
      expect(wire).not.toContain('"type":"thinking"');
    });

    it('a request from before the rewind, sent again, holds each turn once', async () => {
      fetcherMode = 'table';
      const tag = 'rewind-other-branch';
      const session = nextSession(tag);
      const [late, seen, unseen] = ['late', 'seen', 'unseen'].map(name => ({ id: `call_${tag}_${name}` }));
      observe(seen.id, 762);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('first', false)).add(anthropicCase.user(`${tag}: two`)).add(anthropicCase.calls([late], false)).add(anthropicCase.results([late]))
        .add(anthropicCase.final('second', false));
      const turnTwoLength = conversation.items.length;
      conversation.add(anthropicCase.user(`${tag}: three`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.calls([seen], false)).add(anthropicCase.results([seen])).add(anthropicCase.final('third', false)).add(anthropicCase.user(`${tag}: four`));
      const before = conversation.body();
      await sendAndSettle(anthropicCase, before, session);
      observe(late.id, 761);
      conversation.items.length = turnTwoLength;
      conversation.add(anthropicCase.user(`${tag}: other three`)).add(anthropicCase.calls([unseen], false)).add(anthropicCase.results([unseen]))
        .add(anthropicCase.final('other', false)).add(anthropicCase.user(`${tag}: other four`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      for (const body of [conversation.body(), before]) {
        const wire = await sendAndSettle(anthropicCase, body, session);
        for (const once of ['A: first', '#761 ', 'A: second']) expect(wire.split(once)).toHaveLength(2);
      }
    });

    it('a request from inside a turn that has folded whole since, sent again, folds nothing new', async () => {
      fetcherMode = 'table';
      const tag = 'retry-inside-turn';
      const session = nextSession(tag);
      const [first, second] = [{ id: `call_${tag}_a` }, { id: `call_${tag}_b` }];
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('first answer', false)).add(anthropicCase.user(`${tag}: two`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      for (const call of [first, second]) conversation.add(anthropicCase.calls([call], false)).add(anthropicCase.results([call]));
      const earlier = conversation.body();
      const earlierWire = await sendAndSettle(anthropicCase, earlier, session);
      observe(first.id, 731);
      observe(second.id, 732);
      conversation.add(anthropicCase.final('done', false)).add(anthropicCase.user(`${tag}: three`));
      const folded = await sendAndSettle(anthropicCase, conversation.body(), session);
      const folds = foldsOf(anthropicCase.agentId, session);
      expect(await sendAndSettle(anthropicCase, earlier, session)).toBe(earlierWire);
      expect(foldsOf(anthropicCase.agentId, session)).toEqual(folds);
      expect(await send(anthropicCase, conversation.body(), session)).toBe(folded);
    });

    it('a fold recorded before folds named their history is still put back', async () => {
      fetcherMode = 'table';
      const tag = 'unnamed-fold';
      const session = nextSession(tag);
      const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
      await sendAndSettle(anthropicCase, conversation.body(), session);
      conversation.add(anthropicCase.final('first', false)).add(anthropicCase.user(`${tag}: two`));
      const folded = await sendAndSettle(anthropicCase, conversation.body(), session);
      await gateway.stop();
      const filePath = join(ledgerDirectory, `${conversationKeyOf({ agentId: anthropicCase.agentId, sessionId: session })}.jsonl`);
      writeFileSync(filePath, readFileSync(filePath, 'utf8').replace(/,"historyHash":"[0-9a-f]*"/g, ''));
      await startGateway();
      expect(await send(anthropicCase, conversation.body(), session)).toBe(folded);
      expect(ledgerEntriesOf(anthropicCase.agentId, session).some(entry => entry.type === 'timelineRestart')).toBe(false);
    });
  });

  it('never folds in a conversation it first saw mid-way', async () => {
    fetcherMode = 'table';
    const tag = 'not-born';
    const session = nextSession(tag);
    const call = { id: `call_${tag}` };
    observe(call.id, 501);
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: hi`))
      .add(anthropicCase.calls([call], true)).add(anthropicCase.results([call]));
    expect(await sendAndSettle(anthropicCase, conversation.body(), session)).toBe(conversation.body());
    conversation.add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: next`));
    expect(await sendAndSettle(anthropicCase, conversation.body(), session)).toBe(conversation.body());
  });

  it('with the worker down or hanging, nothing folds; mid-loop requests never wait, turn starts at most CONTEXT_TIMEOUT_MS', async () => {
    const timeConversation = async (routeId: string, tag: string) => {
      const session = nextSession(tag);
      const conversation = new Conversation(anthropicCase);
      let loopMs = 0;
      let slowestTurnStartMs = 0;
      for (let n = 1; n <= 4; n++) {
        const call = { id: `call_${tag}_${n}` };
        conversation.add(anthropicCase.user(`${tag}: task ${n}`));
        let started = performance.now();
        const sentAtStart = await send(anthropicCase, conversation.body(), session, routeId);
        slowestTurnStartMs = Math.max(slowestTurnStartMs, performance.now() - started);
        conversation.add(anthropicCase.calls([call], false)).add(anthropicCase.results([call]));
        started = performance.now();
        const sentInLoop = await send(anthropicCase, conversation.body(), session, routeId);
        loopMs += performance.now() - started;
        // No observation, no fold: every call stays.
        expect(sentInLoop).toContain(call.id);
        if (n > 1) expect(sentAtStart).toContain(`call_${tag}_${n - 1}`);
        conversation.add(anthropicCase.final(`done ${n}`, false));
      }
      return { loopMs, slowestTurnStartMs };
    };
    fetcherMode = 'hang';
    await timeConversation('endless-off', 'warm-off');
    await timeConversation(anthropicCase.routeId, 'warm-on');
    const baseline = await timeConversation('endless-off', 'baseline');
    const hanging = await timeConversation(anthropicCase.routeId, 'worker-hangs');
    fetcherMode = 'down';
    const down = await timeConversation(anthropicCase.routeId, 'worker-down');
    fetcherMode = 'table';
    // Four mid-loop requests each: a lookup that hangs forever costs them nothing noticeable
    // (250 ms: one request stage budget, REQUEST_STAGE_BUDGET_MS).
    expect(hanging.loopMs).toBeLessThan(baseline.loopMs + 250);
    expect(down.loopMs).toBeLessThan(baseline.loopMs + 250);
    // A turn start waits for a hanging worker no longer than CONTEXT_TIMEOUT_MS (plus that same 250 ms of leeway).
    expect(hanging.slowestTurnStartMs).toBeGreaterThanOrEqual(CONTEXT_TIMEOUT_MS - 5);
    expect(hanging.slowestTurnStartMs).toBeLessThan(baseline.slowestTurnStartMs + CONTEXT_TIMEOUT_MS + 250);
    expect(down.slowestTurnStartMs).toBeLessThan(baseline.slowestTurnStartMs + 250);
  });

  it('a turn start waits for the observations of earlier turns, so the fold lands on that request', async () => {
    fetcherMode = 'table';
    const tag = 'lands-on-turn-start';
    const session = nextSession(tag);
    const call = { id: `call_${tag}` };
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation.add(anthropicCase.calls([call], true)).add(anthropicCase.results([call]));
    await sendAndSettle(anthropicCase, conversation.body(), session);
    // The observer finishes after the loop request; the turn start asks again and waits for the answer.
    observe(call.id, 298);
    conversation.add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
    const turn2 = await send(anthropicCase, conversation.body(), session);
    expect(timelineBlocksOf(anthropicCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: one`, rowOf(298), 'A: done'));
    expect(turn2).not.toContain(call.id);
  });

  it('anthropic: Claude Code\'s token counts go with their turn and its other system notes become rows; the current turn\'s own stay raw', async () => {
    fetcherMode = 'table';
    const tag = 'system-notes';
    const session = nextSession(tag);
    // The shapes Claude Code 2.1.310 sends (Phase 6 tee'd bodies, path sanitized).
    const tokensLeft = (left: number) => ({ role: 'system', content: `<total_tokens>${left} tokens left</total_tokens>` });
    const fileNote = { role: 'system', content: 'Note: /repo/main.py changed on disk since you last read it. That\'s usually deliberate, so take it as the current state rather than reverting it.' };
    const calls = ['a', 'b', 'c'].map(name => ({ id: `call_${tag}_${name}` }));
    for (const [index, call] of calls.entries()) observe(call.id, 310 + index);
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: make main.py`)).add([tokensLeft(15000000)]);
    const turnStart1 = await sendAndSettle(anthropicCase, conversation.body(), session);
    conversation
      .add(anthropicCase.calls([calls[0]], true)).add(anthropicCase.results([calls[0]])).add([tokensLeft(14999832)])
      .add(anthropicCase.calls([calls[1]], true)).add(anthropicCase.results([calls[1]])).add([fileNote, tokensLeft(14999800)])
      .add(anthropicCase.calls([calls[2]], true)).add(anthropicCase.results([calls[2]])).add([tokensLeft(14999217)]);
    await sendAndSettle(anthropicCase, conversation.body(), session);
    const nextTurn = [...anthropicCase.user(`${tag}: next`), tokensLeft(15000001)];
    conversation.add(anthropicCase.final('made it', true)).add(nextTurn);
    const turn2 = await send(anthropicCase, conversation.body(), session);
    expect(timelineBlocksOf(anthropicCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: make main.py`, rowOf(310), rowOf(311), fileNote.content, rowOf(312), 'A: made it'));
    for (const text of [...calls.map(call => call.id), '14999832', '14999800', '14999217', '15000000 tokens']) expect(turn2).not.toContain(text);
    expectTailIs(anthropicCase, turn2, nextTurn);
    expectGrowsOnlyAfterTimelineEnd('anthropic', turnStart1, turn2);
    expectPairsWhole(anthropicCase, conversation.body(), turn2);
  });

  /** A finished turn 1 with one covered call, and the bodies of the next turn. */
  function killSwitchConversation(tag: string, observationId: number) {
    const call = { id: `call_${tag}` };
    observe(call.id, observationId);
    const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
    const bodies = [conversation.body()];
    conversation.add(anthropicCase.calls([call], true)).add(anthropicCase.results([call]));
    bodies.push(conversation.body());
    conversation.add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
    bodies.push(conversation.body());
    const nextCall = { id: `call_${tag}_next` };
    conversation.add(anthropicCase.calls([nextCall], true)).add(anthropicCase.results([nextCall]));
    bodies.push(conversation.body());
    conversation.add(anthropicCase.final('done again', true)).add(anthropicCase.user(`${tag}: three`));
    bodies.push(conversation.body());
    return bodies;
  }

  it('a route switched off stops at once, and never resumes a conversation it went without the timeline in', async () => {
    fetcherMode = 'table';
    const tag = 'kill-switch';
    const session = nextSession(tag);
    const bodies = killSwitchConversation(tag, 601);
    for (const body of bodies.slice(0, 2)) await sendAndSettle(anthropicCase, body, session, 'endless-kill');
    expect(await send(anthropicCase, bodies[2], session, 'endless-kill')).toContain('#601');
    expect(setWireGatewayRouteFeature('endless-kill', 'endlessMode', false, routesFilePath)).toBe(true);
    expect(readWireGatewayRoutesFile(routesFilePath).routes['endless-kill'].features.endlessMode).toBe(false);
    expect(await send(anthropicCase, bodies[3], session, 'endless-kill')).toBe(bodies[3]);
    expect(setWireGatewayRouteFeature('endless-kill', 'endlessMode', true, routesFilePath)).toBe(true);
    expect(await send(anthropicCase, bodies[4], session, 'endless-kill')).toBe(bodies[4]);
    expect(setWireGatewayRouteFeature('endless-kill', 'endlessMode', undefined, routesFilePath)).toBe(true);
    expect(readWireGatewayRoutesFile(routesFilePath).routes['endless-kill'].features).toEqual({});
  });

  it('switched off and on with no request between, keeps putting the same timeline back', async () => {
    fetcherMode = 'table';
    const tag = 'kill-switch-idle';
    const session = nextSession(tag);
    const bodies = killSwitchConversation(tag, 602);
    for (const body of bodies.slice(0, 2)) await sendAndSettle(anthropicCase, body, session, 'endless-kill');
    const folded = await send(anthropicCase, bodies[2], session, 'endless-kill');
    expect(folded).toContain('#602');
    setWireGatewayRouteFeature('endless-kill', 'endlessMode', false, routesFilePath);
    setWireGatewayRouteFeature('endless-kill', 'endlessMode', undefined, routesFilePath);
    expectGrowsOnlyAfterTimelineEnd('anthropic', folded, await send(anthropicCase, bodies[3], session, 'endless-kill'));
  });

  it('records each fold\'s tokens once, on the request that recorded it, which status --endless adds up', async () => {
    const newlyFoldedTokensOf = (agentId: string, session: string) =>
      foldsOf(agentId, session).reduce((sum, fold) => sum + (fold.culledTokensEst as number), 0);
    const conversationsOf = (records: ReturnType<WireUsageLedger['read']>) => {
      const recordedByConversation = new Map<string, { agent: string; session: string; recorded: number; requests: number }>();
      for (const record of records) {
        if (record.culledTokensEst <= 0) continue;
        const key = `${record.agent}\u0000${record.session}`;
        const conversation = recordedByConversation.get(key) ?? { agent: record.agent, session: record.session, recorded: 0, requests: 0 };
        conversation.recorded += record.culledTokensEst;
        conversation.requests++;
        recordedByConversation.set(key, conversation);
      }
      return [...recordedByConversation.values()];
    };
    let records: ReturnType<WireUsageLedger['read']> = [];
    for (let attempt = 0; attempt < 50; attempt++) {
      records = new WireUsageLedger({ directory: usageDirectory }).read();
      const conversations = conversationsOf(records);
      if (conversations.length > 0 && conversations.every(({ agent, session, recorded }) => recorded === newlyFoldedTokensOf(agent, session))) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const conversations = conversationsOf(records);
    expect(conversations.length).toBeGreaterThan(0);
    for (const { agent, session, recorded, requests } of conversations) {
      expect(recorded).toBe(newlyFoldedTokensOf(agent, session));
      expect(requests).toBeLessThanOrEqual(foldsOf(agent, session).length);
    }
    const report = buildEndlessModeReport(records);
    expect(report.map(agent => agent.agentId)).toEqual(expect.arrayContaining(['claude-code', 'codex', 'gemini-cli', 'opencode']));
  });
});

describe('the timeline\'s row formats', () => {
  for (const rowFormat of ENDLESS_TIMELINE_ROW_FORMATS) {
    it(`${rowFormat}: the gateway asks the worker for rows in that format and puts them in the timeline as they come`, async () => {
      const formatLedgerDirectory = join(testRoot, `ledger-${rowFormat}`);
      const formatGateway = await startWireGatewayForTest({
        routesFilePath,
        routesReloadCheckIntervalMs: 0,
        rewriteSettings: { ...ENDLESS_SETTINGS, CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT: rowFormat },
        observationLookup: new WireObservationLookup({ fetchToolObservations: trackedFetcher, missBackoffBaseMs: 0 }),
        conversationLedger: new WireConversationLedger({ directory: formatLedgerDirectory }),
      });
      try {
        fetcherMode = 'table';
        const tag = `format-${rowFormat}`;
        const session = nextSession(tag);
        const call = { id: `call_${tag}` };
        observe(call.id, 701);
        askedRowFormats.length = 0;
        const conversation = new Conversation(anthropicCase).add(anthropicCase.user(`${tag}: one`));
        await sendAndSettle(anthropicCase, conversation.body(), session, undefined, formatGateway);
        conversation.add(anthropicCase.calls([call], true)).add(anthropicCase.results([call]));
        await sendAndSettle(anthropicCase, conversation.body(), session, undefined, formatGateway);
        conversation.add(anthropicCase.final('done', true)).add(anthropicCase.user(`${tag}: two`));
        const turn2 = await send(anthropicCase, conversation.body(), session, undefined, formatGateway);
        expect(new Set(askedRowFormats)).toEqual(new Set([rowFormat]));
        const row = rowFormat === 'timeline' ? rowOf(701) : `${rowOf(701)} [${rowFormat}]`;
        expect(timelineBlocksOf(anthropicCase, turn2).at(-2)).toBe(blockOfRows(`U: ${tag}: one`, row, 'A: done'));
      } finally {
        await formatGateway.stop();
      }
    });
  }

  it('an unknown format fails loudly: the gateway refuses to start, and the stage never falls back', () => {
    expect(validateWireGatewayListenSettings({ CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT: 'full' })).toContain('CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT must be one of');
    for (const rowFormat of ENDLESS_TIMELINE_ROW_FORMATS) expect(validateWireGatewayListenSettings({ CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT: rowFormat })).toBeNull();
    expect(() => endlessTimelineRowFormatOf('full')).toThrow('unknown Endless Mode row format');
    expect(endlessTimelineRowFormatOf(undefined)).toBe('timeline');
  });
});

describe('the timeline block', () => {
  it('is never the user\'s words: it neither starts nor hides a turn, and capture strips it', () => {
    const span = { start: 0, end: 0, type: 'string' as const };
    const message = (...texts: string[]) => ({ role: 'user' as const, parts: texts.map(text => ({ kind: 'text' as const, text, span })), span });
    const blocks = [...timelineBlockTextsOf('<claude-mem-context>\nrows\n</claude-mem-context>', [['U: fix it', '#1 3:04p 🔵 Read', 'A: fixed']]), TIMELINE_CLOSE_TAG];
    expect(startsUserTurn(message(...blocks))).toBe(false);
    // Gemini: the timeline's parts first, then the prompt's, in one content.
    expect(startsUserTurn(message(...blocks, 'go on'))).toBe(true);
    expect(userWordsInMessage(message(...blocks, 'go on'))).toBe('go on');
    expect(userWordsInText(`${TIMELINE_OPEN_TAG}\nrows\n${TIMELINE_CLOSE_TAG}`)).toBe('');
    expect(stripMemoryTags(`before ${TIMELINE_OPEN_TAG}x${TIMELINE_CLOSE_TAG} after`)).toBe('before  after');
  });
});

describe('the observation lookup', () => {
  it('never waits, dedupes a lookup in flight, and caches no failure', async () => {
    let now = 0;
    let calls = 0;
    let answer: 'fail' | Map<string, WireToolObservation[]> = 'fail';
    let release!: () => void;
    const lookup = new WireObservationLookup({
      missBackoffBaseMs: 1_000,
      now: () => now,
      fetchToolObservations: async () => {
        calls++;
        await new Promise<void>(resolve => { release = resolve; });
        if (answer === 'fail') throw new Error('worker down');
        return answer;
      },
    });
    const query = { contentSessionId: 's', platformSource: 'codex', toolUseIds: ['a', 'b'], rowFormat: 'timeline' as const };
    const first = lookup.requestRefresh('conversation', query);
    expect(lookup.requestRefresh('conversation', query)).toBe(first);
    expect(calls).toBe(1);
    release();
    await first;
    expect(lookup.cached('conversation', 'a')).toBeUndefined();
    await lookup.requestRefresh('conversation', query);
    expect(calls).toBe(1);
    now = 1_000;
    answer = new Map([['a', [observationFor(9)]]]);
    const second = lookup.requestRefresh('conversation', query);
    expect(calls).toBe(2);
    release();
    await second;
    expect(lookup.cached('conversation', 'a')?.map(observation => observation.observationId)).toEqual([9]);
    expect(lookup.cached('conversation', 'b')).toBeUndefined();
  });

  it('asks again about a missing observation less and less often, and never about a found one', async () => {
    let now = 0;
    const asked: Array<{ at: number; ids: string[] }> = [];
    let found = new Map<string, WireToolObservation[]>([['a', [observationFor(9)]]]);
    const lookup = new WireObservationLookup({
      missBackoffBaseMs: 5_000,
      now: () => now,
      fetchToolObservations: async query => { asked.push({ at: now, ids: query.toolUseIds }); return found; },
    });
    const query = { contentSessionId: 's', platformSource: 'codex', toolUseIds: ['a', 'b'], rowFormat: 'timeline' as const };
    for (const at of [0, 1_000, 5_000, 9_000, 15_000, 35_000]) {
      now = at;
      await lookup.requestRefresh('c', query);
    }
    expect(asked).toEqual([
      { at: 0, ids: ['a', 'b'] },
      { at: 5_000, ids: ['b'] },
      { at: 15_000, ids: ['b'] },
      { at: 35_000, ids: ['b'] },
    ]);
    found = new Map([['b', [observationFor(10)]]]);
    now = 200_000;
    await lookup.requestRefresh('c', query);
    expect(lookup.cached('c', 'b')?.map(observation => observation.observationId)).toEqual([10]);
  });

  it('reads every observation of each tool use\'s batch, as rows in the asked format, from the worker\'s /api/wire/tool-observations', async () => {
    const worker = await startFakeUpstream(request => request.path === '/api/wire/tool-observations'
      ? { kind: 'json', body: { observations: [
        { toolUseId: 'toolu_1', observationId: 43, title: 'Tests run', narrative: '', facts: [], timelineLine: '#43 3:05p 🔵 Tests run', row: '#43 3:05p 🔵 Tests run\nfacts' },
        { toolUseId: 'toolu_1', observationId: 42, title: 'Parser read', narrative: 'It parses.', facts: ['one', 'two'], timelineLine: '#42 3:04p 🔵 Parser read', row: '#42 3:04p 🔵 Parser read\nfacts' },
        // A worker older than the row formats sends no row: taken as no observation.
        { toolUseId: 'toolu_2', observationId: 44, title: 'Old worker', narrative: '', facts: [], timelineLine: '#44 3:06p 🔵 Old worker' },
      ] } }
      : { kind: 'json', status: 404, body: { error: 'not found' } });
    try {
      const found = await fetchToolObservationsFromWorker(
        { contentSessionId: 'session-1', platformSource: 'claude-code', toolUseIds: ['toolu_1', 'toolu_2'], rowFormat: 'observation' },
        apiPath => `${worker.url}${apiPath}`,
      );
      expect([...found.entries()]).toEqual([['toolu_1', [
        { observationId: 42, row: '#42 3:04p 🔵 Parser read\nfacts' },
        { observationId: 43, row: '#43 3:05p 🔵 Tests run\nfacts' },
      ]]]);
      expect(worker.requests.map(request => [request.path, JSON.parse(textOf(request.body))])).toEqual([
        ['/api/wire/tool-observations', { platformSource: 'claude-code', contentSessionId: 'session-1', toolUseIds: ['toolu_1', 'toolu_2'], rowFormat: 'observation' }],
      ]);
      // (Caught by hand: `expect(promise).rejects` crashes Bun 1.3.9 here.)
      const failure = await fetchToolObservationsFromWorker(
        { contentSessionId: 's', platformSource: 'p', toolUseIds: ['x'], rowFormat: 'timeline' },
        apiPath => `${worker.url}/missing${apiPath}`,
      ).then(() => null, (error: unknown) => error);
      expect(String(failure)).toContain('HTTP 404');
    } finally {
      await worker.stop();
    }
  });
});

describe('status --endless', () => {
  const record = (session: string, t: string, cacheRead: number, cacheWrite: number, culledTokensEst = 0, stages: string[] = []) => ({
    t, agent: 'codex', session, routeId: 'r', model: 'm', status: 200, in: 1, out: 1, cacheRead, cacheWrite, cacheWrite1h: 0,
    reasoning: 0, ms: 1, ttftMs: 1, kind: 'turn', stages, injectedTokensEst: 0, culledTokensEst,
  });
  const replayed = ['endless-mode'];

  it('splits each conversation at its first fold and counts each fold\'s tokens once, per agent', () => {
    const report = buildEndlessModeReport([
      record('s1', '2026-10-01T00:00:01Z', 100, 100),
      record('s1', '2026-10-01T00:00:02Z', 900, 100),
      record('s1', '2026-10-01T00:00:03Z', 0, 800, 500, replayed),
      record('s1', '2026-10-01T00:00:04Z', 800, 0, 0, replayed),
      record('s1', '2026-10-01T00:00:05Z', 700, 100, 300, replayed),
      record('s1', '2026-10-01T00:00:06Z', 800, 0, 0, replayed),
      record('s2', '2026-10-01T00:00:07Z', 50, 50),
    ]);
    expect(report).toEqual([{
      agentId: 'codex',
      conversationsCulled: 1,
      requestsWithNewCulls: 2,
      beforeFirstCull: { requests: 2, cacheRead: 1000, cacheWrite: 200, readWriteRatio: 5 },
      afterFirstCull: { requests: 4, cacheRead: 2300, cacheWrite: 900, readWriteRatio: 2300 / 900 },
      tokensSaved: 800,
    }]);
    const text = formatEndlessModeReport(report, 7).join('\n');
    expect(text).toContain('~800 tokens saved');
    expect(text).not.toMatch(/swap/i);
  });

  it('reads only the usage day files the retention keeps, and old lines as no folds', () => {
    const directory = join(testRoot, 'status-endless-usage');
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    const nowMs = Date.parse('2026-10-24T12:00:00.000Z');
    const linesOf = (...records: object[]) => records.map(line => JSON.stringify(line)).join('\n') + '\n';
    writeFileSync(join(directory, '2026-10-10.jsonl'), linesOf(record('old', '2026-10-10T00:00:01Z', 0, 0, 9_000, replayed)));
    const { culledTokensEst: _culledTokensEst, ...legacyRecord } = record('legacy', '2026-10-23T00:00:01Z', 0, 0);
    writeFileSync(join(directory, '2026-10-23.jsonl'), linesOf({ ...legacyRecord, stages: replayed, swappedTokensEst: 7_000 }));
    writeFileSync(join(directory, '2026-10-24.jsonl'), linesOf(
      record('s1', '2026-10-24T00:00:01Z', 0, 1000),
      record('s1', '2026-10-24T00:00:02Z', 0, 900, 400, replayed),
      record('s1', '2026-10-24T00:00:03Z', 900, 0, 0, replayed),
    ));
    const report = readEndlessModeReport(7, { directory, nowMs });
    expect(report).toHaveLength(1);
    expect(report[0]).toMatchObject({ agentId: 'codex', conversationsCulled: 1, requestsWithNewCulls: 1, tokensSaved: 400 });
    rmSync(directory, { recursive: true, force: true });
  });
});

describe('Endless Mode settings', () => {
  it('are validated at start', () => {
    expect(validateWireGatewayListenSettings({ CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE: 'yes' })).toContain('ENDLESS_MODE');
    expect(validateWireGatewayListenSettings({ CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE: 'true' })).toBeNull();
  });
});

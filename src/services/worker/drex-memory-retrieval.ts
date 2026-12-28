/**
 * Per-prompt memory retrieval with Drex (CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL=drex).
 *
 * Search ranks observations by how close their text is to the prompt. Drex reads them instead, and goes down
 * claude-mem's own hierarchy:
 *
 *   1. Sessions: every session in scope, described by its summary (or, before it has one, by its observations'
 *      titles), gets one yes/no question: could this session contain information that helps answer the prompt?
 *      The SESSIONS_KEPT most likely are kept.
 *   2. Observations: the observations of those sessions, together with search's own candidates, get one question
 *      each: does this memory help answer the prompt? They come back ranked by Drex's probability of yes.
 *
 * The caller supplies every row through the search it already runs, so project, branch, platform, type, concept,
 * recency and privacy rules apply as they do for search. The question wording is the one measured on LoCoMo:
 * https://gist.github.com/chichengmessi/41370d864513254328d9d48f81d76a95
 */
import { epochMs } from '../../shared/epoch-ms.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { MAX_DECISION_BODY_BYTES, type DecisionClient } from '../work-view/request-judge.mjs';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../sqlite/types.js';

/** Sessions kept after step 1: the setting measured on LoCoMo (see the evaluation linked above). */
export const SESSIONS_KEPT = 5;
/**
 * The newest observations in scope that make up the sessions Drex reads, and the newest session summaries.
 * These are cost and latency caps on a call the user pays Nace for on every prompt. They sit near the largest
 * project measured (all 10 LoCoMo conversations pooled: 272 sessions, 2,541 observations, about 49,600 Drex input
 * tokens and 3–4 s per prompt), which stays inside the prompt hook's 10 s budget. When a cap is hit, the route
 * logs it (universeCapsHit), so older rows left unread are never a silent drop.
 */
export const UNIVERSE_OBSERVATIONS = 2000;
export const UNIVERSE_SESSIONS = 500;

const SESSION_QUESTION = 'Could this session contain information that helps answer the query?';
const OBSERVATION_QUESTION = 'Does this memory help answer the query?';
/** Drex answers at most this many questions in one request. */
const MAX_QUESTIONS_PER_REQUEST = 512;
/** Room in each request body for the state and the JSON around the questions. */
const BODY_MARGIN_BYTES = 8 * 1024;
/**
 * Per-question text caps. They keep one question to about 2–4 KB (a summary's five fields at FIELD_CHARS each, an
 * observation's title + subtitle + NARRATIVE_CHARS of narrative, or UNSUMMARIZED_TITLES titles of
 * UNSUMMARIZED_TITLE_CHARS each), so a request under MAX_DECISION_BODY_BYTES carries roughly 15–30 questions and the
 * Drex input per prompt stays near the measured cost above. Clipped text ends in "…", so Drex sees it was cut.
 */
const FIELD_CHARS = 400;
const NARRATIVE_CHARS = 800;
const UNSUMMARIZED_TITLES = 30;
const UNSUMMARIZED_TITLE_CHARS = 120;

/** The caps a read reached, for the route to report: a full read may have left older rows in scope unread. */
export function universeCapsHit(observationsRead: number, summariesRead: number): string[] {
  return [
    ...(observationsRead >= UNIVERSE_OBSERVATIONS ? [`observations (newest ${UNIVERSE_OBSERVATIONS})`] : []),
    ...(summariesRead >= UNIVERSE_SESSIONS ? [`session summaries (newest ${UNIVERSE_SESSIONS})`] : []),
  ];
}

export interface DrexRetrievalInput {
  prompt: string;
  /** Search's candidates for the prompt, in search order. */
  candidates: ObservationSearchResult[];
  /** The newest observations in the same scope, already made safe for injection. */
  universe: ObservationSearchResult[];
  /** Session summaries in the same scope. */
  summaries: SessionSummarySearchResult[];
  client: DecisionClient;
  signal?: AbortSignal;
}

export interface DrexRetrievalResult {
  /** Every scored observation, most likely to help first. */
  observations: ObservationSearchResult[];
  sessionsScored: number;
  observationsScored: number;
}

const clip = (value: string | null | undefined, chars: number): string => {
  const text = (value ?? '').trim().replace(/\s+/g, ' ');
  return text.length > chars ? `${retainTextHeadTail(text, chars, 0).head}…` : text;
};

export function summaryText(summary: SessionSummarySearchResult): string {
  return ([
    ['Request', summary.request], ['Investigated', summary.investigated], ['Learned', summary.learned],
    ['Completed', summary.completed], ['Next steps', summary.next_steps],
  ] as const)
    .map(([label, value]) => [label, clip(value, FIELD_CHARS)])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');
}

export function observationText(observation: ObservationSearchResult): string {
  const title = clip(observation.title, FIELD_CHARS);
  const subtitle = clip(observation.subtitle, FIELD_CHARS);
  const body = clip(observation.narrative || observation.text, NARRATIVE_CHARS);
  return [[title, subtitle].filter(Boolean).join(' — '), body].filter(Boolean).join('\n');
}

/** Drex's probability of yes for each text, asked in as few requests as the limits allow, all at once. */
async function scoreAll(client: DecisionClient, prompt: string, texts: string[], label: string, question: string,
  signal?: AbortSignal): Promise<number[]> {
  const state = { query: prompt };
  const budget = MAX_DECISION_BODY_BYTES - BODY_MARGIN_BYTES - Buffer.byteLength(JSON.stringify(state), 'utf8');
  const batches: number[][] = [];
  let batch: number[] = [];
  let bytes = 0;
  texts.forEach((text, index) => {
    const instructions = `${label}: ${text}\n${question}`;
    const size = Buffer.byteLength(JSON.stringify({ [`m${index}`]: { type: 'noul', instructions } }), 'utf8');
    if (batch.length && (batch.length >= MAX_QUESTIONS_PER_REQUEST || bytes + size > budget)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(index);
    bytes += size;
  });
  if (batch.length) batches.push(batch);

  // One failed batch fails the step, so it cancels the batches still running instead of paying for them.
  const batchesDone = new AbortController();
  const batchSignal = signal ? AbortSignal.any([signal, batchesDone.signal]) : batchesDone.signal;
  const scores = new Array<number>(texts.length);
  await Promise.all(batches.map(async (indices) => {
    const questions = Object.fromEntries(indices.map(i => [`m${i}`, { type: 'noul', instructions: `${label}: ${texts[i]}\n${question}` }]));
    const answer = await client.decide(state, questions, { signal: batchSignal });
    for (const i of indices) {
      const noul = (answer.answers as Record<string, { noul?: unknown }>)[`m${i}`]?.noul;
      if (typeof noul !== 'number' || !Number.isFinite(noul)) throw new Error(`Drex answered without a probability for ${label.toLowerCase()} ${i}.`);
      scores[i] = noul;
    }
  })).catch((error: unknown) => {
    batchesDone.abort(error);
    throw error;
  });
  return scores;
}

/** Indices of `scores`, highest first; equal scores keep their order. */
const ranked = (scores: number[]): number[] => scores.map((score, index) => ({ score, index }))
  .sort((a, b) => b.score - a.score || a.index - b.index)
  .map(({ index }) => index);

export async function retrieveWithDrex(input: DrexRetrievalInput): Promise<DrexRetrievalResult> {
  const { prompt, candidates, universe, summaries, client, signal } = input;
  const byId = new Map<number, ObservationSearchResult>();
  for (const row of [...candidates, ...universe]) if (!byId.has(row.id)) byId.set(row.id, row);

  const sessionObservations = new Map<string, ObservationSearchResult[]>();
  for (const row of byId.values()) {
    const rows = sessionObservations.get(row.memory_session_id) ?? [];
    rows.push(row);
    sessionObservations.set(row.memory_session_id, rows);
  }
  // A session can have a summary per prompt; the newest covers the most work, whatever order they arrive in.
  const summaryBySession = new Map<string, SessionSummarySearchResult>();
  for (const summary of summaries) {
    const held = summaryBySession.get(summary.memory_session_id);
    if (held) {
      const elapsed = epochMs(summary.created_at_epoch) - epochMs(held.created_at_epoch);
      if (elapsed < 0 || (elapsed === 0 && summary.id <= held.id)) continue;
    }
    summaryBySession.set(summary.memory_session_id, summary);
  }
  const sessionIds = [...sessionObservations.keys()];

  // With few sessions there is nothing to choose between: all of them go to the second step.
  const sessionsScored = sessionIds.length > SESSIONS_KEPT ? sessionIds.length : 0;
  let kept = sessionIds;
  if (sessionsScored) {
    const texts = sessionIds.map(id => {
      const summary = summaryBySession.get(id);
      const described = summary ? summaryText(summary) : '';
      if (described) return described;
      const titles = sessionObservations.get(id)!.slice(0, UNSUMMARIZED_TITLES).map(row => clip(row.title || row.text, UNSUMMARIZED_TITLE_CHARS)).filter(Boolean);
      return `Observations: ${titles.join('; ')}`;
    });
    const scores = await scoreAll(client, prompt, texts, 'Session summary', SESSION_QUESTION, signal);
    kept = ranked(scores).slice(0, SESSIONS_KEPT).map(i => sessionIds[i]);
  }

  // Search's candidates first, in search order, then the kept sessions' other observations.
  const keptSessions = new Set(kept);
  const candidateIds = new Set(candidates.map(row => row.id));
  const pool = [...byId.values()].filter(row => candidateIds.has(row.id) || keptSessions.has(row.memory_session_id));
  if (!pool.length) return { observations: [], sessionsScored, observationsScored: 0 };

  const scores = await scoreAll(client, prompt, pool.map(observationText), 'Memory', OBSERVATION_QUESTION, signal);
  return { observations: ranked(scores).map(i => pool[i]), sessionsScored, observationsScored: pool.length };
}

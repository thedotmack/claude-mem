/**
 * Per-prompt memory retrieval with a decision model. Search ranks observations by how close their text is to the
 * prompt. A decision model reads them instead, and goes down claude-mem's own hierarchy:
 *
 *   1. Sessions: every session in scope, described by its summary (or, before it has one, by its observations'
 *      titles), gets one yes/no question. The SESSIONS_KEPT most likely are kept.
 *   2. Observations: the observations of those sessions, together with search's own candidates, get one question
 *      each. They come back ranked by the model's probability of yes.
 *
 * The caller supplies every row through the search it already runs, so project, branch, platform, type, concept,
 * recency and privacy rules apply as they do for search.
 */
import { DecisionAnswerError, type DecisionProvider } from '../decision/DecisionProvider.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../sqlite/types.js';

/** Sessions kept after step 1: the setting measured on LoCoMo (see drex-memory-retrieval.ts). */
export const SESSIONS_KEPT = 5;
/**
 * The newest observations in scope that make up the sessions the model reads, and the newest session summaries.
 * These are cost and latency caps on a call the user pays for on every prompt. They sit near the largest
 * project measured (all 10 LoCoMo conversations pooled: 272 sessions, 2,541 observations, about 49,600 Drex input
 * tokens and 3–4 s per prompt), which stays inside the prompt hook's 10 s budget. When a cap is hit, the route
 * logs it (universeCapsHit), so older rows left unread are never a silent drop.
 */
export const UNIVERSE_OBSERVATIONS = 2000;
export const UNIVERSE_SESSIONS = 500;

const ACTIONABLE_SESSION_QUESTION = 'Does this session record a design decision, constraint, root cause or fix, or gotcha that should change how the task in the query is carried out?';
const ACTIONABLE_OBSERVATION_QUESTION = 'Is this memory actionable for the task in the query: a design decision, constraint, root cause or fix, or gotcha that should change what is done next?';
/**
 * Per-question text caps. They keep one question to about 2–4 KB (a summary's five fields at FIELD_CHARS each, an
 * observation's title + subtitle + NARRATIVE_CHARS of narrative, or UNSUMMARIZED_TITLES titles of
 * UNSUMMARIZED_TITLE_CHARS each), so a 64 KB request carries roughly 15–30 questions and the Drex input per prompt
 * stays near the measured cost above. Clipped text ends in "…", so the model sees it was cut.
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

export interface DecisionRetrievalInput {
  prompt: string;
  /** Search's candidates for the prompt, in search order. */
  candidates: ObservationSearchResult[];
  /** The newest observations in the same scope, already made safe for injection. */
  universe: ObservationSearchResult[];
  /** Session summaries in the same scope. */
  summaries: SessionSummarySearchResult[];
  provider: DecisionProvider;
  signal?: AbortSignal;
  /** Observations less likely than this to be a yes are left out. 0 keeps all. */
  minScore?: number;
  sessionQuestion?: string;
  observationQuestion?: string;
}

export interface DecisionRetrievalResult {
  /** The scored observations at or above minScore, most likely first. */
  observations: ObservationSearchResult[];
  /** The probability of yes for each of `observations`. */
  scores: number[];
  sessionsScored: number;
  observationsScored: number;
  filteredOut: number;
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

/** The provider's probability of yes for each text. */
export async function scoreTexts(provider: DecisionProvider, query: string, texts: string[], label: string,
  question: string, signal?: AbortSignal): Promise<number[]> {
  const items = texts.map((text, i) => ({ id: `m${i}`, instructions: `${label}: ${text}\n${question}` }));
  const name = provider.name[0].toUpperCase() + provider.name.slice(1);
  const unanswered = (i: string | number) => new Error(`${name} answered without a probability for ${label.toLowerCase()} ${i}.`);
  const scores = await provider.scoreBinary({ query }, items, { signal }).catch((error: unknown) => {
    throw error instanceof DecisionAnswerError ? unanswered(error.itemId.slice(1)) : error;
  });
  return items.map(({ id }, i) => {
    if (!Number.isFinite(scores[id])) throw unanswered(i);
    return scores[id];
  });
}

/** Indices of `scores`, highest first; equal scores keep their order. */
const ranked = (scores: number[]): number[] => scores.map((score, index) => ({ score, index }))
  .sort((a, b) => b.score - a.score || a.index - b.index)
  .map(({ index }) => index);

export async function retrieveWithDecisionProvider(input: DecisionRetrievalInput): Promise<DecisionRetrievalResult> {
  const { prompt, candidates, universe, summaries, provider, signal } = input;
  const minScore = Number.isFinite(input.minScore) ? Math.min(1, Math.max(0, input.minScore!)) : 0;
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
  let sessionIds = [...sessionObservations.keys()];
  const candidateIds = new Set(candidates.map(row => row.id));

  // With few sessions there is nothing to choose between: all of them go to the second step.
  const choose = sessionIds.length > SESSIONS_KEPT;
  let kept = sessionIds;
  let sessionsScored = 0;
  if (choose) {
    const cap = provider.limits.maxSessionsToScore;
    if (sessionIds.length > cap) {
      // Sessions search already points at, then the newest.
      const rank = new Map(sessionIds.map(id => {
        const rows = sessionObservations.get(id)!;
        return [id, {
          candidate: rows.some(row => candidateIds.has(row.id)),
          newest: Math.max(...rows.map(row => epochMs(row.created_at_epoch))),
        }];
      }));
      sessionIds = sessionIds.sort((a, b) => Number(rank.get(b)!.candidate) - Number(rank.get(a)!.candidate)
        || rank.get(b)!.newest - rank.get(a)!.newest).slice(0, cap);
    }
    sessionsScored = sessionIds.length;
    const texts = sessionIds.map(id => {
      const summary = summaryBySession.get(id);
      const described = summary ? summaryText(summary) : '';
      if (described) return described;
      const titles = sessionObservations.get(id)!.slice(0, UNSUMMARIZED_TITLES).map(row => clip(row.title || row.text, UNSUMMARIZED_TITLE_CHARS)).filter(Boolean);
      return `Observations: ${titles.join('; ')}`;
    });
    const scores = await scoreTexts(provider, prompt, texts, 'Session summary', input.sessionQuestion ?? ACTIONABLE_SESSION_QUESTION, signal);
    kept = ranked(scores).slice(0, SESSIONS_KEPT).map(i => sessionIds[i]);
  }

  // Search's candidates first, in search order, then the kept sessions' other observations.
  const keptSessions = new Set(kept);
  const pool = [...byId.values()]
    .filter(row => candidateIds.has(row.id) || keptSessions.has(row.memory_session_id))
    .slice(0, provider.limits.maxObservationsToScore);
  if (!pool.length) return { observations: [], scores: [], sessionsScored, observationsScored: 0, filteredOut: 0 };

  const scores = await scoreTexts(provider, prompt, pool.map(observationText), 'Memory',
    input.observationQuestion ?? ACTIONABLE_OBSERVATION_QUESTION, signal);
  const passed = ranked(scores).filter(i => scores[i] >= minScore);
  return {
    observations: passed.map(i => pool[i]),
    scores: passed.map(i => scores[i]),
    sessionsScored,
    observationsScored: pool.length,
    filteredOut: pool.length - passed.length,
  };
}

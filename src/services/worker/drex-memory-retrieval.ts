/**
 * Per-prompt memory retrieval with Drex (CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL=drex): the two-step read in
 * decision-memory-retrieval.ts, asked with the question wording measured on LoCoMo:
 * https://gist.github.com/chichengmessi/41370d864513254328d9d48f81d76a95
 */
import { DrexDecisionProvider } from '../decision/DecisionProvider.js';
import type { DecisionClient } from '../work-view/request-judge.mjs';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../sqlite/types.js';
import { retrieveWithDecisionProvider } from './decision-memory-retrieval.js';

export {
  SESSIONS_KEPT, UNIVERSE_OBSERVATIONS, UNIVERSE_SESSIONS, universeCapsHit, summaryText, observationText,
} from './decision-memory-retrieval.js';

export const DREX_SESSION_QUESTION = 'Could this session contain information that helps answer the query?';
export const DREX_OBSERVATION_QUESTION = 'Does this memory help answer the query?';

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

export async function retrieveWithDrex({ client, ...input }: DrexRetrievalInput): Promise<DrexRetrievalResult> {
  const { observations, sessionsScored, observationsScored } = await retrieveWithDecisionProvider({
    ...input,
    provider: new DrexDecisionProvider(client),
    sessionQuestion: DREX_SESSION_QUESTION,
    observationQuestion: DREX_OBSERVATION_QUESTION,
  });
  return { observations, sessionsScored, observationsScored };
}

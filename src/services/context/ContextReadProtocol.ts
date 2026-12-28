import type { ContextConfig, ContextInput } from './types.js';
import type { ContextInjectStats } from './ContextBuilder.js';
import type { WorkStateEntry } from '../sqlite/work-state.js';
import type { ModeConfig } from '../domain/types.js';
import type { ObservationSearchResult, SearchOptions, SessionSummarySearchResult, UserPromptSearchResult } from '../sqlite/types.js';
import type { KeywordSearchResult } from '../sqlite/SessionSearch.js';

export interface ContextReadOptions {
  execution?: 'inline' | 'worker';
  reader?: ContextReadExecutor;
  config?: ContextConfig;
  /** The project's own mode, when its `.claude-mem.json` picked one. */
  mode?: ModeConfig;
  /** The mode the shared Rules + Tools file describes; the worker's global mode when absent. */
  globalMode?: ModeConfig;
}

export interface ContextReadResult {
  text: string;
  stats: ContextInjectStats | null;
  readKeys?: string[];
  /** Which `standingRules.lines` the block carries. Absent when none were offered. */
  shownStandingRuleIndexes?: number[];
}

export interface ContextRenderRequest {
  context?: ContextInput;
  forHuman: boolean;
  mode: ModeConfig;
  /** The worker's global mode, when the render uses another (a project's, or one widened by GStack). */
  globalMode?: ModeConfig;
  config: ContextConfig;
}

export interface ContextReadExecutor {
  render(request: ContextRenderRequest): Promise<ContextReadResult>;
}

export interface ContextReadMethods {
  render: {
    input: ContextRenderRequest;
    result: ContextReadResult;
  };
  readKeys: { input: { projects: string[] }; result: string[] };
  workState: { input: { projects: string[]; localDeviceId: string; checkoutProjects?: string[] }; result: WorkStateEntry[] };
  hasObservations: { input: { projects: string[]; platformSource?: string }; result: boolean };
  projectsForCwd: { input: { cwd: string }; result: string[] };
  searchObservations: { input: { query: string | undefined; options: SearchOptions }; result: ObservationSearchResult[] };
  searchSessions: { input: { query: string | undefined; options: SearchOptions }; result: SessionSummarySearchResult[] };
  searchUserPrompts: { input: { query: string | undefined; options: SearchOptions }; result: UserPromptSearchResult[] };
  searchObservationsWithMatch: { input: { query: string | undefined; options: SearchOptions }; result: KeywordSearchResult<ObservationSearchResult> };
  searchSessionsWithMatch: { input: { query: string | undefined; options: SearchOptions }; result: KeywordSearchResult<SessionSummarySearchResult> };
}

export type ContextReadRequest = {
  [Method in keyof ContextReadMethods]: {
    id: number;
    method: Method;
    input: ContextReadMethods[Method]['input'];
  }
}[keyof ContextReadMethods];

export type ContextReadReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { name: string; message: string } };

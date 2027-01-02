import type { LedgerDatabase } from './request-groups.mjs';

export const JOIN_THRESHOLD: number;
export const SUGGEST_THRESHOLD: number;
export const DREX_JOIN_THRESHOLD: number;
export const DREX_SUGGEST_THRESHOLD: number;
/** A judge's join and suggestion lines for its check score. */
export interface JudgeThresholds { join: number; suggest: number }
export const MAX_CANDIDATE_REQUESTS: number;
export const MAX_DECISION_BODY_BYTES: number;
export const JEV_MODEL: string;
export const OPENROUTER_DECISIONS_URL: string;
export const TYPESAFE_BASE_URL: string;
export const TYPESAFE_JEV_MODEL: string;
export const DREX_BASE_URL: string;
export const DREX_MODEL: string;
export const DREX_CLIENT_NAME: string;
/** This package's version, from the build's define or package.json. */
export function packageVersion(): string;

/** One conversation as Jev was measured with it: its worktree, start, first prompts and the titles the agent recorded. */
export interface ConversationContext { worktree: string | null; started: string | null; asks: string[]; agent_recorded: string[] }
export interface JudgedConversation {
  conversationKey: string;
  openingAsk?: string | null;
  context: ConversationContext;
  /** Code links naming this conversation (grouping-input's proposedLinks), with the requests their other members are in. */
  links?: Array<{ kind: string; conversations: string[]; evidence: string; groups: string[] }>;
}
export interface JudgedRequest { groupId: string; title: string; anchor: string; context: ConversationContext & { title: string } }
/** A judge's raw pick: the request it continues (null for none) and how sure the judge is. */
export interface JudgePick { requestId: string | null; confidence: number; evidence: string }
export type JudgeBand = 'join' | 'suggest' | 'new';
export interface JudgeVerdict extends JudgePick { judge: string; band: JudgeBand; rejected?: string }
export interface RequestJudge { name: string; thresholds?: JudgeThresholds; judge(conversation: JudgedConversation, openRequests: JudgedRequest[]): Promise<JudgePick | null> }
export interface JevAnswer { answers: Record<string, any>; model?: string; usage?: unknown }
/** A decision model's client: Jev (CMEM Pro gateway, OpenRouter or api.typesafe.ai) or Drex (console.nace.ai); `label` starts its error messages. */
export interface JevClient { name: 'jev' | 'drex'; label?: 'Jev' | 'Drex'; url: string; model: string; thresholds?: JudgeThresholds; decide(state: unknown, questions: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<JevAnswer> }
export type DecisionClient = JevClient;

export function answerOf(result: JevAnswer, id: string, type: string, label?: string): any;
export const rulesJudge: RequestJudge;
export function jevJudge(client: JevClient): RequestJudge;
export function decisionJudge(client: DecisionClient): RequestJudge;
export function jevClient(options: { url: string; apiKey: string; model?: string | null; fetchImpl?: typeof fetch }): JevClient;
/** `claude-mem/<version>`, the X-Nace-Client and User-Agent every Drex call carries. */
export function drexClientHeader(version?: string): string;
export function drexClient(options: { apiKey: string; baseUrl?: string; model?: string; fetchImpl?: typeof fetch; version?: string }): DecisionClient;
export function drexClientFromSettings(settings: object | null | undefined, options?: { fetchImpl?: typeof fetch }): DecisionClient | null;
/** Jev on TypeSafe's own API with CLAUDE_MEM_TYPESAFE_API_KEY, whatever the observer provider. */
export function typesafeJevClientFromSettings(settings: object | null | undefined, options?: { fetchImpl?: typeof fetch }): JevClient | null;
/** What CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER names (`drex`, or `typesafe` for Jev on TypeSafe's own API), else Jev as jevClientFromSettings gives it. */
export function decisionClientFromSettings(settings: object | null | undefined, options?: { credential?: (name: string) => string | undefined; fetchImpl?: typeof fetch; persistedBaseUrl?: unknown; env?: NodeJS.ProcessEnv }): DecisionClient | null;
export function configuredDecisionClient(settingsPath?: string): DecisionClient | null;
export function jevClientFromSettings(settings: object | null | undefined, options?: { credential?: (name: string) => string | undefined; fetchImpl?: typeof fetch; persistedBaseUrl?: unknown; env?: NodeJS.ProcessEnv }): JevClient | null;
/** The Jev judge this install can use, or null (then only code links route and the grouping agent decides the rest). */
export function configuredJudge(settingsPath?: string): RequestJudge | null;
export function bandFor(confidence: number, thresholds?: Partial<JudgeThresholds>): JudgeBand;
export function contextReader(database: LedgerDatabase): (conversationKey: string, hints?: { project?: string | null; startedAt?: string | null }) => ConversationContext;
export function judgeConversation(conversation: JudgedConversation, openRequests: JudgedRequest[], judge: RequestJudge): Promise<JudgeVerdict | null>;

export interface RoutedConversation {
  conversationKey: string; root: string | null; openingAsk: string | null; band: JudgeBand; judge: string; confidence: number; evidence: string;
  requestId: string; requestTitle: string; suggestedRequestId?: string; suggestedRequestTitle?: string;
}
export interface RoutingPlan {
  days: number; judges: string[]; applied: boolean;
  counts: { joined: number; suggested: number; new: number; unplaced: number };
  routed: RoutedConversation[];
  unplaced: Array<{ conversationKey: string; root: string | null; openingAsk: string | null; reason: string }>;
}
export function routeUndecided(options: { dir?: string; database: LedgerDatabase; judge?: RequestJudge | null; now?: number; days?: number; apply?: boolean;
  /** Reads each root's grouping input elsewhere (the refresh job's reader thread, #7003); absent: read on this thread. */
  readGroupingInput?: ((request: { ledger: { groups: Record<string, any>; progress: Record<string, any>; agentWrittenPromptIds?: Set<number> | null }; sinceEpoch: number; skip: string[] }) => Promise<import('./request-groups.mjs').GroupingInput>) | null }): Promise<RoutingPlan>;
export function decideSuggestion(options: { dir: string; database: LedgerDatabase; conversationKey: string; action: 'join' | 'not-this'; now?: number; writeGroups?: (groups: unknown) => void; ledger?: any; resolution?: { suggestion: any; groupKeys: string[] } }): { status: 'joined' | 'declined'; requestId: string | null } | null;

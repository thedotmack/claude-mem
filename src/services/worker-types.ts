import type { ObservationProvenance } from '../shared/observation-provenance.js';
import type { MediaManifest } from '../shared/media-contract.js';

import type { Response } from 'express';
import type { PaidSendBudget } from './worker/paid-send-budget.js';
import type { TransientRecoveryMessageSource } from './worker/session/TransientRecoveryQueue.js';
import type { ClaudeCredential } from '../shared/quota-cooldown.js';
import type { MediaAttachmentRef, MediaFailureDescriptor } from '../shared/media-contract.js';

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  /**
   * Set on a generation's init or continuation prompt (openObserverGeneration).
   * HTTP providers send its instructions as the system message (#3868).
   */
  framing?: boolean;
}

/** Who picked a session's mode: the project's `.claude-mem.json`, or a GStack command. */
export type SessionModeSource = 'project' | 'gstack';

export interface ActiveSession {
  /** Observer context can carry earlier app results into an ordinary edit. */
  teamFilingBlocked?: boolean;
  sessionDbId: number;
  contentSessionId: string;      
  memorySessionId: string | null; 
  project: string;
  platformSource: string;
  userPrompt: string;
  abortController: AbortController;
  generatorPromise: Promise<void> | null;
  lastPromptNumber: number;
  /** The reply the newest summary request was for; see SessionManager.isLastSummarized. */
  lastSummarized?: { promptNumber: number; reply: string };
  startTime: number;
  cumulativeInputTokens: number;   
  cumulativeOutputTokens: number;  
  earliestPendingTimestamp: number | null;  
  claimedMessageIds: number[];
  conversationHistory: ConversationMessage[];  
  currentProvider: 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible' | null;
  /**
   * Claude account (config-dir profile key) the latest Claude generator was
   * spawned under. Its env, and so its billing account, is fixed at spawn, so
   * a quota refusal it hits is armed under this account even if the setting
   * changed while it ran.
   */
  observerProfile?: string;
  /**
   * The credential the latest Claude generator was spawned with; fixed at spawn
   * like observerProfile. Unset for a gateway token, which is neither.
   */
  observerAuth?: ClaudeCredential;
  /**
   * Why the latest Claude generator was spawned with no login it could use
   * (#6319), else null. Fixed at spawn like observerAuth; GeneratorRunner
   * words a "Not logged in" reply with it.
   */
  unusableClaudeLoginReason?: string | null;
  /**
   * The credential admission runs this session on while the primary one's
   * quota breaker holds (CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD), else null.
   * Cleared on every normal admission, so a recovered primary is used again.
   */
  claudeAuthOverride?: ClaudeCredential | null;
  /**
   * The provider the current run stands in for when dispatch routed around it
   * (the provider fallback), else null/undefined. A stand-in that is refused
   * must not strand the work: the primary takes it back once it recovers.
   */
  fallbackFrom?: 'claude' | 'gemini' | 'openrouter' | 'codex' | 'openai-compatible' | null;
  consecutiveRestarts: number;
  /**
   * Rejected replies (neither observation/summary XML nor the
   * `<skip_summary />` sentinel) to the batch named by `invalidOutputBatchKey`.
   * The first earns the batch one retry in a fresh generation; the second drops
   * it with an error (OutputRecovery). A skip is a valid answer and is never
   * counted, so skip acknowledgements cannot accumulate the respawn debt this
   * counter once caused. Hard rejections (overflow, quota, auth, transport) are
   * not counted here either; they pause on their own terms.
   */
  consecutiveInvalidOutputs: number;
  /** The claimed message ids `consecutiveInvalidOutputs` counts against. */
  invalidOutputBatchKey?: string | null;
  /** Billed provider output failures in a row, across batches. A valid answer resets it (OutputRecovery). */
  consecutiveProviderOutputFailures?: number;
  /**
   * Replies in a row that drifted off the observation schema and were salvaged
   * (#3461). Reaching ResponseProcessor's limit ends the generation so the next
   * one starts clean; a clean reply resets it.
   */
  consecutiveSchemaDrifts?: number;
  /** Set by a drifted reply: the next observation prompt restates the schema once. */
  observerSchemaReminder?: boolean;
  /**
   * Consecutive "prompt too long" rejections on this session's conversation.
   *
   * Unlike a skip, an overflow rejection is not a no-op: the conversation has
   * outgrown the model's context window and every later request re-sends it at
   * full cost and fails identically. Counting these drives conversation recycle
   * and, if recycling does not help, a hard pause (#3800).
   */
  consecutiveContextOverflows: number;
  /**
   * Epoch ms until which observer restarts are withheld after recycling failed
   * to produce a conversation that fits. Without this gate the next captured
   * tool call spawns a generator that can only abort on the same budget check.
   */
  overflowPausedUntilMs?: number;
  /**
   * Consecutive generations that ended because a prompt went unanswered
   * ('transport:response_stall'). Bounds their automatic resume; reset when a
   * queued-work turn is answered (#4066).
   */
  consecutiveResponseStalls?: number;
  /**
   * Epoch ms at which the response-stall pacer spent its bounded resumes and
   * scheduled none (#5405). Its buffered work is discarded at that moment, so
   * nothing waits on it; cleared when any generator starts. Reported by
   * /api/processing-status; nothing resumes on it.
   */
  stallResumesExhaustedAt?: number;
  /**
   * Consecutive Claude generations whose SDK stream ended or broke without a
   * result ('transport:sdk_eof' / 'transport:sdk_stream'). Reported in
   * observer health once it reaches MAX_CONSECUTIVE_SDK_STREAM_EXITS; reset
   * when a queued-work turn is answered.
   */
  consecutiveSdkStreamExits?: number;
  /**
   * Set once an upstream rejected the observer's thinking param with an
   * invalid-request error (always-thinking gateway, #4732): every later
   * generation on this session builds its SDK options with the thinking field
   * stripped, instead of re-sending a request the gateway will refuse again.
   * Not reset for the life of the session — a gateway that refused the param
   * once keeps refusing it.
   */
  observerThinkingStripped?: boolean;
  /**
   * Consecutive rate-limit pauses this session resumed from on its own, after
   * the provider's Retry-After. Bounds those resumes before the provider
   * breaker takes over; reset when a queued-work turn is answered.
   */
  consecutiveRateLimitResumes?: number;
  /**
   * Consecutive unattended resumes — transport backoff, rate-limit
   * Retry-After, or the move to the Anthropic plan after a cmem fallback —
   * scheduled while memory is on the cmem gateway. Bounds them at
   * MAX_UNATTENDED_GATEWAY_RESUMES (plan tokens); reset when a queued-work turn
   * is answered.
   */
  consecutiveUnattendedGatewayResumes?: number;
  /**
   * The paid-send allowance of the batch most recently sent (paid-send-budget.ts),
   * shared by withRetry, transport resumes, stall resumes and Codex retries.
   * Spent, the batch is parked instead of resent.
   */
  paidSendBudget?: PaidSendBudget;
  /**
   * Run-scoped paid-send budget for explicit observer recovery runs.
   * Takes precedence over per-batch budgets (including init, condensation, and
   * summary turns) and is never replaced when claimed batch heads change.
   */
  fixedPaidSendBudget?: PaidSendBudget;
  /**
   * True for transient off-map observer recovery sessions that must never touch
   * SessionManager's live maps/buffer or schedule automatic resumes/fallbacks.
   */
  isTransientRecovery?: boolean;
  /**
   * Failure reason recorded by GeneratorRunner when a transient recovery
   * generation exits on a non-budget failure (quota, auth, rate limit,
   * unavailable, stall, or error).
   */
  recoveryFailureReason?: string | null;
  /**
   * Isolated RAM-only message source for transient recovery runs, read in
   * priority by observer providers and ResponseProcessor instead of SessionManager.
   */
  transientMessageSource?: TransientRecoveryMessageSource;
  /**
   * The delayed resume a response stall scheduled. Any generator start cancels
   * it and session teardown clears it, so a stale timer never restarts a
   * session a newer generation paused, or one that is gone.
   */
  stallResumeTimer?: ReturnType<typeof setTimeout>;
  /**
   * The resume a pause scheduled for itself: after a rate limit's Retry-After,
   * or at once after a cmem fallback or a recycle. The periodic sweep leaves
   * the session to it while it is pending, and any generator start cancels it.
   */
  scheduledResumeTimer?: ReturnType<typeof setTimeout>;
  forceInit?: boolean;
  idleTimedOut?: boolean;  
  lastGeneratorActivity: number;
  modelOverride?: string;
  /**
   * Set when tier routing put this generator on CLAUDE_MEM_TIER_SIMPLE_MODEL.
   * The model is fixed for the generator's lifetime, so it ends at the next
   * message that is not a simple-tool observation and a fresh one picks the
   * tier again (#4963).
   */
  simpleTierRun?: boolean;
  lastSummaryStored?: boolean;
  pendingAgentId?: string | null;
  pendingAgentType?: string | null;
  abortReason?: 'idle' | 'shutdown' | 'overflow' | 'restart-guard' | 'quota' | 'provider_switch' | string | null;
  /** Why buffered work was last parked after a generator exit. */
  pausedReason?: string | null;
  /**
   * Set when dispatch selects a provider other than the one the running
   * generator uses (the primary is back after a fallback, or settings
   * changed). The generator ends at its next message boundary, before it
   * sends again, and a fresh one starts on the selected provider.
   */
  providerSwitchPending?: boolean;
  /**
   * Mode id this session's observer uses in place of the global
   * CLAUDE_MEM_MODE: from the project's `.claude-mem.json`, or `code--gstack`
   * once the session runs GStack. Live session state only, never persisted;
   * the next session-init or GStack command sets it again.
   */
  modeOverride?: string;
  /** Where `modeOverride` came from. The project file always wins. */
  modeSource?: SessionModeSource;
  /**
   * Set when `modeOverride` changes while a generator runs. The generator
   * ends at its next message boundary, like a provider switch, and the fresh
   * one starts with the new mode's prompts. Nothing buffered is dropped.
   */
  modeSwitchPending?: boolean;
  respawnTimer?: ReturnType<typeof setTimeout>;
  /** When the latest compression prompt was dispatched to the model — telemetry compression_ms. */
  lastPromptSentAt?: number | null;
  /** Real token usage and provider-reported cost from the latest model response (never estimated) — telemetry tokens_input/output/cost_usd. */
  lastUsage?: { input: number; output: number; costUsd?: number } | null;
  /** What triggered the running generator ('init' | 'ingest' | 'summarize') — telemetry hook. */
  lastGeneratorSource?: string;
  /** Model id resolved when the generator started — error-path telemetry, where no response model exists. */
  lastModelId?: string;
  /** Model the OBSERVED IDE session is running (from its transcript) — telemetry observed_model. Not the observer model. */
  observedModel?: string;
  /**
   * Endpoint-ready observer model id sent by the host on session-init. Live
   * session state only: never persisted, and optional so a session can exist
   * without a host-supplied id. Not modelOverride (Claude-only tier routing)
   * and not observedModel (telemetry of the IDE's own model).
   */
  observerModel?: string;
  /**
   * Host provider id that selected `observerModel` (OpenCode's `providerID`).
   * Live session state only: a map key, never an endpoint model name and never
   * a credential. Ignored unless the session-model opt-in is on.
   */
  observerProvider?: string;
  /** Billing posture of the observed Claude Code session (closed enum, see observed-billing.ts) — telemetry observed_billing. */
  observedBilling?: string;
  /**
   * The CLAUDE_CONFIG_DIR this observed session exported, or null for Claude
   * Code's default login. Live only: set from the hook when
   * CLAUDE_MEM_OBSERVER_ACCOUNT=session; undefined means the opt-in is off (or
   * an older hook sent no marker) and the worker-wide account applies.
   */
  observerClaudeConfigDir?: string | null;
  /** Whether the OpenRouter provider targets openrouter.ai or a custom OpenAI-compatible gateway — telemetry endpoint_class. */
  endpointClass?: 'openrouter' | 'custom';
  /**
   * The observer model's context window in tokens, resolved once per
   * generation at generator start (#3625). The generation budget and the
   * per-field cap scale with it.
   */
  observerContextWindowTokens?: number;
  /**
   * The context the model actually read on the last answered turn of this
   * generation, in tokens, as the provider reported it: the Claude result
   * frame's input + cache writes + cache reads, or an HTTP provider's prompt
   * tokens. Unlike the character proxy it counts the system prompt and tool
   * schemas a provider adds. Reset at every generation start; an init turn's
   * reading is never recorded (#2957).
   */
  lastContextTokens?: number;
  /**
   * Random id of the current observer generation, minted at every generation
   * start (openObserverGeneration), so a recycled or restarted conversation
   * gets a new one. OpenRouter-family requests send it as `trace.trace_id`.
   */
  observerGenerationId?: string;
  /** Prompt already carried by the observer, which can lag behind the host. */
  observerPromptNumber?: number;
  /**
   * The finish reason an HTTP provider reported for the reply about to be
   * processed ('length' / 'MAX_TOKENS' = cut off at the output-token cap).
   * processAgentResponse consumes and clears it, so it never outlives the
   * reply that set it (#3868).
   */
  lastFinishReason?: string | null;
  /**
   * session_compressed properties stashed by ResponseProcessor on the claude
   * path: the streamed assistant message's output_tokens is an early-streaming
   * placeholder, so the event waits for the SDK result message's finalized
   * per-turn usage before ClaudeProvider fires it.
   */
  pendingCompressionEvent?: Record<string, unknown> | null;
  /** Cumulative total_cost_usd from the SDK's latest result message — per-compression cost is the delta between results. */
  lastResultTotalCostUsd?: number | null;
  /**
   * Cumulative cache_read_input_tokens across the session. Kept apart from
   * cumulativeInputTokens because discovery_tokens is the delta of that
   * counter; on a long observer session this is where most of the context the
   * model re-reads shows up, so it is the number that makes resend growth
   * visible.
   */
  cumulativeCacheReadTokens?: number;
  /** SessionEnd requested one Telegram wrap-up after the latest summary lands. */
  telegramWrapupRequestedAt?: number | null;
  /**
   * The prompt number a SessionEnd arrived on while work was still pending, so
   * completion waited for that work (#6892). A later prompt makes it stale.
   */
  sessionEndDeferredAtPromptNumber?: number | null;
  /** One-shot grace timer for a SessionEnd wrap-up request. */
  telegramWrapupTimer?: ReturnType<typeof setTimeout> | null;
}

export interface PendingMessage {
  mcpToolName?: string;
  /** Captured project, frozen before a live session can change checkout. */
  captureProject?: string;
  /** Privacy-checked at ingest, before a newer prompt can replace session.userPrompt. */
  userRequest?: string;
  mediaRefs?: MediaAttachmentRef[];
  mediaEventKey?: string;
  mediaFailures?: MediaFailureDescriptor[];
  type: 'observation' | 'summarize';
  tool_name?: string;
  tool_input?: any;
  tool_response?: any;
  prompt_number?: number;
  cwd?: string;
  last_assistant_message?: string;
  /** Observed host model explicitly reported by this Stop, when available. */
  observedModel?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
  /** Checkout branch at capture (null when detached); branch-scoped memory. */
  branch?: string | null;
  /** Checkout HEAD commit at capture; stamped on the stored rows. */
  commitSha?: string;
}

export interface PendingMessageWithId extends PendingMessage {
  _persistentId: number;
  _originalTimestamp: number;
}

export interface ObservationData {
  mcpToolName?: string;
  captureProject?: string;
  userRequest?: string;
  mediaRefs?: MediaAttachmentRef[];
  mediaEventKey?: string;
  mediaFailures?: MediaFailureDescriptor[];
  tool_name: string;
  tool_input: any;
  tool_response: any;
  prompt_number: number;
  cwd?: string;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
  branch?: string | null;
  commitSha?: string;
}

export interface SSEEvent {
  type: string;
  timestamp?: number;
  [key: string]: any;
}

export type SSEClient = Response;

export interface PaginatedResult<T> {
  items: T[];
  hasMore: boolean;
  offset: number;
  limit: number;
  /** Keyset cursor for the next page (feeds only); null/absent when no older rows remain. */
  nextCursor?: string | null;
}

export interface ViewerSettings {
  sidebarOpen: boolean;
  selectedProject: string | null;
  theme: 'light' | 'dark' | 'system';
}

export interface Observation {
  provenance?: ObservationProvenance;
  id: number;
  memory_session_id: string;
  content_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source: string;
  type: string;
  title: string;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number;
  created_at: string;
  created_at_epoch: number;
  /** Validated `metadata.cmem_media_v1` refs; absent for image-free rows (see media/feed.ts). */
  media?: MediaManifest;
  /** Privacy-safe tool-error qualification projected from `observations.metadata`. */
  hasToolError?: boolean;
  validationIssueCount?: number;
}

export interface Summary {
  id: number;
  session_id: string; 
  project: string;
  merged_into_project?: string | null;
  platform_source: string;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  notes: string | null;
  created_at: string;
  created_at_epoch: number;
}

export interface UserPrompt {
  id: number;
  content_session_id: string;  
  project: string; 
  platform_source: string;
  prompt_number: number;
  prompt_text: string;
  created_at: string;
  created_at_epoch: number;
}

export interface DBSession {
  id: number;
  content_session_id: string;    
  project: string;
  platform_source: string;
  user_prompt: string;
  memory_session_id: string | null;  
  status: 'active' | 'completed' | 'failed';
  started_at: string;
  started_at_epoch: number;
  completed_at: string | null;
  completed_at_epoch: number | null;
}

export type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

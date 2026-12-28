/**
 * Token Savings for the install funnel: how many tokens each coding agent on
 * this machine used in the scan window, read from the agents' own transcripts
 * (read-only, during the setup scan). Formats, as found in real files:
 *
 * - Claude Code: assistant lines carry `message.usage`. One API message is
 *   written once per content block with the same `message.id`, so each id
 *   counts once, keeping its largest recorded usage as the output completes.
 *   Tokens = input + cache creation + cache read + output.
 *   claude-mem's own observer sessions (OBSERVER_SESSIONS_DIR) are not the
 *   person's usage and are left out.
 * - Codex: `event_msg` lines with `payload.type: "token_count"` carry running
 *   `info.total_token_usage` input (including cached input) and output counts.
 *   `total_tokens` can instead hold a synthetic context-window estimate. The
 *   same counters are often repeated, so usage is the sum of their increases.
 * - Gemini CLI: `gemini` messages carry `tokens.total` (input incl. cached,
 *   output, thoughts, tool).
 * - OpenCode: assistant messages carry `tokens` {input, output, reasoning,
 *   cache: {read, write}}.
 * - Antigravity CLI: its history file holds only typed prompts, and its
 *   conversations are binary protobuf records; no readable token counts.
 *
 * The persona needs a complete window (DATA-CONTRACT.md, revision 09): the
 * person's agent history starts at or before the window start, and no agent
 * deletes transcripts sooner than the window (Claude Code `cleanupPeriodDays`).
 * The efficiency percent comes only from claude-mem's own observations,
 * through calculateTokenEconomics; with no observations it is omitted.
 */

import { Database } from 'bun:sqlite';
import { createHash } from 'crypto';
import { homedir } from 'os';
import { basename, dirname, join } from 'path';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { OBSERVER_SESSIONS_DIR } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { streamRows } from '../sqlite/stream-rows.js';
import { CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH, cwdToDashed } from '../context/ObservationCompiler.js';
import { calculateTokenEconomics, combineTokenEconomics, type ObservationTokenFields } from '../context/TokenCalculator.js';
import type { TokenEconomics } from '../context/types.js';
import { PROMPT_SCAN_WINDOW_DAYS } from './index.js';
import { claudeConfigDirectory, codexForkThreadId, createPromptReaders, isoToEpochMs, openCodeHistoryLayout, parseLine, readGeminiActivity, readLines, type PromptAgentId, type TranscriptSource } from './readers.js';

export type UsageCoverage = 'complete' | 'partial' | 'none';
export type UsagePersona = 'Cracked Dev' | 'Heavy AI User' | 'Medium AI User' | 'Light AI User';

/** DATA-CONTRACT.md (revision 09): complete-30-day whole-agent thresholds, lowest first. */
export const USAGE_PERSONA_THRESHOLDS: Array<{ persona: UsagePersona; minTokens: number }> = [
  { persona: 'Light AI User', minTokens: 0 },
  { persona: 'Medium AI User', minTokens: 10_000_000 },
  { persona: 'Heavy AI User', minTokens: 50_000_000 },
  { persona: 'Cracked Dev', minTokens: 150_000_000 },
];

export function personaFor(tokens: number): UsagePersona {
  return USAGE_PERSONA_THRESHOLDS.filter(threshold => tokens >= threshold.minTokens).at(-1)!.persona;
}

export interface AgentTokenUsage {
  id: PromptAgentId;
  label: string;
  detected: boolean;
  /** False when the agent's transcripts carry no token counts (Antigravity CLI). */
  recordsTokens: boolean;
  /** Tokens used inside the window. */
  tokens: number;
  /** The agent's records reach back to the window start (older transcripts exist, or a record at or before it). */
  historyStartsBeforeWindow: boolean;
  /** The earliest token record read, including older Gemini snapshots used to resolve copied responses. */
  firstRecordAt: string | null;
  /** The agent deletes transcripts sooner than the window lasts. */
  retentionShorterThanWindow: boolean;
  skippedSources: number;
}

export interface SetupTokenUsage {
  windowStart: string;
  windowDays: number;
  agents: AgentTokenUsage[];
  /** Tokens of every agent that records them. */
  totalTokens: number;
  coverage: UsageCoverage;
  /** Only for a complete window. */
  persona: UsagePersona | null;
  /** calculateTokenEconomics().savingsPercent over claude-mem's observations; null without observation history. */
  efficiencyPercent: number | null;
  observations: number;
}

export interface TokenUsageScanOptions {
  sinceEpochMs: number;
  windowDays?: number;
  homeDirectory?: string;
  agents?: PromptAgentId[];
  /** Claude Code working directories whose sessions are not the person's (default: claude-mem's observer sessions). */
  excludedClaudeCwds?: string[];
}

interface UsageTally {
  tokens: number;
  firstRecordAt: number | null;
}

function tally(usage: UsageTally, at: number | null, tokens: number, sinceEpochMs: number): void {
  if (at === null) return;
  if (usage.firstRecordAt === null || at < usage.firstRecordAt) usage.firstRecordAt = at;
  if (at >= sinceEpochMs && tokens > 0) usage.tokens += tokens;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

function claudeRetentionDays(homeDirectory: string): number {
  try {
    const days = readJsonFileWithBom<{ cleanupPeriodDays?: unknown }>(join(claudeConfigDirectory(homeDirectory), 'settings.json')).cleanupPeriodDays;
    return typeof days === 'number' ? days : 30;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('IMPORT', 'Could not read Claude Code settings.json', { error: String(error) });
    return 30;
  }
}

interface UsageReader {
  read(sources: TranscriptSource[], sinceEpochMs: number, usage: UsageTally, skip: (source: TranscriptSource, error: unknown) => void): Promise<void>;
  retentionDays?(homeDirectory: string): number;
}

function claudeCodeUsage(): UsageReader {
  return {
    retentionDays: claudeRetentionDays,
    async read(sources, sinceEpochMs, usage, skip) {
      const messages = new Map<string, { at: number; tokens: number }>();
      for (const source of sources) {
        try {
          for await (const line of readLines(source.path)) {
            if (!line.includes('"usage"') || !/"type"\s*:\s*"assistant"/.test(line)) continue;
            const record = parseLine(line);
            const message = record?.message;
            if (record?.type !== 'assistant' || !message?.usage) continue;
            const key = typeof message.id === 'string' && message.id ? message.id : `${record.requestId ?? ''}\u0000${record.uuid ?? ''}`;
            const at = isoToEpochMs(record.timestamp);
            if (at === null) continue;
            const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = message.usage;
            const tokens = count(input_tokens) + count(cache_creation_input_tokens) + count(cache_read_input_tokens) + count(output_tokens);
            const previous = messages.get(key);
            // A later content block can carry the completed output count. Keep
            // one whole usage total, not a sum of repeated blocks or per-field
            // maxima, and do not let a copied early block lower that count.
            messages.set(key, { at: Math.min(previous?.at ?? at, at), tokens: Math.max(previous?.tokens ?? 0, tokens) });
          }
        } catch (error) { skip(source, error); }
      }
      for (const message of messages.values()) tally(usage, message.at, message.tokens, sinceEpochMs);
    },
  };
}

/** Actual usage fields exclude Codex's synthetic full-window/history estimates. */
function codexReportedTokens(usage: { input_tokens?: unknown; output_tokens?: unknown; total_tokens?: unknown } | null | undefined): number {
  if (typeof usage?.input_tokens === 'number' && typeof usage?.output_tokens === 'number') {
    // Cached input and reasoning output are subsets, not additional usage.
    return count(usage.input_tokens) + count(usage.output_tokens);
  }
  // Preserve older records that carry only total_tokens.
  return count(usage?.total_tokens);
}

const codexUsage: UsageReader = {
  async read(sources, sinceEpochMs, usage, skip) {
    for (const source of sources) {
      try {
        let previousTotal: number | null = null;
        let ownThreadId: string | null = null;
        let sawSessionMeta = false;
        let awaitingForkSettings = false;
        for await (const line of readLines(source.path)) {
          if (!line.includes('"token_count"') && !line.includes('"session_meta"')
            && !line.includes('"thread_settings_applied"')) continue;
          const record = parseLine(line);
          if (record?.type === 'session_meta' && !sawSessionMeta) {
            sawSessionMeta = true;
            const id = record.payload?.id;
            if (typeof id === 'string' && id) {
              ownThreadId = id;
              // These creator versions persist a child-owned startup snapshot
              // before any child turn. Resume retains the original header, so
              // an older fork's later upgrade snapshot must not erase its usage.
              awaitingForkSettings = codexForkThreadId(record.payload) !== null;
            }
            continue;
          }
          if (awaitingForkSettings && record?.type === 'event_msg'
            && record.payload?.type === 'thread_settings_applied'
            && record.payload.thread_id === ownThreadId) {
            // Copied fork history is re-timestamped when written. This
            // snapshot ends that inherited prefix; retain its counter as the
            // baseline, but only later increments belong to the child.
            awaitingForkSettings = false;
            continue;
          }
          const info = record?.payload?.type === 'token_count' ? record.payload.info : null;
          if (record?.type !== 'event_msg' || typeof info?.total_token_usage?.total_tokens !== 'number') continue;
          const total = codexReportedTokens(info.total_token_usage);
          // The first count in a file may continue an earlier session's running total; only its own turn is new.
          const increase = previousTotal === null ? codexReportedTokens(info.last_token_usage) : Math.max(0, total - previousTotal);
          previousTotal = total;
          if (!awaitingForkSettings) tally(usage, isoToEpochMs(record.timestamp), increase, sinceEpochMs);
        }
      } catch (error) { skip(source, error); }
    }
  },
};

const geminiCliUsage: UsageReader = {
  async read(sources, sinceEpochMs, usage, skip) {
    const messagesByIdentity = new Map<string, { at: number; tokens: number }>();
    for (const source of sources) {
      try {
        const chat = await readGeminiActivity(source);
        if (!chat) continue;
        const { header, messages } = chat;
        const sessionKey = typeof header.sessionId === 'string' && header.sessionId
          ? header.sessionId : source.path.replace(/\.jsonl?$/, '');
        for (const message of messages) {
          if (message?.type !== 'gemini' || !message.tokens) continue;
          const at = isoToEpochMs(message.timestamp);
          if (at === null) continue;
          // A resumed session can keep both JSON and JSONL copies. Native IDs
          // retain their global identity; legacy records use the shared session,
          // timestamp and payload rather than the storage extension. Hashing
          // keeps large response text out of the scan's identity set.
          const identity = typeof message.id === 'string' && message.id
            ? ['native', message.id]
            : ['legacy', sessionKey, at, message.content ?? null, message.toolCalls ?? null];
          const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
          const { total, input, output, thoughts, tool } = message.tokens;
          const tokens = typeof total === 'number' ? count(total) : count(input) + count(output) + count(thoughts) + count(tool);
          const previous = messagesByIdentity.get(key);
          messagesByIdentity.set(key, { at: Math.min(previous?.at ?? at, at), tokens: Math.max(previous?.tokens ?? 0, tokens) });
        }
      } catch (error) { skip(source, error); }
    }
    for (const message of messagesByIdentity.values()) tally(usage, message.at, message.tokens, sinceEpochMs);
  },
};

const openCodeUsage: UsageReader = {
  async read(sources, sinceEpochMs, usage, skip) {
    for (const source of sources) {
      try {
        const database = new Database(source.path, { readonly: true });
        try {
          const layout = openCodeHistoryLayout(database);
          const queries: string[] = [];
          if (layout.legacy) queries.push(`SELECT m.time_created AS createdAt, json_extract(m.data, '$.tokens') AS tokens
            FROM message m WHERE json_extract(m.data, '$.role') = 'assistant'
            ${layout.current ? 'AND NOT EXISTS (SELECT 1 FROM session_message current WHERE current.id = m.id)' : ''}`);
          if (layout.current) queries.push(`SELECT m.time_created AS createdAt, json_extract(m.data, '$.tokens') AS tokens
            FROM session_message m
            ${layout.forkBoundary ? 'LEFT JOIN session_v2 s ON s.id = m.session_id' : ''}
            WHERE m.type = 'assistant'
            ${layout.forkBoundary ? 'AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)' : ''}`);
          // The database contains the whole agent history. Consume one row at
          // a time so counting usage does not retain every token payload.
          const rows = streamRows(database.prepare(queries.join('\nUNION ALL\n'))) as Iterable<{ createdAt: number; tokens: string | null }>;
          for (const row of rows) {
            const tokens = row.tokens ? parseLine(row.tokens) : null;
            if (!tokens) continue;
            tally(usage, row.createdAt, count(tokens.input) + count(tokens.output) + count(tokens.reasoning) + count(tokens.cache?.read) + count(tokens.cache?.write), sinceEpochMs);
          }
        } finally {
          database.close();
        }
      } catch (error) { skip(source, error); }
    }
  },
};

/** Reads each agent's token counts for the window. Read-only; an unreadable file is skipped, logged and counted. */
export async function scanTokenUsage(options: TokenUsageScanOptions): Promise<{ windowStart: string; windowDays: number; agents: AgentTokenUsage[] }> {
  const homeDirectory = options.homeDirectory ?? homedir();
  const windowDays = options.windowDays ?? PROMPT_SCAN_WINDOW_DAYS;
  const excludedPrefixes = (options.excludedClaudeCwds ?? [OBSERVER_SESSIONS_DIR])
    .map(cwd => cwdToDashed(cwd).slice(0, CLAUDE_PROJECT_DIR_NAME_MAX_LENGTH));
  const usageReaders: Partial<Record<PromptAgentId, UsageReader>> = {
    'claude-code': claudeCodeUsage(), codex: codexUsage, 'gemini-cli': geminiCliUsage, opencode: openCodeUsage,
  };
  const agents: AgentTokenUsage[] = [];
  for (const reader of createPromptReaders().filter(entry => !options.agents || options.agents.includes(entry.id))) {
    const { detected, sources } = reader.locate(homeDirectory);
    // Observer history is neither personal usage nor evidence that the person's
    // history covers the window, including files too old to read for tokens.
    const usageSources = reader.id === 'claude-code' ? sources.filter(source => {
      const projectFolder = basename(source.holdsPrompts ? dirname(source.path) : dirname(dirname(dirname(source.path))));
      // SDK children work in observer-sessions/<id>. Long names retain only
      // the encoded prefix; their hash changes with each child's working directory.
      return !excludedPrefixes.some(prefix => projectFolder === prefix || projectFolder.startsWith(`${prefix}-`));
    }) : sources;
    const usageReader = usageReaders[reader.id];
    const usage: UsageTally = { tokens: 0, firstRecordAt: null };
    let skippedSources = 0;
    if (usageReader) {
      // Gemini can copy an old native response into a newly modified transcript
      // with a later timestamp. Its original snapshot must reach identity resolution.
      const selectedSources = reader.id === 'gemini-cli' ? usageSources : usageSources.filter(source => source.mtimeMs >= options.sinceEpochMs);
      await usageReader.read(selectedSources, options.sinceEpochMs, usage, (source, error) => {
        skippedSources++;
        logger.warn('IMPORT', 'Skipped an unreadable transcript while counting tokens', { path: source.path, reason: error instanceof Error ? error.message : String(error) });
      });
    }
    // A nested Gemini file is only a candidate until its header is checked.
    // Let the child's actual token records establish coverage, not a backup's mtime.
    const olderSources = usageSources.some(source => source.mtimeMs < options.sinceEpochMs
      && (reader.id !== 'gemini-cli' || source.holdsPrompts));
    agents.push({
      id: reader.id, label: reader.label, detected, recordsTokens: !!usageReader, tokens: usage.tokens,
      historyStartsBeforeWindow: !!usageReader && (olderSources || (usage.firstRecordAt !== null && usage.firstRecordAt <= options.sinceEpochMs)),
      firstRecordAt: usage.firstRecordAt === null ? null : new Date(usage.firstRecordAt).toISOString(),
      retentionShorterThanWindow: (usageReader?.retentionDays?.(homeDirectory) ?? Infinity) < windowDays,
      skippedSources,
    });
  }
  return { windowStart: new Date(options.sinceEpochMs).toISOString(), windowDays, agents };
}

/** calculateTokenEconomics over every observation, in batches so the whole history is never held at once. */
export function observationTokenEconomics(rows: Iterable<ObservationTokenFields>, batchSize = 1000): TokenEconomics {
  const parts: TokenEconomics[] = [];
  let batch: ObservationTokenFields[] = [];
  for (const row of rows) {
    batch.push(row);
    if (batch.length === batchSize) { parts.push(calculateTokenEconomics(batch)); batch = []; }
  }
  parts.push(calculateTokenEconomics(batch));
  return combineTokenEconomics(parts);
}

/** The Token Savings result: total, coverage, and persona and percent only where the data supports them. */
export function summarizeTokenUsage(
  scan: { windowStart: string; windowDays: number; agents: AgentTokenUsage[] },
  economics: TokenEconomics | null,
): SetupTokenUsage {
  const measured = scan.agents.filter(agent => agent.detected && agent.recordsTokens);
  const totalTokens = measured.reduce((sum, agent) => sum + agent.tokens, 0);
  const shortRetention = measured.some(agent => agent.retentionShorterThanWindow && agent.firstRecordAt !== null);
  // Successfully read history can establish the window start, but it cannot
  // make the totals complete when another supported source failed to read.
  const hasReadFailures = measured.some(agent => agent.skippedSources > 0);
  const coverage: UsageCoverage = totalTokens === 0 ? 'none'
    : !shortRetention && !hasReadFailures && scan.windowDays === PROMPT_SCAN_WINDOW_DAYS && measured.some(agent => agent.historyStartsBeforeWindow) ? 'complete'
      : 'partial';
  const hasHistory = !!economics && economics.totalObservations > 0 && economics.totalDiscoveryTokens > 0 && economics.savingsPercent > 0;
  return {
    ...scan,
    totalTokens,
    coverage,
    persona: coverage === 'complete' ? personaFor(totalTokens) : null,
    efficiencyPercent: hasHistory ? economics!.savingsPercent : null,
    observations: economics?.totalObservations ?? 0,
  };
}

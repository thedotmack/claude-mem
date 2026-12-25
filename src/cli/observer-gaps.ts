// SPDX-License-Identifier: Apache-2.0

/**
 * CLI handler for `claude-mem observer gaps`.
 *
 * Opens the SQLite database strictly in `{ readonly: true }` mode so it never
 * runs migrations, never mutates mtime, and works even when the worker is
 * stopped. Note: because this CLI runs out-of-process, it cannot observe live
 * worker `inFlightToolUseIds` (> 5 min in-flight requests are only visible to
 * the live loopback HTTP route `GET /api/observer/gaps`).
 */

import { Database } from 'bun:sqlite';
import { existsSync } from 'fs';
import { SettingsDefaultsManager, type SettingsDefaults } from '../shared/SettingsDefaultsManager.js';
import { localApiTokenHeadersFor } from '../shared/local-api-token.js';
import { formatHostForUrl } from '../shared/worker-url.js';
import { paths } from '../shared/paths.js';
import { logger } from '../utils/logger.js';
import {
  DEFAULT_RECOVERY_MAX_PAID_SENDS,
  HARD_CAP_RECOVERY_MAX_PAID_SENDS,
  inspectSessionObserverCoverage,
  summarizeObserverGaps,
  type RecoveryManifest,
} from '../services/sqlite/observer-coverage.js';
import {
  isRecoveryRunActive,
  isRecoveryRunSuccessful,
  RECOVERY_RUN_STATUS_LABELS,
  type RecoveryRunSnapshot,
} from '../services/worker/observer-recovery.js';
import { gapsQuerySchema, type GapsQuery } from '../services/worker/observer-gaps-query.js';

/** Balances CLI poll responsiveness against loopback traffic; clamped to [1, RECOVERY_POLL_TIMEOUT_MS] when overridden. */
export const RECOVERY_POLL_INTERVAL_MS = 500;
/** Bounds CLI wait time for a recovery run so a stalled worker never hangs the terminal; exits with code 1 on timeout. */
export const RECOVERY_POLL_TIMEOUT_MS = 120_000;

const OBSERVATION_BATCH_SIZE_SETTING_BY_PROVIDER: Partial<Record<string, keyof SettingsDefaults>> = {
  'openai-compatible': 'CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE',
  openrouter: 'CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE',
};

export interface ObserverCommandDeps {
  dbPath?: string;
  settingsPath?: string;
  workerBaseUrl?: string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

type ParsedGapsArgs =
  | { help: true }
  | ({ help: false; json: boolean } & GapsQuery);

const GAPS_USAGE = 'Usage: claude-mem observer gaps [--json] [--source <platform>] [--project <name>] [--session <id>] [--since-ms <epochMs>] [--limit <n>]';

/** Each value option and the GET /api/observer/gaps query field it fills. */
const GAPS_VALUE_OPTIONS: Record<string, keyof GapsQuery> = {
  '--source': 'platformSource',
  '--project': 'project',
  '--session': 'sessionId',
  '--since-ms': 'sinceEpochMs',
  '--limit': 'limit',
};

/**
 * Reads `--json`, `--help`/`-h`, a trailing `--`, and `--name value` or
 * `--name=value` for each value option, taking the value verbatim even when it
 * starts with `-`. Throws
 * on anything else, on a value option given twice or given no value, and on a
 * value GET /api/observer/gaps refuses: the route's own schema judges the
 * values, so the CLI never prints an unfiltered report the route would refuse.
 */
function parseGapsArgs(args: string[]): ParsedGapsArgs {
  let json = false;
  const raw: Partial<Record<keyof GapsQuery, string>> = {};
  const optionOf: Partial<Record<keyof GapsQuery, string>> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--') {
      // End of options: nothing may follow, since the command takes no positional arguments.
      if (i + 1 < args.length) throw new Error(`Unexpected argument: ${args[i + 1]}`);
      break;
    }
    const eq = arg.indexOf('=');
    const option = arg.startsWith('--') && eq > 2 ? arg.slice(0, eq) : arg;
    const field = Object.hasOwn(GAPS_VALUE_OPTIONS, option) ? GAPS_VALUE_OPTIONS[option] : undefined;
    if (!field) {
      if (option === '--json') throw new Error('Option --json takes no value.');
      throw new Error(arg.startsWith('-') ? `Unknown option: ${option}` : `Unexpected argument: ${arg}`);
    }
    let value: string;
    if (option !== arg) {
      value = arg.slice(eq + 1);
    } else if (i + 1 < args.length) {
      value = args[++i];
    } else {
      throw new Error(`Option ${option} needs a value.`);
    }
    if (raw[field] !== undefined) throw new Error(`Option ${option} is given more than once.`);
    raw[field] = value;
    optionOf[field] = option;
  }
  const result = gapsQuerySchema.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue.path[0] as keyof GapsQuery;
    throw new Error(`Invalid ${optionOf[field]} value ${JSON.stringify(raw[field])}: ${issue.message}`);
  }
  return { help: false, json, ...result.data };
}

export type ParsedRecoverArgs =
  | { help: true }
  | {
      help: false;
      session: string;
      platform: string;
      fromPrompt?: number;
      toPrompt?: number;
      maxPaidSends?: number;
      yes: boolean;
      json: boolean;
    };

const RECOVER_USAGE = 'Usage: claude-mem observer recover --session <id> [--platform <src>] [--from <prompt>] [--to <prompt>] [--max-paid-sends <N>] [--yes] [--json]';

type RecoverValueField = 'session' | 'platform' | 'fromPrompt' | 'toPrompt' | 'maxPaidSends';

const RECOVER_VALUE_OPTIONS: Record<string, RecoverValueField> = {
  '--session': 'session',
  '--platform': 'platform',
  '--source': 'platform',
  '--from': 'fromPrompt',
  '--to': 'toPrompt',
  '--max-paid-sends': 'maxPaidSends',
};

const RECOVER_BOOLEAN_OPTIONS = new Set(['--yes', '--json', '--help']);
const RECOVER_SESSION_MAX_LENGTH = 200;
const RECOVER_PLATFORM_MAX_LENGTH = 64;

function parseRecoverIntOption(option: string, raw: string, min: number, max?: number): number {
  const rangeText = max !== undefined ? `between ${min} and ${max}` : `>= ${min}`;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${option} value ${JSON.stringify(raw)}: expected an integer ${rangeText}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
    throw new Error(`Invalid ${option} value ${JSON.stringify(raw)}: expected an integer ${rangeText}.`);
  }
  return value;
}

function parseRecoverStringOption(option: string, raw: string, maxLength: number): string {
  if (raw.length < 1) {
    throw new Error(`Invalid ${option} value ${JSON.stringify(raw)}: must not be empty.`);
  }
  if (raw.length > maxLength) {
    throw new Error(`Invalid ${option} value ${JSON.stringify(raw)}: must be at most ${maxLength} characters.`);
  }
  return raw;
}

/**
 * Reads `--yes`, `--json`, `--help`/`-h`, a trailing `--`, and `--name value`
 * or `--name=value` for each recovery option. Rejects unknown options,
 * positional arguments, duplicate options, missing values (including another
 * `--flag` or `-h` immediately after a space-separated value option), and
 * values outside the recovery preview schema bounds before contacting the
 * worker.
 */
export function parseRecoverArgs(args: string[]): ParsedRecoverArgs {
  let yes = false;
  let json = false;
  const raw: Partial<Record<RecoverValueField, string>> = {};
  const optionOf: Partial<Record<RecoverValueField, string>> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--yes') {
      yes = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--') {
      if (i + 1 < args.length) throw new Error(`Unexpected argument: ${args[i + 1]}`);
      break;
    }
    const eq = arg.indexOf('=');
    const option = arg.startsWith('--') && eq > 2 ? arg.slice(0, eq) : arg;
    const field = Object.hasOwn(RECOVER_VALUE_OPTIONS, option) ? RECOVER_VALUE_OPTIONS[option] : undefined;
    if (!field) {
      if (option !== arg && RECOVER_BOOLEAN_OPTIONS.has(option)) {
        throw new Error(`Option ${option} takes no value.`);
      }
      throw new Error(arg.startsWith('-') ? `Unknown option: ${option}` : `Unexpected argument: ${arg}`);
    }
    let value: string;
    if (option !== arg) {
      value = arg.slice(eq + 1);
    } else {
      const next = args[i + 1];
      if (next === undefined || next === '-h' || next.startsWith('--')) {
        throw new Error(`Option ${option} needs a value.`);
      }
      value = next;
      i += 1;
    }
    if (raw[field] !== undefined) {
      const previous = optionOf[field];
      if (previous && previous !== option) {
        throw new Error(`Option ${option} cannot be combined with ${previous}.`);
      }
      throw new Error(`Option ${option} is given more than once.`);
    }
    raw[field] = value;
    optionOf[field] = option;
  }

  if (raw.session === undefined) {
    throw new Error('Missing required flag --session <id>.');
  }
  const session = parseRecoverStringOption(optionOf.session ?? '--session', raw.session, RECOVER_SESSION_MAX_LENGTH);
  const platform = raw.platform !== undefined
    ? parseRecoverStringOption(optionOf.platform ?? '--platform', raw.platform, RECOVER_PLATFORM_MAX_LENGTH)
    : 'claude-code';
  const fromPrompt = raw.fromPrompt !== undefined
    ? parseRecoverIntOption(optionOf.fromPrompt ?? '--from', raw.fromPrompt, 0)
    : undefined;
  const toPrompt = raw.toPrompt !== undefined
    ? parseRecoverIntOption(optionOf.toPrompt ?? '--to', raw.toPrompt, 0)
    : undefined;
  if (fromPrompt !== undefined && toPrompt !== undefined && fromPrompt > toPrompt) {
    throw new Error(`Invalid --from/--to range: --from (${fromPrompt}) cannot be greater than --to (${toPrompt}).`);
  }
  const maxPaidSends = raw.maxPaidSends !== undefined
    ? parseRecoverIntOption(optionOf.maxPaidSends ?? '--max-paid-sends', raw.maxPaidSends, 1, HARD_CAP_RECOVERY_MAX_PAID_SENDS)
    : undefined;

  return {
    help: false,
    session,
    platform,
    ...(fromPrompt !== undefined ? { fromPrompt } : {}),
    ...(toPrompt !== undefined ? { toPrompt } : {}),
    ...(maxPaidSends !== undefined ? { maxPaidSends } : {}),
    yes,
    json,
  };
}

async function runRecoverSubcommand(args: string[], deps: ObserverCommandDeps): Promise<number> {
  let parsed: ParsedRecoverArgs;
  try {
    parsed = parseRecoverArgs(args);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${RECOVER_USAGE}\n`);
    return 1;
  }
  if (parsed.help) {
    process.stdout.write(`${RECOVER_USAGE}\n`);
    return 0;
  }

  const settingsPath = deps.settingsPath ?? paths.settings();
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const localOrigin = `http://${formatHostForUrl(settings.CLAUDE_MEM_WORKER_HOST)}:${settings.CLAUDE_MEM_WORKER_PORT}`;
  const workerBaseUrl = (deps.workerBaseUrl ?? localOrigin).replace(/\/+$/, '');
  const fileSettings = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
  let authHeaders: Record<string, string> = {};
  try {
    authHeaders = localApiTokenHeadersFor({
      token: fileSettings.CLAUDE_MEM_LOCAL_API_TOKEN,
      workerOrigin: new URL(workerBaseUrl).origin,
      localOrigin: new URL(localOrigin).origin,
      configuredHost: settings.CLAUDE_MEM_WORKER_HOST,
      remoteTokenHost: fileSettings.CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST,
    });
  } catch {
    // Malformed workerBaseUrl fails in fetch below without sending credentials.
  }
  const pollIntervalMs = Math.max(1, Math.min(deps.pollIntervalMs ?? RECOVERY_POLL_INTERVAL_MS, RECOVERY_POLL_TIMEOUT_MS));
  const pollTimeoutMs = Math.max(1, Math.min(deps.pollTimeoutMs ?? RECOVERY_POLL_TIMEOUT_MS, 600_000));

  const requestBody: Record<string, unknown> = {
    session: parsed.session,
    platform: parsed.platform,
    ...(parsed.fromPrompt !== undefined ? { fromPrompt: parsed.fromPrompt } : {}),
    ...(parsed.toPrompt !== undefined ? { toPrompt: parsed.toPrompt } : {}),
    ...(parsed.maxPaidSends !== undefined ? { maxPaidSends: parsed.maxPaidSends } : { maxPaidSends: DEFAULT_RECOVERY_MAX_PAID_SENDS }),
  };

  let preview: RecoveryManifest;
  try {
    const res = await fetch(`${workerBaseUrl}/api/observer/recovery/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify(requestBody),
    });
    if (!res.ok) {
      process.stderr.write(`Observer recovery preview failed (HTTP ${res.status}).\n`);
      return 1;
    }
    preview = (await res.json()) as RecoveryManifest;
  } catch (err) {
    logger.warn('SYSTEM', 'Observer recovery preview could not reach worker', { workerBaseUrl }, err as Error);
    process.stderr.write('Worker is unreachable; start the worker before running observer recover.\n');
    return 1;
  }

  if (!parsed.yes) {
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(preview)}\n`);
    } else {
      process.stdout.write(
        `Recovery preview for ${parsed.session}: ${preview.candidateCount} candidate(s), maxPaidSends=${preview.maxPaidSends}, estimatedPaidSends=${preview.estimatedPaidSends.min}-${preview.estimatedPaidSends.max}. Re-run with --yes to start.\n`,
      );
    }
    return 0;
  }

  if (!parsed.json) {
    process.stdout.write(
      `Starting observer recovery for ${parsed.session}: ${preview.candidateCount} candidate(s), maxPaidSends=${preview.maxPaidSends}.\n`,
    );
  }

  let run: RecoveryRunSnapshot;
  try {
    const res = await fetch(`${workerBaseUrl}/api/observer/recovery/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ ...requestBody, previewToken: preview.previewToken }),
    });
    if (!res.ok) {
      let code: string | undefined;
      try {
        const errBody = (await res.json()) as { code?: unknown };
        if (typeof errBody?.code === 'string') code = errBody.code;
      } catch {
        // Best-effort error body parsing; fall back to HTTP status alone.
      }
      if (code === 'unknown_session' || res.status === 404) {
        process.stderr.write(`Observer recovery start rejected: unknown session '${parsed.session}' (HTTP ${res.status}).\n`);
      } else if (code) {
        process.stderr.write(`Observer recovery start rejected: ${code} (HTTP ${res.status}).\n`);
      } else {
        process.stderr.write(`Observer recovery start rejected (HTTP ${res.status}).\n`);
      }
      return 1;
    }
    run = (await res.json()) as RecoveryRunSnapshot;
  } catch (err) {
    logger.warn('SYSTEM', 'Observer recovery start could not reach worker', { workerBaseUrl }, err as Error);
    process.stderr.write('Worker is unreachable during recovery start.\n');
    return 1;
  }

  const deadline = Date.now() + pollTimeoutMs;
  while (isRecoveryRunActive(run.status)) {
    if (Date.now() >= deadline) {
      process.stderr.write(`Observer recovery run ${run.runId} timed out after ${pollTimeoutMs}ms.\n`);
      return 1;
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, Math.min(pollIntervalMs, pollTimeoutMs)); });
    try {
      const res = await fetch(
        `${workerBaseUrl}/api/observer/recovery/${encodeURIComponent(run.runId)}`,
        Object.keys(authHeaders).length > 0 ? { headers: authHeaders } : undefined,
      );
      if (!res.ok) {
        process.stderr.write(`Observer recovery status poll failed (HTTP ${res.status}).\n`);
        return 1;
      }
      run = (await res.json()) as RecoveryRunSnapshot;
    } catch (err) {
      logger.warn('SYSTEM', 'Observer recovery status poll failed', { runId: run.runId }, err as Error);
      process.stderr.write('Worker became unreachable while polling recovery status.\n');
      return 1;
    }
  }

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(run)}\n`);
  } else {
    const label = RECOVERY_RUN_STATUS_LABELS[run.status];
    process.stdout.write(
      `Recovery run ${run.runId} finished: status=${run.status} (${label}), observed=${run.observed}, paidSends=${run.paidSends}, remainingGap=${run.remainingGap}.\n`,
    );
  }
  return isRecoveryRunSuccessful(run.status) ? 0 : 1;
}

export async function runObserverCommand(
  subcommand: string | undefined,
  args: string[],
  deps: ObserverCommandDeps = {},
): Promise<number> {
  if (subcommand === 'backfill-titans') {
    const { runObserverTitans } = await import('./observer-titans.js');
    return runObserverTitans(args, deps);
  }
  if (subcommand === 'dream') {
    const { runObserverDream } = await import('./observer-dream.js');
    return runObserverDream(args, deps);
  }
  if (subcommand === 'recover') {
    return runRecoverSubcommand(args, deps);
  }
  if (subcommand !== 'gaps') {
    process.stderr.write(`Unknown observer subcommand: ${subcommand ?? '(none)'}\nUsage: claude-mem observer <gaps|recover|dream|backfill-titans> ...\n`);
    return 1;
  }

  let parsed: ParsedGapsArgs;
  try {
    parsed = parseGapsArgs(args);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${GAPS_USAGE}\n`);
    return 1;
  }
  if (parsed.help) {
    process.stdout.write(`${GAPS_USAGE}\n`);
    return 0;
  }
  const dbPath = deps.dbPath ?? paths.database();
  const settingsPath = deps.settingsPath ?? paths.settings();
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);

  if (!existsSync(dbPath)) {
    const empty = { totalGapCount: 0, sessions: [], truncated: false };
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(empty)}\n`);
    } else {
      process.stdout.write('No database found; 0 observer gaps.\n');
    }
    return 0;
  }

  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    if (parsed.sessionId) {
      const report = inspectSessionObserverCoverage(db, settings, {
        platformSource: parsed.platformSource ?? 'claude-code',
        contentSessionId: parsed.sessionId,
        ...(parsed.project ? { project: parsed.project } : {}),
        ...(parsed.sinceEpochMs !== undefined ? { sinceEpochMs: parsed.sinceEpochMs } : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      });
      if (parsed.json) {
        process.stdout.write(`${JSON.stringify(report)}\n`);
      } else {
        process.stdout.write(
          `Session ${report.contentSessionId} (${report.platformSource}): ${report.counts.unobserved_gap} unobserved gap(s), ${report.counts.committed} committed, ${report.counts.pending} pending, ${report.counts.policy_skipped} policy-skipped, ${report.counts.source_incomplete} incomplete.\n`,
        );
      }
      return 0;
    }

    const summary = summarizeObserverGaps(db, settings, {
      ...(parsed.platformSource ? { platformSource: parsed.platformSource } : {}),
      ...(parsed.project ? { project: parsed.project } : {}),
      ...(parsed.sinceEpochMs !== undefined ? { sinceEpochMs: parsed.sinceEpochMs } : {}),
      ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
    });

    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(summary)}\n`);
    } else {
      process.stdout.write(`Observer coverage gaps: ${summary.totalGapCount} across ${summary.sessions.length} session(s).\n`);
      for (const s of summary.sessions) {
        process.stdout.write(`  - ${s.contentSessionId} (${s.platformSource}, ${s.project || 'unknown'}): ${s.gapCount} gap(s)\n`);
      }
      const batchSettingKey = OBSERVATION_BATCH_SIZE_SETTING_BY_PROVIDER[settings.CLAUDE_MEM_PROVIDER];
      if (summary.totalGapCount > 0 && batchSettingKey && settings[batchSettingKey] === '1') {
        process.stdout.write(
          `Tip: ${batchSettingKey} is 1; raising it (e.g. 4-8) reduces per-tool request rate and rate-limit gaps.\n`,
        );
      }
    }
    return 0;
  } catch (err) {
    logger.error('SYSTEM', 'observer gaps command failed', { dbPath }, err as Error);
    process.stderr.write('Failed to inspect observer coverage gaps.\n');
    return 1;
  } finally {
    try {
      db?.close();
    } catch (closeErr) {
      logger.debug('SYSTEM', 'Failed to close readonly observer gaps DB', { dbPath }, closeErr as Error);
    }
  }
}

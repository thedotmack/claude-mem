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
import { paths } from '../shared/paths.js';
import { logger } from '../utils/logger.js';
import {
  inspectSessionObserverCoverage,
  summarizeObserverGaps,
} from '../services/sqlite/observer-coverage.js';

const OBSERVATION_BATCH_SIZE_SETTING_BY_PROVIDER: Partial<Record<string, keyof SettingsDefaults>> = {
  'openai-compatible': 'CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE',
  openrouter: 'CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE',
};

export interface ObserverCommandDeps {
  dbPath?: string;
  settingsPath?: string;
  workerBaseUrl?: string;
}

interface ParsedGapsArgs {
  json: boolean;
  platformSource?: string;
  project?: string;
  sessionId?: string;
  sinceEpochMs?: number;
  limit?: number;
}

function parseGapsArgs(args: string[]): ParsedGapsArgs {
  const out: ParsedGapsArgs = { json: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      out.json = true;
    } else if (arg === '--source' && i + 1 < args.length) {
      out.platformSource = args[i + 1];
      i = Math.min(i + 1, args.length);
    } else if (arg === '--project' && i + 1 < args.length) {
      out.project = args[i + 1];
      i = Math.min(i + 1, args.length);
    } else if (arg === '--session' && i + 1 < args.length) {
      out.sessionId = args[i + 1];
      i = Math.min(i + 1, args.length);
    } else if (arg === '--since-ms' && i + 1 < args.length) {
      const n = Number(args[i + 1]);
      if (Number.isFinite(n) && n >= 0) out.sinceEpochMs = Math.floor(n);
      i = Math.min(i + 1, args.length);
    } else if (arg === '--limit' && i + 1 < args.length) {
      const n = Number(args[i + 1]);
      if (Number.isFinite(n) && n >= 1) out.limit = Math.min(500, Math.floor(n));
      i = Math.min(i + 1, args.length);
    }
  }
  return out;
}

export async function runObserverCommand(
  subcommand: string | undefined,
  args: string[],
  deps: ObserverCommandDeps = {},
): Promise<number> {
  if (subcommand !== 'gaps') {
    process.stderr.write(`Unknown observer subcommand: ${subcommand ?? '(none)'}\nUsage: claude-mem observer gaps [--json] [--source <platform>] [--project <name>] [--session <id>] [--since-ms <epochMs>] [--limit <n>]\n`);
    return 1;
  }

  const parsed = parseGapsArgs(args);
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

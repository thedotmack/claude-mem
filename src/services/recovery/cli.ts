import { parseArgs } from 'node:util';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { resolveDateBound } from '../../shared/date-bounds.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { loadDocument } from '../../shared/settings-document.js';
import { SessionStore } from '../sqlite/SessionStore.js';
import { runWorkStateRecovery } from './engine.js';
import { getRecoverySource, listRecoverySourceIds } from './sources.js';
import { RECOVERY_TOOL_STATUSES, WORK_STATE_RECOVERY_SKIP_LABELS, type RecoveryToolStatus, type WorkStateRecoverySkipReason } from './types.js';

export interface RecoveryCliIo {
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  dbPath?: string;
  settingsPath?: string;
}

const VALID_STATUSES = new Set<string>(RECOVERY_TOOL_STATUSES);
const STATUS_LIST = RECOVERY_TOOL_STATUSES.join(', ');

function formatHelp(): string {
  const sources = listRecoverySourceIds().join('|');
  return [
    `claude-mem work-state recover --from <${sources}> [--db <path>] [--session <id>] [--message <id>] [--since <iso|epoch>] [--until <iso|epoch>] [--status <${RECOVERY_TOOL_STATUSES.join(',')}|all>] [--project <name>] [--limit <n>] [--apply] [--json] [--proof]`,
    'Preview lost work_state_write calls from a host database without inference or writes.',
    'Add --apply to persist validated entries into the local Claude-Mem SQLite database.',
  ].join('\n');
}

/** A day, month or year covers all of it, in this computer's time zone; anything else is an exact instant. */
function parseTimestampMs(raw: string | undefined, boundary: 'start' | 'end'): number | undefined {
  if (raw === undefined) return undefined;
  try {
    return resolveDateBound(raw, boundary, 'local');
  } catch {
    throw new Error(`${boundary === 'start' ? '--since' : '--until'} must be an epoch millisecond integer or ISO-8601 date.`);
  }
}

function parseStatuses(raw: string | undefined): RecoveryToolStatus[] | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'all') return [...RECOVERY_TOOL_STATUSES];
  const items = normalized.split(',').map(part => part.trim()).filter(Boolean);
  if (items.length === 0) throw new Error(`--status requires one or more of ${STATUS_LIST}, or all.`);
  for (const item of items) {
    if (!VALID_STATUSES.has(item)) {
      throw new Error(`Invalid --status value "${item}". Allowed: ${STATUS_LIST}, all.`);
    }
  }
  return items as RecoveryToolStatus[];
}

export async function runWorkStateRecoverCli(args: string[], io: RecoveryCliIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const stderr = io.stderr ?? ((line: string) => { process.stderr.write(`${line}\n`); });

  try {
    const { values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        from: { type: 'string' },
        db: { type: 'string' },
        session: { type: 'string' },
        message: { type: 'string' },
        since: { type: 'string' },
        until: { type: 'string' },
        status: { type: 'string' },
        project: { type: 'string' },
        limit: { type: 'string' },
        apply: { type: 'boolean' },
        json: { type: 'boolean' },
        proof: { type: 'boolean' },
      },
    });

    if (values.help) {
      stdout(formatHelp());
      return 0;
    }

    const sourceId = values.from?.trim() ?? '';
    if (!sourceId) {
      throw new Error(`Missing --from <${listRecoverySourceIds().join('|')}>.`);
    }
    if (!getRecoverySource(sourceId)) {
      throw new Error(`Unknown recovery source "${sourceId}". Supported: ${listRecoverySourceIds().join(', ')}`);
    }

    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (values.limit !== undefined && (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > Number.MAX_SAFE_INTEGER)) {
      throw new Error('--limit must be a positive integer.');
    }

    const sinceEpochMs = parseTimestampMs(values.since, 'start');
    const untilEpochMs = parseTimestampMs(values.until, 'end');
    const statuses = parseStatuses(values.status);

    const settingsPath = io.settingsPath ?? USER_SETTINGS_PATH;
    if (io.settingsPath && loadDocument(settingsPath).error) {
      throw new Error('Could not read the local Claude-Mem settings.');
    }
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });

    if (values.apply && (settings.CLAUDE_MEM_RUNTIME !== 'worker' || settings.CLAUDE_MEM_WORKER_URL.trim())) {
      throw new Error('Work-state recovery writes to a local SQLite worker. Run this command on the machine holding the local database.');
    }

    const store = new SessionStore(io.dbPath);
    try {
      const report = await runWorkStateRecovery({
        source: sourceId,
        dbPath: values.db,
        sessionId: values.session,
        messageId: values.message,
        sinceEpochMs,
        untilEpochMs,
        statuses,
        projectOverride: values.project,
        excludedProjects: settings.CLAUDE_MEM_EXCLUDED_PROJECTS,
        limit,
        apply: values.apply === true,
        store,
      });

      if (values.json) {
        stdout(JSON.stringify(report, null, 2));
        return 0;
      }

      stdout(
        `Scanned ${report.sourcePosition.scannedParts} parts (${report.layout}); ` +
        `${report.totals.candidates} candidate items (${report.totals.planned} planned, ${report.totals.applied} applied, ${report.totals.skipped} skipped).`,
      );
      stdout(`Spend scope: inferenceCalls=${report.spendScope.inferenceCalls}, httpRequests=${report.spendScope.httpRequests}`);

      const skipEntries = Object.entries(report.skipsByReason) as Array<[WorkStateRecoverySkipReason, number]>;
      if (skipEntries.length > 0) {
        stdout('Skipped:');
        for (const [reason, count] of skipEntries) {
          stdout(`  ${WORK_STATE_RECOVERY_SKIP_LABELS[reason]}: ${count}`);
        }
      }

      if (values.proof) {
        for (const outcome of report.outcomes) {
          if (outcome.kind === 'applied' || outcome.kind === 'planned') {
            stdout(JSON.stringify({
              kind: outcome.kind,
              ...(outcome.kind === 'applied' ? { entryId: outcome.entryId } : {}),
              sourceKey: outcome.sourceKey,
              project: outcome.project,
              list: outcome.listName,
              createdAtEpoch: outcome.createdAtEpoch,
            }));
          }
        }
      }

      if (values.apply) {
        stdout(`Applied ${report.totals.applied} recovered work-state entries.`);
      } else {
        stdout('Preview complete. Add --apply to write recovered entries locally.');
      }
      return 0;
    } finally {
      store.close();
    }
  } catch (error) {
    stderr(error instanceof Error ? error.message : 'Work-state recovery failed.');
    return 1;
  }
}

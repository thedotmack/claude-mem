import type { WorkStateFields } from '../sqlite/work-state.js';

export type WorkStateRecoverySkipReason =
  | 'status_filtered'
  | 'non_work_state_tool'
  | 'codemode_execute_unsupported'
  | 'refused_at_write'
  | 'empty_input'
  | 'invalid_args'
  | 'missing_directory'
  | 'reserved_list'
  | 'excluded_project'
  | 'write_guard_refused'
  | 'already_recovered'
  | 'already_present'
  | 'fork_inherited'
  | 'digest_mismatch'
  | 'limit_reached';

export const WORK_STATE_RECOVERY_SKIP_LABELS: Record<WorkStateRecoverySkipReason, string> = {
  status_filtered: 'Tool call status excluded by status filter',
  non_work_state_tool: 'Tool call is not work_state_write',
  codemode_execute_unsupported: 'Code Mode execute script skipped (only direct work_state_write calls are recovered)',
  refused_at_write: 'Write was refused by the worker with a 4xx client error',
  empty_input: 'Tool call input is missing, empty, or malformed',
  invalid_args: 'Tool call arguments failed work_state_write validation',
  missing_directory: 'Session has no directory and no --project override was supplied',
  reserved_list: 'Target list is reserved (shared My Work, My Rules, or My Focus)',
  excluded_project: 'Project is excluded by CLAUDE_MEM_EXCLUDED_PROJECTS',
  write_guard_refused: 'Write refused by work-state write guard',
  already_recovered: 'Entry was already recovered in a previous run',
  already_present: 'Identical work_state entry already exists',
  fork_inherited: 'Assistant part belongs to inherited fork history before fork creation',
  digest_mismatch: 'Source payload changed since previous recovery receipt',
  limit_reached: 'Recovery --limit reached',
};

/** The tool-call statuses a work-state recovery scan can select (`--status`), in the order the CLI help lists them. */
export const RECOVERY_TOOL_STATUSES = ['error', 'running', 'completed'] as const;
export type RecoveryToolStatus = (typeof RECOVERY_TOOL_STATUSES)[number];

export interface RecoverySourceCoordinate {
  source: string;
  sessionId: string;
  messageId: string;
  storageOrder: number;
  ordinal: number;
  callIndex: number;
}

export interface RecoveryCandidateCall extends RecoverySourceCoordinate {
  toolName: string;
  rawArgs: unknown;
  sourceEventEpoch: number;
  directory: string;
}

export interface WorkStateRecoverySkip {
  source: string;
  sessionId?: string;
  messageId?: string;
  storageOrder?: number;
  ordinal?: number;
  callIndex?: number;
  itemIndex?: number;
  reason: WorkStateRecoverySkipReason;
  detail: string;
}

export interface SourceScanResult {
  source: string;
  dbPath: string;
  layout: string;
  scannedParts: number;
  earliestEpochMs: number | null;
  latestEpochMs: number | null;
  candidates: RecoveryCandidateCall[];
  skips: WorkStateRecoverySkip[];
  countedSkips: Partial<Record<WorkStateRecoverySkipReason, number>>;
}

export interface RecoverySourceScanOptions {
  dbPath?: string;
  sessionId?: string;
  messageId?: string;
  sinceEpochMs?: number;
  untilEpochMs?: number;
  statuses?: ReadonlyArray<RecoveryToolStatus>;
}

export interface WorkStateRecoverySource {
  readonly id: string;
  readonly label: string;
  resolveDefaultDbPath(homeDirectory?: string): string;
  scan(options: RecoverySourceScanOptions): SourceScanResult;
}

export type RecoveryOutcome =
  | {
      kind: 'planned';
      sourceKey: string;
      sessionId: string;
      messageId: string;
      project: string;
      listName: string;
      fields: WorkStateFields;
      createdAtEpoch: number;
    }
  | {
      kind: 'applied';
      sourceKey: string;
      sessionId: string;
      messageId: string;
      project: string;
      listName: string;
      fields: WorkStateFields;
      createdAtEpoch: number;
      entryId: number;
    }
  | {
      kind: 'skipped';
      skip: WorkStateRecoverySkip;
    };

export interface RecoveryTotals {
  candidates: number;
  planned: number;
  applied: number;
  skipped: number;
}

export interface WorkStateRecoveryReport {
  mode: 'dry-run' | 'apply';
  source: string;
  dbPath: string;
  layout: string;
  sourcePosition: {
    scannedParts: number;
    earliestEpochMs: number | null;
    latestEpochMs: number | null;
  };
  spendScope: {
    inferenceCalls: 0;
    httpRequests: 0;
  };
  totals: RecoveryTotals;
  skipsByReason: Partial<Record<WorkStateRecoverySkipReason, number>>;
  outcomes: RecoveryOutcome[];
}

export function summarizeOutcomes(
  outcomes: readonly RecoveryOutcome[],
  candidateItemCount: number,
  countedSkips: Partial<Record<WorkStateRecoverySkipReason, number>> = {},
): { totals: RecoveryTotals; skipsByReason: Partial<Record<WorkStateRecoverySkipReason, number>> } {
  let planned = 0;
  let applied = 0;
  let skipped = 0;
  const skipsByReason: Partial<Record<WorkStateRecoverySkipReason, number>> = {};

  for (const [reason, count] of Object.entries(countedSkips) as Array<[WorkStateRecoverySkipReason, number | undefined]>) {
    if (typeof count === 'number' && count > 0) {
      skipsByReason[reason] = Math.min((skipsByReason[reason] ?? 0) + count, Number.MAX_SAFE_INTEGER);
      skipped = Math.min(skipped + count, Number.MAX_SAFE_INTEGER);
    }
  }

  for (const outcome of outcomes) {
    if (outcome.kind === 'planned') {
      planned = Math.min(planned + 1, outcomes.length);
    } else if (outcome.kind === 'applied') {
      applied = Math.min(applied + 1, outcomes.length);
    } else {
      skipped = Math.min(skipped + 1, Number.MAX_SAFE_INTEGER);
      skipsByReason[outcome.skip.reason] = Math.min((skipsByReason[outcome.skip.reason] ?? 0) + 1, Number.MAX_SAFE_INTEGER);
    }
  }

  return {
    totals: {
      candidates: candidateItemCount,
      planned,
      applied,
      skipped,
    },
    skipsByReason,
  };
}

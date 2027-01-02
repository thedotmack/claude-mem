import { join } from 'node:path';
import { DATA_DIR } from '../../shared/paths.js';
import { parseWorkStateWriteArgs } from '../../shared/work-state-batch.js';
import { getProjectContext } from '../../utils/project-name.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { redactJsonStrings } from '../../utils/redaction.js';
import type { WorkStateFields } from '../sqlite/work-state.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { isMyFocusList } from '../work-view/my-focus.mjs';
import { isTopOfMindList } from '../work-view/top-of-mind-lists.mjs';
import { isMyRulesList } from '../work-view/my-rules.mjs';
import { isSharedWorkList } from '../work-view/shared-records.mjs';
import { resolveWorkStateClose, WORK_STATE_CLOSE_TASK_ID_FIELD } from '../worker/http/work-state-close.js';
import { buildWorkStateGuardContext, checkWorkStateWrite } from '../worker/http/work-state-write-guard.js';
import { buildRecoverySourceKey, computePayloadDigest, WorkStateRecoveryStore } from './recovery-store.js';
import { getRecoverySource, listRecoverySourceIds } from './sources.js';
import {
  summarizeOutcomes,
  type RecoveryCandidateCall,
  type RecoveryOutcome,
  type RecoveryToolStatus,
  type WorkStateRecoveryReport,
  type WorkStateRecoverySkip,
} from './types.js';

export interface RecoveryRunOptions {
  source: string;
  dbPath?: string;
  sessionId?: string;
  messageId?: string;
  sinceEpochMs?: number;
  untilEpochMs?: number;
  statuses?: ReadonlyArray<RecoveryToolStatus>;
  projectOverride?: string;
  excludedProjects?: string;
  limit?: number;
  apply: boolean;
  store: SessionStore;
  writeGuardPath?: string;
}

function isReservedWorkStateListName(rawArgs: unknown): boolean {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return false;
  const list = (rawArgs as Record<string, unknown>).list;
  if (typeof list !== 'string') return false;
  const trimmed = list.trim();
  return isSharedWorkList(trimmed) || isMyRulesList(trimmed) || isMyFocusList(trimmed) || isTopOfMindList(trimmed);
}

function makeSkipOutcome(
  candidate: RecoveryCandidateCall,
  itemIndex: number | undefined,
  reason: WorkStateRecoverySkip['reason'],
  detail: string,
): RecoveryOutcome {
  return {
    kind: 'skipped',
    skip: {
      source: candidate.source,
      sessionId: candidate.sessionId,
      messageId: candidate.messageId,
      storageOrder: candidate.storageOrder,
      ordinal: candidate.ordinal,
      callIndex: candidate.callIndex,
      ...(itemIndex !== undefined ? { itemIndex } : {}),
      reason,
      detail,
    },
  };
}

interface RecoveryItemCandidate {
  candidate: RecoveryCandidateCall;
  itemIndex: number;
  listName: string;
  fields: WorkStateFields;
}

async function evaluateCandidateItem(
  item: RecoveryItemCandidate,
  options: RecoveryRunOptions,
  recoveryStore: WorkStateRecoveryStore,
  writeGuardPath: string,
  remainingBudget: { value: number },
): Promise<RecoveryOutcome> {
  const { candidate, itemIndex, listName } = item;
  const targetDir = candidate.directory.trim();

  if (!options.projectOverride && !targetDir) {
    return makeSkipOutcome(candidate, itemIndex, 'missing_directory', 'Session has no directory and no --project override was supplied');
  }

  if (targetDir && options.excludedProjects && isProjectExcluded(targetDir, options.excludedProjects)) {
    return makeSkipOutcome(candidate, itemIndex, 'excluded_project', 'Project directory excluded by CLAUDE_MEM_EXCLUDED_PROJECTS');
  }

  const checkout = options.projectOverride
    ? { primary: options.projectOverride, allProjects: [options.projectOverride] }
    : getProjectContext(targetDir);

  if (options.excludedProjects && isProjectExcluded(checkout.primary, options.excludedProjects)) {
    return makeSkipOutcome(candidate, itemIndex, 'excluded_project', `Project "${checkout.primary}" excluded by CLAUDE_MEM_EXCLUDED_PROJECTS`);
  }

  const sourceKey = buildRecoverySourceKey({
    source: candidate.source,
    messageId: candidate.messageId,
    storageOrder: candidate.storageOrder,
    ordinal: candidate.ordinal,
    callIndex: candidate.callIndex,
    itemIndex,
  });
  // Receipts identify the original call. Duplicate detection and the guard need the actual write.
  const payloadDigest = computePayloadDigest(checkout.primary, listName, item.fields);
  const receipt = recoveryStore.checkReceipt(sourceKey, payloadDigest);
  if (receipt?.kind === 'already_recovered') {
    return makeSkipOutcome(candidate, itemIndex, 'already_recovered', `Already recovered (entry #${receipt.entryId ?? 'unknown'})`);
  }
  if (receipt?.kind === 'digest_mismatch') {
    return makeSkipOutcome(candidate, itemIndex, 'digest_mismatch', `Source payload changed since previous recovery for ${sourceKey}`);
  }

  // The worker redacts a live write before it stores it, and this entry syncs and is shown just the same.
  let fields = redactJsonStrings(item.fields);
  const closeId = fields[WORK_STATE_CLOSE_TASK_ID_FIELD];
  if (closeId !== undefined) {
    // Row ids are local. Neither another checkout nor a row allocated by replay proves the target.
    if (options.projectOverride && (!targetDir || getProjectContext(targetDir).primary !== checkout.primary)) {
      return makeSkipOutcome(candidate, itemIndex, 'invalid_args', 'Cannot recover a task id outside its original checkout');
    }
    if (typeof closeId === 'number' && recoveryStore.isRecoveredEntry(closeId)) {
      return makeSkipOutcome(candidate, itemIndex, 'invalid_args', 'This id was assigned by recovery. Close the task by its exact name instead.');
    }
    const entries = options.store.getWorkStateEntries(checkout.allProjects, listName)
      .filter(entry => entry.created_at_epoch <= candidate.sourceEventEpoch);
    const close = resolveWorkStateClose(entries, checkout.primary, listName, fields);
    if (close.kind === 'refusal') return makeSkipOutcome(candidate, itemIndex, 'invalid_args', close.reason);
    const parsed = parseWorkStateWriteArgs({ list: listName, fields: close.fields });
    if (parsed.kind === 'error') return makeSkipOutcome(candidate, itemIndex, 'invalid_args', parsed.message);
    fields = close.fields;
  }

  const existing = recoveryStore.checkFields(checkout.primary, checkout.allProjects, listName, fields);
  if (existing.kind === 'already_present') {
    return makeSkipOutcome(candidate, itemIndex, 'already_present', existing.entryId === null
      ? 'Identical work_state entry already in this preview'
      : `Identical work_state entry already exists (#${existing.entryId})`);
  }

  const scope = { project: checkout.primary, projects: checkout.allProjects, list: listName };
  const guard = await checkWorkStateWrite(writeGuardPath, scope, () =>
    buildWorkStateGuardContext(
      recoveryStore.getGuardEntries(checkout.allProjects, listName),
      scope,
      fields,
    ),
  );
  if (guard.refusal) {
    return makeSkipOutcome(candidate, itemIndex, 'write_guard_refused', guard.refusal);
  }

  if (remainingBudget.value <= 0) {
    return makeSkipOutcome(candidate, itemIndex, 'limit_reached', 'Recovery --limit reached');
  }
  remainingBudget.value--;

  if (!options.apply) {
    recoveryStore.planEntry(checkout.primary, listName, fields, candidate.sourceEventEpoch);
    return {
      kind: 'planned',
      sourceKey,
      sessionId: candidate.sessionId,
      messageId: candidate.messageId,
      project: checkout.primary,
      listName,
      fields,
      createdAtEpoch: candidate.sourceEventEpoch,
    };
  }

  const committed = recoveryStore.commitRecoveredEntry({
    sourceKey,
    source: candidate.source,
    sessionId: candidate.sessionId,
    messageId: candidate.messageId,
    payloadDigest,
    project: checkout.primary,
    projects: checkout.allProjects,
    listName,
    fields,
    createdAtEpoch: candidate.sourceEventEpoch,
  });

  if (committed.status === 'already_recovered') {
    return makeSkipOutcome(candidate, itemIndex, 'already_recovered', `Already recovered (entry #${committed.entryId ?? 'unknown'})`);
  }
  if (committed.status === 'digest_mismatch') {
    return makeSkipOutcome(candidate, itemIndex, 'digest_mismatch', `Source payload changed since previous recovery for ${sourceKey}`);
  }
  if (committed.status === 'already_present') {
    return makeSkipOutcome(candidate, itemIndex, 'already_present', `Identical work_state entry already exists (#${committed.entryId})`);
  }

  return {
    kind: 'applied',
    sourceKey,
    sessionId: candidate.sessionId,
    messageId: candidate.messageId,
    project: checkout.primary,
    listName,
    fields,
    createdAtEpoch: candidate.sourceEventEpoch,
    entryId: committed.entryId!,
  };
}

export async function runWorkStateRecovery(options: RecoveryRunOptions): Promise<WorkStateRecoveryReport> {
  const source = getRecoverySource(options.source);
  if (!source) {
    throw new Error(`Unknown recovery source "${options.source}". Supported: ${listRecoverySourceIds().join(', ')}`);
  }

  const scan = source.scan({
    dbPath: options.dbPath,
    sessionId: options.sessionId,
    messageId: options.messageId,
    sinceEpochMs: options.sinceEpochMs,
    untilEpochMs: options.untilEpochMs,
    statuses: options.statuses,
  });

  const outcomes: RecoveryOutcome[] = scan.skips.map(skip => ({ kind: 'skipped', skip }));
  const recoveryStore = new WorkStateRecoveryStore(options.store);
  const writeGuardPath = options.writeGuardPath ?? join(DATA_DIR, 'work-state-write-guard.json');
  const remainingBudget = { value: options.limit ?? Infinity };
  let candidateItemCount = 0;

  for (const candidate of scan.candidates) {
    const targetDir = candidate.directory.trim();
    if (!options.projectOverride && !targetDir) {
      candidateItemCount = Math.min(candidateItemCount + 1, Number.MAX_SAFE_INTEGER);
      outcomes.push(makeSkipOutcome(candidate, 0, 'missing_directory', 'Session has no directory and no --project override was supplied'));
      continue;
    }

    if (targetDir && options.excludedProjects && isProjectExcluded(targetDir, options.excludedProjects)) {
      candidateItemCount = Math.min(candidateItemCount + 1, Number.MAX_SAFE_INTEGER);
      outcomes.push(makeSkipOutcome(candidate, 0, 'excluded_project', 'Project directory excluded by CLAUDE_MEM_EXCLUDED_PROJECTS'));
      continue;
    }

    if (isReservedWorkStateListName(candidate.rawArgs)) {
      candidateItemCount = Math.min(candidateItemCount + 1, Number.MAX_SAFE_INTEGER);
      outcomes.push(makeSkipOutcome(candidate, 0, 'reserved_list', 'Target list is reserved (shared My Work, My Rules, or My Focus)'));
      continue;
    }

    const parsed = parseWorkStateWriteArgs(candidate.rawArgs);
    if (parsed.kind === 'error') {
      candidateItemCount = Math.min(candidateItemCount + 1, Number.MAX_SAFE_INTEGER);
      outcomes.push(makeSkipOutcome(candidate, 0, 'invalid_args', parsed.message));
      continue;
    }

    const items = parsed.kind === 'single' ? [parsed.fields] : parsed.items;
    for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
      candidateItemCount = Math.min(candidateItemCount + 1, Number.MAX_SAFE_INTEGER);
      const outcome = await evaluateCandidateItem(
        { candidate, itemIndex, listName: parsed.list, fields: items[itemIndex] },
        options,
        recoveryStore,
        writeGuardPath,
        remainingBudget,
      );
      outcomes.push(outcome);
    }
  }

  const { totals, skipsByReason } = summarizeOutcomes(outcomes, candidateItemCount, scan.countedSkips);
  return {
    mode: options.apply ? 'apply' : 'dry-run',
    source: scan.source,
    dbPath: scan.dbPath,
    layout: scan.layout,
    sourcePosition: {
      scannedParts: scan.scannedParts,
      earliestEpochMs: scan.earliestEpochMs,
      latestEpochMs: scan.latestEpochMs,
    },
    spendScope: {
      inferenceCalls: 0,
      httpRequests: 0,
    },
    totals,
    skipsByReason,
    outcomes,
  };
}

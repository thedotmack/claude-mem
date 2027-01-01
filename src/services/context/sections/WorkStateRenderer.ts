import type { WorkStateEntry, WorkStateFields } from '../../sqlite/work-state.js';
import { describeDuration } from '../../../shared/observer-health.js';
import { relativeTimePlaceholder } from '../../../shared/context-cache.js';
import { isOwnerGoalsList } from '../../work-view/owner-goals.mjs';
import { isMyRulesList } from '../../work-view/my-rules.mjs';
import { isMyFocusList } from '../../work-view/my-focus.mjs';
import { isTopOfMindList } from '../../work-view/top-of-mind-lists.mjs';
import { isSharedWorkList } from '../../work-view/shared-records.mjs';
import { isClosedWorkStateStatus } from '../../work-view/work-state-status.mjs';

/**
 * When "updated N ago" is measured from: an epoch, or 'placeholders' to leave
 * the durations as placeholders that `fillContextPlaceholders` measures at read
 * time (the cached SessionStart block, shared/context-cache.ts).
 */
export type WorkStateClock = number | 'placeholders';

/** Keeps the section small enough to leave most of the 10K hook budget to memory. */
export const WORK_STATE_SECTION_CHARACTER_LIMIT = 3_000;

/** Heads the open lists in the SessionStart context; how to use work state is in the MCP server's instructions. */
export const WORK_STATE_SECTION_HEADING = 'Work state, still open:';

/** Heads them in a compaction note. The rows name no thread and nobody checked them, so it says both. */
export const COMPACTION_NOTE_WORK_STATE_HEADING = 'Work state last recorded for this project, by any thread, not verified:';

export interface FoldedWorkStateList {
  /** Latest value of every key written without a `task`. */
  state: WorkStateFields;
  stateUpdatedAtEpoch: number | null;
  /** Latest fields of each task, in first-seen order. */
  tasks: Map<string, { fields: WorkStateFields; updatedAtEpoch: number; /** Row id of the write that created the task, its stable handle for closing. */ id: number }>;
}

/** Replay one list's entries in order; the latest value of each key wins. */
export function foldWorkStateList(entries: WorkStateEntry[]): FoldedWorkStateList {
  const folded: FoldedWorkStateList = { state: {}, stateUpdatedAtEpoch: null, tasks: new Map() };
  for (const entry of entries) {
    const taskName = entry.fields.task;
    if (taskName === undefined || taskName === null || taskName === '') {
      folded.state = { ...folded.state, ...entry.fields };
      folded.stateUpdatedAtEpoch = entry.created_at_epoch;
      continue;
    }
    const taskKey = String(taskName);
    const existing = folded.tasks.get(taskKey);
    folded.tasks.set(taskKey, {
      fields: { ...existing?.fields, ...entry.fields },
      updatedAtEpoch: entry.created_at_epoch,
      // The creating write's row id stays the item's handle even as later writes update it.
      id: existing?.id ?? entry.id,
    });
  }
  return folded;
}

/** `key=value` pairs; null values are skipped because null clears a key. Leading pairs go first. */
function formatFields(fields: WorkStateFields, omittedKeys: string[], leading: string[] = []): string {
  return [
    ...leading,
    ...Object.entries(fields)
      .filter(([key, value]) => !omittedKeys.includes(key) && value !== null)
      .map(([key, value]) => `${key}=${String(value)}`),
  ].join(', ');
}

/** Keeps a value's later lines inside its own list item. */
function indentLaterLines(line: string, indent: string): string {
  return line.replace(/\r\n?|\n/g, `\n${indent}`);
}

function updatedAgo(epoch: number, nowEpoch: WorkStateClock): string {
  const duration = nowEpoch === 'placeholders' ? relativeTimePlaceholder(epoch) : describeDuration(nowEpoch - epoch);
  return `updated ${duration} ago`;
}

/**
 * Lines for one list. A closed list hides its state line but still shows any
 * task left open in it; `includeClosed` shows everything. `showTaskIds` leads
 * each task line with its stable `id=<row id>` so a caller can close it by id.
 */
export function renderWorkStateList(
  listName: string,
  folded: FoldedWorkStateList,
  nowEpoch: WorkStateClock,
  includeClosed: boolean = false,
  showTaskIds: boolean = false,
): string[] {
  const taskLines = [...folded.tasks.entries()]
    .filter(([, task]) => includeClosed || !isClosedWorkStateStatus(task.fields.status))
    .map(([taskName, task]) => {
      const status = task.fields.status === undefined || task.fields.status === null ? '' : `[${String(task.fields.status)}] `;
      const details = formatFields(task.fields, ['task', 'status'], showTaskIds ? [`id=${task.id}`] : []);
      return indentLaterLines(`  - ${status}${taskName}${details ? ` (${details})` : ''}, ${updatedAgo(task.updatedAtEpoch, nowEpoch)}`, '    ');
    });

  const stateFields = formatFields(folded.state, ['task']);
  const showState = stateFields !== '' && (includeClosed || !isClosedWorkStateStatus(folded.state.status));
  if (!showState && taskLines.length === 0) return [];

  // A shown state line always has a state entry behind it; the fallback only satisfies the type.
  const stateUpdatedAtEpoch = folded.stateUpdatedAtEpoch ?? (nowEpoch === 'placeholders' ? 0 : nowEpoch);
  const header = showState
    ? indentLaterLines(`- ${listName}: ${stateFields}, ${updatedAgo(stateUpdatedAtEpoch, nowEpoch)}`, '  ')
    : `- ${listName}`;
  return [header, ...taskLines];
}

/** Lines for every list in `entries`, the most recently written list first. */
export function renderWorkStateLines(entries: WorkStateEntry[], nowEpoch: WorkStateClock, includeClosed: boolean = false, showTaskIds: boolean = false): string[] {
  entries = entries.filter(entry => !isSharedWorkList(entry.list_name));
  const entriesByList = new Map<string, WorkStateEntry[]>();
  const listProjectCounts = new Map<string, number>();
  /** Position of each list's latest entry in `entries`, which arrive in write order. */
  const lastPositionByList = new Map<WorkStateEntry[], number>();
  entries.forEach((entry, position) => {
    // Checkout aliases share one list; adopted source projects keep separate lists.
    const projectKey = (entry.scope_project ?? entry.project).replace(/[A-Z]/g, character => character.toLowerCase());
    const key = JSON.stringify([projectKey, entry.list_name]);
    let listEntries = entriesByList.get(key);
    if (!listEntries) {
      listEntries = [];
      entriesByList.set(key, listEntries);
      listProjectCounts.set(entry.list_name, (listProjectCounts.get(entry.list_name) ?? 0) + 1);
    }
    listEntries.push(entry);
    lastPositionByList.set(listEntries, position);
  });
  // Most recently written list first, by write clock rather than rowid: a list
  // pulled from another device sorts by when it was written, not when it landed.
  // A same-millisecond tie goes by write order, not by this device's rowids,
  // so every device lists them alike.
  return [...entriesByList.values()]
    .sort((a, b) => (b[b.length - 1].created_at_epoch - a[a.length - 1].created_at_epoch)
      || (lastPositionByList.get(b)! - lastPositionByList.get(a)!))
    .flatMap(listEntries => {
      const first = listEntries[0];
      const label = (listProjectCounts.get(first.list_name) ?? 0) > 1
        ? `${first.list_name} [${first.scope_project ?? first.project}]`
        : first.list_name;
      return renderWorkStateList(label, foldWorkStateList(listEntries), nowEpoch, includeClosed, showTaskIds);
    });
}

/**
 * Whether the SessionStart section shows this list. Goals lists (owner-goals
 * and its past months), My Rules and My Focus show in My Work; their quotes
 * would fill this section. Approved rules reach agents through
 * ~/.claude-mem/MY-RULES.md instead. Shared My Work records never show.
 */
export function isSessionStartWorkStateList(listName: string): boolean {
  return !isOwnerGoalsList(listName) && !isMyRulesList(listName) && !isMyFocusList(listName) && !isTopOfMindList(listName) && !isSharedWorkList(listName);
}

/**
 * The SessionStart section: what is still open, cut to `characterLimit`, or
 * `''` when nothing is. The rule for using work state is not repeated here: it
 * is in the MCP server's instructions (shared/memory-instructions.ts).
 */
export function buildWorkStateContextSection(
  entries: WorkStateEntry[],
  nowEpoch: WorkStateClock,
  characterLimit: number = WORK_STATE_SECTION_CHARACTER_LIMIT,
  heading: string = WORK_STATE_SECTION_HEADING,
): string {
  const openLines = renderWorkStateLines(entries.filter(entry => isSessionStartWorkStateList(entry.list_name)), nowEpoch);
  if (openLines.length === 0) return '';
  return fitWorkStateLines(heading, openLines, characterLimit);
}

/** `heading`, then as many of `lines` as fit in `characterLimit`, then how many were left out. */
export function fitWorkStateLines(heading: string, lines: string[], characterLimit: number): string {
  let text = heading;
  let truncated = '';
  for (let index = 0; index < lines.length; index++) {
    const remaining = lines.length - index;
    const overflowLine = `\n- ...${remaining} more line${remaining === 1 ? '' : 's'}; read them with work_state_read`;
    // Compaction measures the minimum with a zero budget. Keep the longest prefix
    // that fits its notice, but the remaining lines may be shorter than the notice.
    if (index === 0 || text.length + overflowLine.length <= characterLimit) {
      truncated = text + overflowLine;
    }
    text += `\n${lines[index]}`;
    if (text.length > characterLimit) return truncated;
  }
  return text;
}

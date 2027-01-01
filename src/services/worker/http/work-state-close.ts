/**
 * Closing a work-state task used to require re-emitting its task string
 * exactly: the fold keys items by that string, so a close with reworded task
 * text appended an already-closed duplicate and left the original open forever
 * (upstream #7688). This module is the one definition of how a write may
 * target an existing item instead: by its stable row id (`close_task_id`), or
 * by re-emitting the exact task string — while a close of a name the list has
 * never had is refused if other items are open, with those named, so the agent
 * can retry with the right one. Pure and shared: the worker route resolves every write
 * through here before the write guard sees the effective fields.
 */
import type { WorkStateEntry, WorkStateFields } from '../../sqlite/work-state.js';
import type { ProjectContext } from '../../../utils/project-name.js';
import { closeByIdFields, isClosedWorkStateStatus } from '../../work-view/work-state-status.mjs';
import { foldWorkStateList } from '../../context/sections/WorkStateRenderer.js';
import { foldSqliteProjectKey } from '../../sqlite/project-read-keys.js';

/** The field that targets an open task by its stable id instead of re-emitting its exact string. */
export const WORK_STATE_CLOSE_TASK_ID_FIELD = 'close_task_id';

/** How many open items a refused close names before telling the caller to read the list instead. */
export const MAX_REFUSED_CLOSE_CANDIDATES = 5;

// Six names this long, a 200-character list name and the advice stay under what the MCP reply relays
// (MAX_NOT_SAVED_REASON_CHARS), so the ids always reach the agent. A shortened name still closes by its id.
const MAX_NAMED_TASK_CHARS = 60;

/** One quoted line: the MCP reply relays only the first line of a refusal. */
function quotedTaskName(name: string): string {
  const oneLine = name.replace(/\s+/g, ' ');
  if (oneLine.length <= MAX_NAMED_TASK_CHARS) return `"${oneLine}"`;
  // Never end on half of a surrogate pair.
  return `"${oneLine.slice(0, MAX_NAMED_TASK_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '')}…"`;
}

export interface OpenWorkStateTask {
  /** The task string exactly as the fold keys it — what a close must re-emit verbatim. */
  name: string;
  /** A row id naming this item (the first seen); any row id carrying the same task string is accepted too. */
  id: number;
}

export type WorkStateCloseResult =
  | {
      kind: 'ok';
      /** Fields to store, with the close directive consumed and the task key canonicalized. */
      fields: WorkStateFields;
    }
  | { kind: 'refusal'; status: 400 | 409; reason: string };

/**
 * Resolve one write's fields against the list's entries. `scopeProject` is the
 * checkout key the write lands under; other projects' tasks in `entries` stay
 * out of reach. The returned fields are what the guard reviews and
 * what lands in the database — the directive itself is never stored.
 */
export function resolveWorkStateClose(entries: WorkStateEntry[], scopeProject: string, listName: string, fields: WorkStateFields): WorkStateCloseResult {
  const scopedEntries = entries.filter(entry => foldSqliteProjectKey(entry.scope_project ?? entry.project) === foldSqliteProjectKey(scopeProject));
  // First-seen order and first id, as the fold keys them; latest status with a status key, as the write guard reads it.
  const nameOrder: string[] = [];
  const firstIdByName = new Map<string, number>();
  const nameById = new Map<number, string>();
  const latestStatusByName = new Map<string, WorkStateFields[string]>();
  for (const entry of scopedEntries) {
    const taskName = entry.fields.task;
    if (taskName === undefined || taskName === null || taskName === '') continue;
    const name = String(taskName);
    if (!firstIdByName.has(name)) {
      firstIdByName.set(name, entry.id);
      nameOrder.push(name);
    }
    // Every row id carrying the name may target it: a sync pull can insert older
    // same-name writes after an id was shown, and an id a read already displayed
    // must keep closing that item instead of turning into an unknown-id refusal.
    nameById.set(entry.id, name);
    if (Object.hasOwn(entry.fields, 'status')) latestStatusByName.set(name, entry.fields.status);
  }
  const open: OpenWorkStateTask[] = nameOrder
    .filter(name => !isClosedWorkStateStatus(latestStatusByName.get(name)))
    .map(name => ({ name, id: firstIdByName.get(name)! }));

  const closeId = fields[WORK_STATE_CLOSE_TASK_ID_FIELD];
  const { [WORK_STATE_CLOSE_TASK_ID_FIELD]: _directive, ...effective } = fields;

  if (closeId !== undefined) {
    if (typeof closeId !== 'number' || !Number.isSafeInteger(closeId) || closeId < 1) {
      return { kind: 'refusal', status: 400, reason: `${WORK_STATE_CLOSE_TASK_ID_FIELD} must be a positive integer row id from work_state_read.` };
    }
    const targetName = nameById.get(closeId);
    if (targetName === undefined) {
      return {
        kind: 'refusal',
        status: 409,
        reason: `no task item with id ${closeId} in "${listName}" on this checkout. Read the list (work_state_read shows each item's id) and retry.`,
      };
    }
    const writtenTask = fields.task;
    if (writtenTask !== undefined && writtenTask !== null && String(writtenTask) !== targetName) {
      return {
        kind: 'refusal',
        status: 409,
        reason: `${WORK_STATE_CLOSE_TASK_ID_FIELD} ${closeId} is ${quotedTaskName(targetName)}, but task was ${quotedTaskName(String(writtenTask))}. Pass one of them, not both.`,
      };
    }
    return { kind: 'ok', fields: closeByIdFields(effective, targetName) };
  }

  const writtenTask = fields.task;
  // An empty task string is list-level state (the fold treats it like a missing task), not a close.
  if (writtenTask === undefined || writtenTask === null || writtenTask === '' || !isClosedWorkStateStatus(fields.status)) {
    return { kind: 'ok', fields };
  }
  // An exact name this list has had — open or already closed — closes (or re-closes) as before.
  const taskText = String(writtenTask);
  if (nameOrder.includes(taskText)) return { kind: 'ok', fields };
  // With nothing open, no item can be left behind: finished work recorded in one write saves as it
  // always has. save_goals.py writes a past month's items this way, every one already done.
  if (open.length === 0) return { kind: 'ok', fields };
  // A name the list has never had would save an already-closed duplicate and leave
  // the item the caller meant open. Refuse and name the open items (upstream #7688).
  const candidates = open
    .slice(0, MAX_REFUSED_CLOSE_CANDIDATES)
    .map(task => `${quotedTaskName(task.name)} (id=${task.id})`)
    .join(', ');
  const more = open.length > MAX_REFUSED_CLOSE_CANDIDATES ? ` and ${open.length - MAX_REFUSED_CLOSE_CANDIDATES} more` : '';
  return {
    kind: 'refusal',
    status: 409,
    reason: `${quotedTaskName(taskText)} has never been a task in "${listName}", so this close would save a duplicate instead of closing anything. `
      + `Open items: ${candidates}${more}. Pass an id as ${WORK_STATE_CLOSE_TASK_ID_FIELD}, or copy the task string exactly. `
      + 'To record new finished work, write it with status "doing" first.',
  };
}

/**
 * `resolveWorkStateClose` on whichever list the close targets: the checkout's
 * own, or that of a project merged into it (`ownReadKeys`), which a read shows
 * beside it. What the checkout only reads through its parent or an inherited
 * environment stays out of reach.
 */
export function resolveWorkStateCloseAcrossLists(
  entries: WorkStateEntry[], ownReadKeys: string[], ownProject: string, listName: string, fields: WorkStateFields,
): (Extract<WorkStateCloseResult, { kind: 'ok' }> & { project: string }) | Extract<WorkStateCloseResult, { kind: 'refusal' }> {
  const own = foldSqliteProjectKey(ownProject);
  const projectOf = (entry: WorkStateEntry) => foldSqliteProjectKey(entry.scope_project ?? entry.project);
  const reachable = new Set([own, ...ownReadKeys.map(foldSqliteProjectKey)]);
  const closeId = fields[WORK_STATE_CLOSE_TASK_ID_FIELD];
  let target = own;
  if (closeId !== undefined) {
    const named = entries.find(entry => entry.id === closeId);
    if (named && reachable.has(projectOf(named))) target = projectOf(named);
  } else {
    const taskName = String(fields.task);
    const sameName = entries.filter(entry => String(entry.fields.task) === taskName);
    const known = [...new Set([own, ...sameName.map(projectOf)])].flatMap(key => {
      const task = foldWorkStateList(sameName.filter(entry => projectOf(entry) === key)).tasks.get(taskName);
      return task ? [{ project: key, id: task.id, open: !isClosedWorkStateStatus(task.fields.status) }] : [];
    });
    const holding = known.filter(task => task.open && reachable.has(task.project));
    // Same-name tasks of two projects are separate items, and a repeated request must not go on to the next one.
    if (holding.length > 0 && holding[0].project !== own && known.length > 1) {
      const ids = holding.map(task => task.id).join(', ');
      return {
        kind: 'refusal',
        status: 409,
        reason: `${quotedTaskName(taskName)} is open in "${listName}" of a merged project (${holding.length === 1 ? 'id' : 'ids'} ${ids}). Pass the one you mean as ${WORK_STATE_CLOSE_TASK_ID_FIELD}.`,
      };
    }
    target = holding[0]?.project ?? own;
  }
  // Saved under the spelling the item has.
  const project = target === own ? ownProject : entries.find(entry => projectOf(entry) === target)!.project;
  const result = resolveWorkStateClose(entries, project, listName, fields);
  return result.kind === 'ok' ? { ...result, project } : result;
}

/**
 * The project keys a write to the checkout's own list is saved under. A linked
 * worktree reads its parent checkout's list with its own, but the parent reads
 * only its own rows, so a close goes to each of the two that holds the item.
 * Other updates, and new items, stay on the checkout's own key; so does
 * everything a configured environment merely inherits.
 */
export function workStateWriteKeys(entries: WorkStateEntry[], checkout: Pick<ProjectContext, 'primary' | 'parent' | 'isWorktree'>, fields: WorkStateFields): string[] {
  const { primary, parent, isWorktree } = checkout;
  const task = String(fields.task ?? '');
  if (!isWorktree || parent === null || task === '' || !isClosedWorkStateStatus(fields.status)) return [primary];
  const holding = new Set(entries.filter(entry => String(entry.fields.task ?? '') === task).map(entry => foldSqliteProjectKey(entry.project)));
  const keys = [...new Set([parent, primary])].filter(key => holding.has(foldSqliteProjectKey(key)));
  return keys.length > 0 ? keys : [primary];
}

// The one definition of close-by-id and refuse-unknown-close resolution for
// work-state writes: a close that re-emits the task string inexactly used to
// append an already-closed duplicate and leave the original open forever
// (upstream #7688).
import { describe, expect, it } from 'bun:test';
import { workerFailureText } from '../../../src/servers/mcp-text-format.js';
import type { WorkStateEntry, WorkStateFields } from '../../../src/services/sqlite/work-state.js';
import {
  resolveWorkStateClose,
  workStateWriteKeys,
  WORK_STATE_CLOSE_TASK_ID_FIELD,
} from '../../../src/services/worker/http/work-state-close.js';

let nextEntryId = 1;
function entry(listProject: string, fields: WorkStateFields, id?: number): WorkStateEntry {
  return { id: id ?? nextEntryId++, project: listProject, list_name: 'release', fields, created_at_epoch: 1_000 + nextEntryId };
}

describe('resolveWorkStateClose', () => {
  const project = 'acme';
  const LIST = 'release';
  const entries = (): WorkStateEntry[] => [
    entry(project, { version: '1', status: 'active' }, 1),
    entry(project, { task: 'Fix login bug', status: 'doing', owner: 'ana' }, 2),
    entry(project, { task: 'Fix login bug', note: 'repro found' }, 3),
    entry(project, { task: 'prepare release', status: 'todo' }, 4),
    entry(project, { task: 'publish', status: 'done' }, 5),
  ];

  it('passes ordinary writes and exact closes through unchanged', () => {
    const exactClose = resolveWorkStateClose(entries(), project, LIST, { task: 'Fix login bug', status: 'done' });
    expect(exactClose).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'done' } });
    const reClose = resolveWorkStateClose(entries(), project, LIST, { task: 'publish', status: 'done' });
    expect(reClose).toEqual({ kind: 'ok', fields: { task: 'publish', status: 'done' } });
    const update = resolveWorkStateClose(entries(), project, LIST, { task: 'prepare release', status: 'doing' });
    expect(update).toEqual({ kind: 'ok', fields: { task: 'prepare release', status: 'doing' } });
    const state = resolveWorkStateClose(entries(), project, LIST, { version: '2' });
    expect(state).toEqual({ kind: 'ok', fields: { version: '2' } });
  });

  it('treats an empty task string as list-level state, not an unknown-name close', () => {
    // foldWorkStateList treats an empty task like a missing one, so an empty-string
    // "close" must pass through unchanged instead of being refused with "" as a task name.
    const result = resolveWorkStateClose(entries(), project, LIST, { task: '', status: 'done' });
    expect(result).toEqual({ kind: 'ok', fields: { task: '', status: 'done' } });
  });

  it('targets an item by id, defaults the status to done and never stores the directive', () => {
    const result = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 2 });
    expect(result).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'done' } });
    const withStatus = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 2, status: 'dropped', note: 'wontfix' });
    expect(withStatus).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'dropped', note: 'wontfix' } });
    // A null status only clears the key, so it still defaults to done.
    const nullStatus = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 2, status: null });
    expect(nullStatus).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'done' } });
    // An explicit status may update instead of close.
    const updateById = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 4, status: 'doing' });
    expect(updateById).toEqual({ kind: 'ok', fields: { task: 'prepare release', status: 'doing' } });
  });

  it('refuses a malformed id, an id that names no task item, and a conflicting task string', () => {
    const malformed = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 0 });
    expect(malformed.kind).toBe('refusal');
    if (malformed.kind === 'refusal') expect(malformed.status).toBe(400);
    const wrongType = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: '2' });
    expect(wrongType.kind).toBe('refusal');
    if (wrongType.kind === 'refusal') expect(wrongType.status).toBe(400);
    const unknown = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 999 });
    expect(unknown.kind).toBe('refusal');
    if (unknown.kind === 'refusal') expect(unknown.status).toBe(409);
    // A state row (no task) is not an item.
    const stateRow = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 1 });
    expect(stateRow.kind).toBe('refusal');
    if (stateRow.kind === 'refusal') expect(stateRow.status).toBe(409);
    const conflict = resolveWorkStateClose(entries(), project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 2, task: 'fix the login bug', status: 'done' });
    expect(conflict.kind).toBe('refusal');
    if (conflict.kind === 'refusal') expect(conflict.reason).toContain('"Fix login bug"');
  });

  it('refuses a close of a task name the list has never had, naming the open items with their ids', () => {
    const result = resolveWorkStateClose(entries(), project, LIST, { task: 'fixed the login bug', status: 'done' });
    expect(result.kind).toBe('refusal');
    if (result.kind !== 'refusal') return;
    expect(result.status).toBe(409);
    expect(result.reason).toContain('"fixed the login bug" has never been a task in "release"');
    expect(result.reason).toContain('"Fix login bug" (id=2)');
    expect(result.reason).toContain('"prepare release" (id=4)');
    expect(result.reason).not.toContain('publish');
  });

  it('saves an unknown close when nothing is open, since no item can be left behind', () => {
    const allClosed = [entry(project, { task: 'publish', status: 'done' }, 21)];
    const fields = { task: 'Publish', status: 'done' };
    expect(resolveWorkStateClose(allClosed, project, LIST, fields)).toEqual({ kind: 'ok', fields });
    expect(resolveWorkStateClose([], project, LIST, fields)).toEqual({ kind: 'ok', fields });
  });

  it('gets every id and the advice through the MCP reply, however long the names are', () => {
    for (const name of ['word '.repeat(200), '😀'.repeat(400), 'first line\nsecond line']) {
      const open = Array.from({ length: 7 }, (_, index) => entry(project, { task: `${index}${name}`, status: 'todo' }, Number.MAX_SAFE_INTEGER - index));
      const result = resolveWorkStateClose(open, project, 'l'.repeat(200), { task: name, status: 'done' });
      expect(result.kind).toBe('refusal');
      if (result.kind !== 'refusal') return;
      const relayed = workerFailureText(`Worker API error (409): Not saved: ${result.reason}`);
      for (const { id } of open.slice(0, 5)) expect(relayed).toContain(`(id=${id})`);
      expect(relayed).toContain('and 2 more');
      expect(relayed).toEndWith('write it with status "doing" first.');
      expect(relayed.isWellFormed()).toBe(true);
    }
  });

  it('accepts any row id carrying the task name, so ids shown before a sync keep closing the item', () => {
    const history = [
      entry(project, { task: 'Fix login bug', status: 'doing' }, 9),
      entry(project, { task: 'Fix login bug', note: 'first seen by the read' }, 12),
      entry(project, { task: 'prepare release', status: 'todo' }, 13),
    ];
    const byFirst = resolveWorkStateClose(history, project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 9 });
    expect(byFirst).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'done' } });
    const byLaterDuplicate = resolveWorkStateClose(history, project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 12, status: 'dropped' });
    expect(byLaterDuplicate).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'dropped' } });
    // A sync replay inserting an older same-name write must not retire the id a read already showed.
    const afterSync = [
      entry(project, { task: 'Fix login bug', status: 'doing' }, 5),
      entry(project, { task: 'Fix login bug', note: 'first seen by the read' }, 12),
    ];
    const previouslyShown = resolveWorkStateClose(afterSync, project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 12 });
    expect(previouslyShown).toEqual({ kind: 'ok', fields: { task: 'Fix login bug', status: 'done' } });
  });

  it('keeps an adopted sibling project and its history out of the resolution', () => {
    const adopted = [entry('legacy-acme', { task: 'Fix login bug', status: 'doing' }, 31)];
    expect(resolveWorkStateClose(adopted, project, LIST, { [WORK_STATE_CLOSE_TASK_ID_FIELD]: 31 }).kind).toBe('refusal');
    const reworded = resolveWorkStateClose([...adopted, entry(project, { task: 'publish' }, 32)], project, LIST, { task: 'login', status: 'done' });
    expect(reworded.kind).toBe('refusal');
    if (reworded.kind === 'refusal') expect(reworded.reason).not.toContain('Fix login bug');
  });
});

describe('workStateWriteKeys', () => {
  const done = { task: 'ship', status: 'done' };
  const rows = [
    entry('Acme', { task: 'ship', status: 'todo' }),
    entry('acme/fix', { task: 'ship', status: 'doing' }),
    entry('acme/fix', { task: 'docs', status: 'todo' }),
    entry('shared', { task: 'plan', status: 'todo' }),
  ];

  it('saves a worktree close under each of its own and its parent key that holds the item', () => {
    const worktree = { primary: 'acme/fix', parent: 'acme', isWorktree: true };
    expect(workStateWriteKeys(rows, worktree, done)).toEqual(['acme', 'acme/fix']);
    expect(workStateWriteKeys(rows.slice(0, 1), worktree, done)).toEqual(['acme']);
    expect(workStateWriteKeys(rows, worktree, { task: 'docs', status: 'done' })).toEqual(['acme/fix']);
    expect(workStateWriteKeys(rows, worktree, { task: 'ship', status: 'blocked' })).toEqual(['acme/fix']);
    expect(workStateWriteKeys(rows, worktree, { task: 'new', status: 'done' })).toEqual(['acme/fix']);
  });

  it('keeps every other close on the checkout\'s own key', () => {
    // A list a configured environment inherits, and a submodule under its superproject.
    expect(workStateWriteKeys(rows, { primary: 'business-b', parent: null, isWorktree: false }, { task: 'plan', status: 'done' })).toEqual(['business-b']);
    expect(workStateWriteKeys(rows, { primary: 'acme/fix', parent: 'acme', isWorktree: false }, done)).toEqual(['acme/fix']);
  });
});

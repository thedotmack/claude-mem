import { describe, it, expect } from 'bun:test';
import type { WorkStateEntry, WorkStateFields } from '../../../src/services/sqlite/work-state.js';
import {
  buildWorkStateContextSection,
  foldWorkStateList,
  renderWorkStateLines,
  renderWorkStateList,
  WORK_STATE_SECTION_HEADING,
} from '../../../src/services/context/sections/WorkStateRenderer.js';
import { WORK_STATE_RULE } from '../../../src/shared/memory-instructions.js';

const NOW_EPOCH = Date.UTC(2026, 9, 2, 12, 0, 0);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

let nextEntryId = 1;
function entry(listName: string, fields: WorkStateFields, ageMs: number): WorkStateEntry {
  return { id: nextEntryId++, project: 'acme', list_name: listName, fields, created_at_epoch: NOW_EPOCH - ageMs };
}

// The release the notch fixture modelled: 13.25.2 blocked on the npm token, then 13.25.3.
function releaseEntries(): WorkStateEntry[] {
  return [
    entry('release', { version: '13.25.2', status: 'blocked', blocked_on: 'npm token' }, 3 * DAY_MS),
    entry('release', { task: 'publish', status: 'todo' }, 3 * DAY_MS),
    entry('release', { task: 'pointer-comments', status: 'todo', issues: '3606 3794 4065 3829' }, 3 * DAY_MS),
    entry('release', { task: 'timeout-decision', status: 'todo' }, 3 * DAY_MS),
    entry('release', { version: '13.25.3', status: 'active', blocked_on: null }, 5 * MINUTE_MS),
    entry('release', { task: 'publish', status: 'dropped', reason: 'superseded by 13.25.3' }, 5 * MINUTE_MS),
    entry('release', { task: 'pointer-comments', status: 'doing' }, 5 * MINUTE_MS),
  ];
}

describe('foldWorkStateList', () => {
  it('keeps the latest value of each key, separately for the list state and each task', () => {
    const folded = foldWorkStateList([
      entry('plan', { phase: 'plan', step: 1 }, 10 * MINUTE_MS),
      entry('plan', { task: 'write-tests', status: 'todo' }, 9 * MINUTE_MS),
      entry('plan', { step: 2 }, 8 * MINUTE_MS),
      entry('plan', { task: 'write-tests', status: 'done', note: 'all green' }, 7 * MINUTE_MS),
      entry('plan', { task: 'open-pr' }, 6 * MINUTE_MS),
    ]);

    expect(folded.state).toEqual({ phase: 'plan', step: 2 });
    expect(folded.stateUpdatedAtEpoch).toBe(NOW_EPOCH - 8 * MINUTE_MS);
    expect([...folded.tasks.keys()]).toEqual(['write-tests', 'open-pr']);
    expect(folded.tasks.get('write-tests')).toEqual({
      fields: { task: 'write-tests', status: 'done', note: 'all green' },
      updatedAtEpoch: NOW_EPOCH - 7 * MINUTE_MS,
      // The creating write's row id, not the latest write's.
      id: 2,
    });
  });

  it('keeps the creating write as a task id when a rewrite would otherwise orphan the item', () => {
    const entries = [
      entry('plan', { task: 'write-tests', status: 'todo' }, 9 * MINUTE_MS),
      entry('plan', { task: 'write-tests', status: 'done', note: 'all green' }, 7 * MINUTE_MS),
    ];

    expect(foldWorkStateList(entries).tasks.get('write-tests')?.id).toBe(entries[0].id);
  });
});

describe('renderWorkStateList', () => {
  it('shows what is open with how long ago each item last changed, skipping cleared keys', () => {
    expect(renderWorkStateList('release', foldWorkStateList(releaseEntries()), NOW_EPOCH)).toEqual([
      '- release: version=13.25.3, status=active, updated 5 minutes ago',
      '  - [doing] pointer-comments (issues=3606 3794 4065 3829), updated 5 minutes ago',
      '  - [todo] timeout-decision, updated about 3 days ago',
    ]);
  });

  it('keeps every line of a multi-line value inside its own list item', () => {
    const folded = foldWorkStateList([
      entry('deploy', { plan: '1. build\n- publish', status: 'active' }, MINUTE_MS),
      entry('deploy', { task: 'notes', status: 'todo', detail: 'first\r\n- [done] not a task' }, MINUTE_MS),
    ]);

    expect(renderWorkStateList('deploy', folded, NOW_EPOCH).join('\n')).toBe([
      '- deploy: plan=1. build',
      '  - publish, status=active, updated 1 minute ago',
      '  - [todo] notes (detail=first',
      '    - [done] not a task), updated 1 minute ago',
    ].join('\n'));
  });

  it('hides done and dropped tasks, and a list whose own status is done', () => {
    const finished = foldWorkStateList([
      entry('migration', { migration: 'sqlite-v8', status: 'done' }, MINUTE_MS),
      entry('migration', { task: 'backup', status: 'done' }, MINUTE_MS),
      entry('migration', { task: 'rollback-plan', status: 'dropped' }, MINUTE_MS),
    ]);

    expect(renderWorkStateList('migration', finished, NOW_EPOCH)).toEqual([]);
  });

  it('still shows a task left open in a list that was closed', () => {
    const closedWithOpenTask = foldWorkStateList([
      entry('migration', { migration: 'sqlite-v8', status: 'done' }, MINUTE_MS),
      entry('migration', { task: 'drop-old-table', status: 'todo' }, MINUTE_MS),
    ]);

    expect(renderWorkStateList('migration', closedWithOpenTask, NOW_EPOCH)).toEqual([
      '- migration',
      '  - [todo] drop-old-table, updated 1 minute ago',
    ]);
  });

  it('shows closed items when asked to', () => {
    const lines = renderWorkStateList('release', foldWorkStateList(releaseEntries()), NOW_EPOCH, true);

    expect(lines).toContain('  - [dropped] publish (reason=superseded by 13.25.3), updated 5 minutes ago');
  });

  it('leads task lines with their stable id when asked, leaving the default shape untouched', () => {
    const folded = foldWorkStateList(releaseEntries());

    expect(renderWorkStateList('release', folded, NOW_EPOCH, false, true)).toEqual([
      '- release: version=13.25.3, status=active, updated 5 minutes ago',
      `  - [doing] pointer-comments (id=${folded.tasks.get('pointer-comments')!.id}, issues=3606 3794 4065 3829), updated 5 minutes ago`,
      `  - [todo] timeout-decision (id=${folded.tasks.get('timeout-decision')!.id}), updated about 3 days ago`,
    ]);
  });
});

describe('renderWorkStateLines', () => {
  it('puts the most recently written list first', () => {
    const entries = [
      entry('todo', { task: 'update-docs', status: 'todo' }, 2 * DAY_MS),
      ...releaseEntries(),
    ];

    const lines = renderWorkStateLines(entries, NOW_EPOCH);

    expect(lines[0]).toStartWith('- release:');
    expect(lines.slice(-2)).toEqual(['- todo', '  - [todo] update-docs, updated about 2 days ago']);
  });
});

describe('buildWorkStateContextSection', () => {
  it('lists what is still open and leaves the rule to the MCP server instructions', () => {
    const section = buildWorkStateContextSection(releaseEntries(), NOW_EPOCH);

    expect(section).toStartWith(`${WORK_STATE_SECTION_HEADING}\n- release: version=13.25.3`);
    expect(section).toEndWith('  - [todo] timeout-decision, updated about 3 days ago');
    expect(section).not.toContain('# Work state: your to-do lists');
    expect(section).not.toContain(WORK_STATE_RULE.split('\n')[1]);
  });

  it('leaves the owner-goals snapshot to the Goals panel in My Work', () => {
    const entries = [...releaseEntries(), entry('owner-goals', { task: 'Priority: Ship it', status: 'todo', evidence: '2026-10-18 22:11 | ship it' }, MINUTE_MS),
      entry('owner-goals/2025-11-18', { task: 'Open ask: Old ask', status: 'todo', evidence: '2025-11-20 10:00 | old ask' }, MINUTE_MS)];
    const section = buildWorkStateContextSection(entries, NOW_EPOCH);
    expect(section).not.toContain('owner-goals');
    expect(section).toContain('- release: version=13.25.3');
  });

  it('leaves My Focus areas and placements to My Work', () => {
    const entries = [...releaseEntries(), entry('my-focus', { task: 'Focus area: fa_viewer', name: 'Viewer', status: 'suggested' }, MINUTE_MS)];
    const section = buildWorkStateContextSection(entries, NOW_EPOCH);
    expect(section).not.toContain('my-focus');
    expect(section).toContain('- release: version=13.25.3');
  });

  it('renders nothing when nothing is open', () => {
    expect(buildWorkStateContextSection([], NOW_EPOCH)).toBe('');
    const closed = [entry('release', { task: 'ship', status: 'done' }, MINUTE_MS)];
    expect(buildWorkStateContextSection(closed, NOW_EPOCH)).toBe('');
  });

  it('keeps all tasks when the last one is shorter than the omission notice', () => {
    const entries = [
      entry('release', { task: 'Check packages', note: 'Run tests\nReview changes' }, MINUTE_MS),
      entry('release', { task: '发布 🚀' }, MINUTE_MS),
    ];
    const full = buildWorkStateContextSection(entries, NOW_EPOCH);

    expect(buildWorkStateContextSection(entries, NOW_EPOCH, full.length)).toBe(full);
  });

  it.each([1, 9])('keeps the list name when the omitted count drops to %i', count => {
    const entries = Array.from({ length: count }, (_, i) =>
      entry('release', { task: `Check the release notes for package ${i}` }, MINUTE_MS));
    const expected = `${WORK_STATE_SECTION_HEADING}\n- release\n- ...${count} more line${count === 1 ? '' : 's'}; read them with work_state_read`;
    const minimum = `${WORK_STATE_SECTION_HEADING}\n- ...${count + 1} more lines; read them with work_state_read`;

    expect(buildWorkStateContextSection(entries, NOW_EPOCH, expected.length)).toBe(expected);
    expect(buildWorkStateContextSection(entries, NOW_EPOCH, expected.length - 1)).toBe(minimum);
    expect(buildWorkStateContextSection(entries, NOW_EPOCH, 0)).toBe(minimum);
  });

  it('stays within its character limit and says how many lines it left out', () => {
    const entries = releaseEntries();
    const fullSection = buildWorkStateContextSection(entries, NOW_EPOCH);
    const characterLimit = fullSection.length - 40;

    const truncatedSection = buildWorkStateContextSection(entries, NOW_EPOCH, characterLimit);

    expect(truncatedSection.length).toBeLessThanOrEqual(characterLimit);
    expect(truncatedSection).toMatch(/\n- \.\.\.\d+ more lines?; read them with work_state_read$/);
    const keptPart = truncatedSection.slice(0, truncatedSection.lastIndexOf('\n- ...'));
    expect(fullSection.startsWith(keptPart)).toBe(true);
  });
});

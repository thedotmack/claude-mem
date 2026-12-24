// Branch-scoped memory: the branch a memory was learned on shows beside it,
// in the viewer's feed rows and in MCP text, and nothing shows when unstamped.
import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { PaginationHelper } from '../../src/services/worker/PaginationHelper.js';
import { formatMcpPayload } from '../../src/servers/mcp-text-format.js';
import { FormattingService, branchTag } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

const SHA = 'a'.repeat(40);

describe('branch label', () => {
  it('carries the branch on viewer feed rows for observations and summaries', () => {
    const store = new SessionStore(':memory:');
    const id = store.createSDKSession('content-label', 'label-project', 'prompt');
    store.ensureMemorySessionIdRegistered(id, 'mem-label');
    const observation = (title: string, stamp: Record<string, string>) => ({
      type: 'discovery', title, subtitle: null, facts: [], narrative: title,
      concepts: [], files_read: [], files_modified: [], ...stamp,
    });
    store.storeObservations('mem-label', 'label-project', [
      observation('Stamped', { branch: 'feature/login', commit_sha: SHA }),
      observation('Unstamped', {}),
    ], { request: 'Add login', investigated: '', learned: '', completed: '', next_steps: '', notes: null } as any,
    1, 0, undefined, undefined, { summaryGitHead: { branch: 'feature/login', commitSha: SHA } });

    const pagination = new PaginationHelper({ getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0]);
    const rows = pagination.getObservations(0, 10, 'label-project').items as any[];
    expect(rows.find(row => row.title === 'Stamped')?.branch).toBe('feature/login');
    expect(rows.find(row => row.title === 'Unstamped')?.branch ?? null).toBeNull();
    const summaries = pagination.getSummaries(0, 10, 'label-project').items as any[];
    expect(summaries[0]?.branch).toBe('feature/login');
    store.close();
  });

  it('names the branch in MCP text only when the record has one', () => {
    const text = formatMcpPayload('search', { observations: [
      { id: 1, title: 'On a branch', project: 'p', branch: 'feature/login' },
      { id: 2, title: 'No branch', project: 'p', branch: null },
    ] }).content[0].text;
    expect(text).toContain('#1 — On a branch (p) [branch feature/login]');
    expect(text).toContain('#2 — No branch (p)');
    expect(text).not.toContain('#2 — No branch (p) [branch');
  });

  it('names the branch in the worker-rendered search rows the MCP tools pass through', () => {
    ModeManager.getInstance().loadMode('code');
    const formatter = new FormattingService();
    const base = { id: 3, type: 'discovery', title: 'Cache rule', created_at_epoch: Date.now(), narrative: 'n' } as any;
    expect(formatter.formatObservationSearchRow({ ...base, branch: 'feature/login' }, '').row).toContain('Cache rule [branch feature/login]');
    expect(formatter.formatObservationSearchRow({ ...base, branch: null }, '').row).not.toContain('[branch');
    expect(formatter.formatSessionSearchRow({ id: 4, request: 'Add login', created_at_epoch: Date.now(), branch: 'main' } as any, '').row)
      .toContain('Add login [branch main]');
    expect(formatter.formatObservationIndex({ ...base, branch: 'a|b' }, 0)).toContain('[branch a\\|b]');
    expect(branchTag('  ')).toBe('');
  });

  it('preserves session branch in timeline queries and renders it in SearchManager.timeline()', async () => {
    ModeManager.getInstance().loadMode('code');
    const store = new SessionStore(':memory:');
    try {
      const s1 = store.createSDKSession('content-tl-1', 'tl-project', 'prompt 1');
      store.ensureMemorySessionIdRegistered(s1, 'mem-tl-1');
      const s2 = store.createSDKSession('content-tl-2', 'tl-project', 'prompt 2');
      store.ensureMemorySessionIdRegistered(s2, 'mem-tl-2');

      const t1 = Date.UTC(2025, 4, 10, 10, 0, 0);
      const t2 = Date.UTC(2025, 4, 10, 10, 5, 0);
      const obsInput = (title: string, stamp: { branch?: string; commit_sha?: string }) => ({
        type: 'discovery', title, subtitle: null, facts: [], narrative: title,
        concepts: [], files_read: [], files_modified: ['src/auth.ts'], ...stamp,
      });

      const stamped = store.storeObservations(
        'mem-tl-1',
        'tl-project',
        [obsInput('Stamped obs', { branch: 'feature/obs-branch', commit_sha: SHA })],
        { request: 'Add login', investigated: '', learned: '', completed: '', next_steps: '', notes: null },
        1, 0, t1, undefined,
        { summaryGitHead: { branch: 'feature/summary-branch', commitSha: SHA } },
      );
      const unstamped = store.storeObservations(
        'mem-tl-2',
        'tl-project',
        [obsInput('Unstamped obs', {})],
        { request: 'Follow-up cleanup', investigated: '', learned: '', completed: '', next_steps: '', notes: null },
        1, 0, t2,
      );

      const obsId = stamped.observationIds[0];
      const byObs = store.getTimelineAroundObservation(obsId, t1, 5, 5, 'tl-project');
      const byTs = store.getTimelineAroundTimestamp(t1, 5, 5, 'tl-project');

      for (const timeline of [byObs, byTs]) {
        const stampedSess = timeline.sessions.find(s => s.id === stamped.summaryId);
        const unstampedSess = timeline.sessions.find(s => s.id === unstamped.summaryId);
        expect(stampedSess?.branch).toBe('feature/summary-branch');
        expect(unstampedSess?.branch).toBeNull();
      }

      const manager = new SearchManager(
        new SessionSearch(store.db),
        store,
        null,
        new FormattingService(),
        new TimelineService(),
      );
      const rendered = await manager.timeline({ anchor: obsId, depth_before: 5, depth_after: 5, project: 'tl-project' });
      const text = rendered.content[0].text;
      const stampedSessionLine = text.split('\n').find(line => line.includes(`#S${stamped.summaryId}`));
      const unstampedSessionLine = text.split('\n').find(line => line.includes(`#S${unstamped.summaryId}`));

      expect(stampedSessionLine).toContain('Add login [branch feature/summary-branch]');
      expect(unstampedSessionLine).toContain('Follow-up cleanup');
      expect(unstampedSessionLine).not.toContain('[branch');
      expect(text).toContain('Stamped obs [branch feature/obs-branch]');

      const sessionAnchored = await manager.timeline({ anchor: `S${stamped.summaryId}`, depth_before: 5, depth_after: 5, project: 'tl-project' });
      const anchoredLine = sessionAnchored.content[0].text.split('\n').find(line => line.includes(`#S${stamped.summaryId}`));
      expect(anchoredLine).toContain('Add login [branch feature/summary-branch]');
      expect(anchoredLine).toContain('<- **ANCHOR**');
    } finally {
      store.close();
    }
  });
});

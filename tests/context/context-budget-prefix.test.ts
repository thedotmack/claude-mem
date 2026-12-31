import { beforeEach, describe, expect, it } from 'bun:test';
import { CONTEXT_OUTPUT_LIMIT, fitContextToBudget } from '../../src/services/context/ContextBudget.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { renderContextFromRows } from '../../src/services/context/ContextBuilder.js';
import type { ContextConfig, Observation, SessionSummary } from '../../src/services/context/types.js';

const config: ContextConfig = {
  totalObservationCount: 50, fullObservationCount: 0, sessionCount: 0,
  showReadTokens: false, showWorkTokens: false, observationTypes: new Set(),
  observationConcepts: new Set(), fullObservationField: 'narrative',
  showLastSummary: false, showLastMessage: false, mainAgentOnly: false,
};

function observation(id: number): Observation {
  const epoch = Date.UTC(2026, 0, 20) - id * 60_000;
  return {
    id, memory_session_id: `memory-${id}`, type: 'discovery',
    title: `Observation ${id}: ${'x'.repeat(360 + (id % 3) * 80)}`,
    subtitle: null, narrative: null, facts: null, concepts: null,
    files_read: null, files_modified: null, discovery_tokens: 0,
    created_at: new Date(epoch).toISOString(), created_at_epoch: epoch,
  };
}

function summary(id: number): SessionSummary {
  const epoch = Date.UTC(2026, 0, 19) - id * 60_000;
  return {
    id, memory_session_id: `summary-memory-${id}`,
    request: `Summary ${id}: ${'s'.repeat(950 + (id % 3) * 60)}`,
    investigated: null, learned: null, completed: null, next_steps: null,
    created_at: new Date(epoch).toISOString(), created_at_epoch: epoch,
  };
}

const scope = (cfg: ContextConfig) => ({ config: cfg, cwd: process.cwd() });
function unlimited(observations: Observation[], summaries: SessionSummary[], cfg: ContextConfig): string {
  return renderContextFromRows({ observations, summaries }, {
    full: true, includeHealthWarning: false,
  }, false, scope(cfg)).text;
}

describe('context budget retains the largest fitting timeline prefix', () => {
  beforeEach(() => ModeManager.getInstance().loadMode('code'));
  for (const reserveChars of [0, 700]) {
    it(`keeps every observation that fits the actual agent render (${reserveChars} reserved characters)`, () => {
      const observations = Array.from({ length: 30 }, (_, i) => observation(i + 1));
      const limit = CONTEXT_OUTPUT_LIMIT - reserveChars;
      const expected = observations.reduce((count, _, i) =>
        unlimited(observations.slice(0, i + 1), [], config).length <= limit ? i + 1 : count, 0);
      expect(expected).toBeGreaterThan(15);
      expect(expected).toBeLessThan(30);

      const result = renderContextFromRows({ observations, summaries: [] }, {
        includeHealthWarning: false, reserveChars,
      }, false, scope(config));

      expect(result.stats?.observation_count).toBe(expected);
      expect(result.text).toBe(unlimited(observations.slice(0, expected), [], config));
      expect(result.text.length).toBeLessThanOrEqual(limit);
      expect(unlimited(observations.slice(0, expected + 1), [], config).length).toBeGreaterThan(limit);
    });
  }

  it('keeps the newest complete facts that fit alongside the timeline', () => {
    const observations = [1, 2, 3, 4].map(id => ({
      ...observation(id), facts: JSON.stringify(['Exact code ' + id + ' ' + 'f'.repeat(200)]),
    }));
    const cfg = { ...config, fullObservationField: 'facts' as const, fullObservationCount: 4 };
    const fit = (limit: number) => renderContextFromRows({ observations, summaries: [] }, {
      reserveChars: CONTEXT_OUTPUT_LIMIT - limit, includeHealthWarning: false,
    }, false, scope(cfg));
    const two = unlimited(observations, [], { ...cfg, fullObservationCount: 2 });
    expect(fit(two.length).text).toBe(two);
    expect(fit(two.length - 1).text).toBe(unlimited(observations, [], { ...cfg, fullObservationCount: 1 }));

    // A busy timeline can make even one fact too large alongside every title.
    const threeRows = unlimited(observations.slice(0, 3), [], { ...cfg, fullObservationCount: 1 });
    const busy = fit(threeRows.length);
    expect(busy.text).toBe(threeRows);
    expect(busy.stats?.observation_count).toBe(3);

    observations[0].facts = JSON.stringify(['x'.repeat(CONTEXT_OUTPUT_LIMIT)]);
    const titles = unlimited(observations, [], { ...cfg, fullObservationCount: 0 });
    expect(fit(titles.length).text).toBe(titles);
  });

  it('fits more complete facts in the space left after giving up a title for the newest block', () => {
    const observations = Array.from({ length: 20 }, (_, index) => ({
      ...observation(index + 1), facts: JSON.stringify(['f'.repeat(index === 0 ? 400 : 200)]),
    }));
    const cfg = { ...config, fullObservationField: 'facts' as const, fullObservationCount: 5 };
    const kept = observations.slice(0, -1);
    const two = unlimited(kept, [], { ...cfg, fullObservationCount: 2 });
    // All titles fit on their own. The newest fact block needs one title's space.
    expect(unlimited(observations, [], { ...cfg, fullObservationCount: 0 }).length).toBeLessThan(two.length);
    expect(unlimited(observations, [], { ...cfg, fullObservationCount: 1 }).length).toBeGreaterThan(two.length);

    const fit = (limit: number) => renderContextFromRows({ observations, summaries: [] }, {
      reserveChars: CONTEXT_OUTPUT_LIMIT - limit, includeHealthWarning: false,
    }, false, scope(cfg));
    expect(fit(two.length).text).toBe(two);
    expect(fit(two.length - 1).text).toBe(unlimited(kept, [], { ...cfg, fullObservationCount: 1 }));
  });

  it('keeps the largest fitting session prefix before reducing observations', () => {
    const observations = [observation(1), observation(2)];
    const summaries = Array.from({ length: 12 }, (_, i) => summary(i + 1));
    const cfg = { ...config, sessionCount: summaries.length };
    const expected = summaries.reduce((count, _, i) =>
      unlimited(observations, summaries, { ...cfg, sessionCount: i + 1 }).length <= CONTEXT_OUTPUT_LIMIT
        ? i + 1 : count, 0);
    expect(expected).toBeGreaterThan(6);
    expect(expected).toBeLessThan(12);

    const result = renderContextFromRows({ observations, summaries }, {
      includeHealthWarning: false,
    }, false, scope(cfg));

    expect(result.text).toBe(unlimited(observations, summaries, { ...cfg, sessionCount: expected }));
    expect(result.stats?.observation_count).toBe(observations.length);
    expect(result.text.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT);
  });

  it.each(['latest', 'inline'])('keeps the complete %s handoff and as many older titles as fit alongside the same observations', layout => {
    const observations = [observation(1), observation(2)];
    const summaries = Array.from({ length: 7 }, (_, i) => summary(i + 1));
    const latest = summaries[0];
    if (layout === 'latest') {
      latest.created_at_epoch = observations[0].created_at_epoch;
      latest.created_at = observations[0].created_at;
    }
    latest.completed = 'The export tests passed.';
    latest.next_steps = 'Check Excel on Windows.';
    latest.notes = 'Hold the release until the manual check passes.';
    const cfg = { ...config, sessionCount: summaries.length, showLastSummary: true };
    const workStateSection = 'Open work\n' + 'w'.repeat(2000);
    const render = (sessionCount: number, full: boolean, reserveChars = 0, forHuman = false) =>
      renderContextFromRows({ observations, summaries }, {
        workStateSection, full, reserveChars, includeHealthWarning: false,
        platformSource: layout === 'inline' ? 'codex' : undefined,
      }, forHuman, scope({ ...cfg, sessionCount }));

    // Space for exactly four titles with details. The work state is agent-only,
    // so the preview has room to show the whole selection.
    const expected = render(4, true).text;
    const reserve = CONTEXT_OUTPUT_LIMIT - expected.length;
    expect(reserve).toBeGreaterThan(0);
    expect(expected).toContain(latest.notes);
    expect(render(5, true).text.length).toBeGreaterThan(expected.length);
    const result = render(7, false, reserve);
    expect(result.text).toBe(expected);
    expect(result.stats?.observation_count).toBe(observations.length);
    expect(render(7, false, reserve, true).text).toBe(render(4, true, 0, true).text);
    expect(render(7, false, reserve + 1).text).toBe(render(3, true).text);
    const one = render(1, true).text;
    expect(render(7, false, CONTEXT_OUTPUT_LIMIT - one.length).text).toBe(one);
    latest.next_steps = 'Check LibreOffice on Linux.';
    expect(render(7, false, reserve).text).toContain(latest.next_steps);
  });

  it('keeps the old title selection when even one complete handoff would displace observations', () => {
    const observations = [observation(1), observation(2)];
    const summaries = [summary(1), summary(2), summary(3)];
    const latest = summaries[0];
    latest.next_steps = 'x'.repeat(3000);
    const cfg = { ...config, sessionCount: 3, showLastSummary: true };
    const render = (reserveChars = 0) => renderContextFromRows({ observations, summaries }, {
      includeHealthWarning: false, reserveChars,
    }, false, scope(cfg)).text;
    // A newer observation already suppresses these fields.
    expect(render()).toBe(unlimited(observations, summaries, { ...cfg, showLastSummary: false }));
    latest.created_at_epoch = observations[0].created_at_epoch;
    latest.created_at = observations[0].created_at;
    const onlyLatest = unlimited(observations, summaries, { ...cfg, sessionCount: 1 });
    const reserve = CONTEXT_OUTPUT_LIMIT - onlyLatest.length + 1;
    expect(render(reserve)).toBe(unlimited(observations, summaries, { ...cfg, showLastSummary: false }));
  });

  it('refines a coarse reduction with logarithmically many render probes', () => {
    const items = Array.from({ length: 4096 }, (_, i) => i);
    let renders = 0;
    const result = fitContextToBudget(items, config, rows => {
      renders++;
      return 'x'.repeat(rows.length);
    }, 3001);
    expect(result.observationCount).toBe(3001);
    expect(renders).toBeLessThanOrEqual(14);
    expect(result.overBudget).toBe(false);
    expect(config.sessionCount).toBe(0);
  });
});

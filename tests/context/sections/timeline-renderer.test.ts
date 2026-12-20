import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { renderContextFromRows } from '../../../src/services/context/ContextBuilder.js';
import {
  buildHumanTimelineEntries,
  renderAgentTimeline,
} from '../../../src/services/context/sections/TimelineRenderer.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { compactTime, createTimelineDateFormatters } from '../../../src/shared/timeline-formatting.js';
import type {
  ContextConfig,
  Observation,
  SessionSummary,
  TimelineItem,
} from '../../../src/services/context/types.js';

const BASE_CONFIG: ContextConfig = {
  totalObservationCount: 50,
  fullObservationCount: 0,
  sessionCount: 3,
  showReadTokens: false,
  showWorkTokens: false,
  observationTypes: new Set(['discovery']),
  observationConcepts: new Set(),
  fullObservationField: 'narrative',
  showLastSummary: true,
  showLastMessage: false,
  mainAgentOnly: false,
};

function makeObservation(
  id: number,
  createdAt: string,
  title: string,
  overrides: Partial<Observation> = {},
): Observation {
  return {
    id,
    memory_session_id: 's1',
    type: 'discovery',
    title,
    subtitle: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    discovery_tokens: 0,
    created_at: createdAt,
    created_at_epoch: Date.parse(createdAt),
    ...overrides,
  };
}

function makeSummary(
  id: number,
  createdAt: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id,
    memory_session_id: 's1',
    request: 'Session summary',
    investigated: 'Checked X',
    learned: null,
    completed: null,
    next_steps: null,
    created_at: createdAt,
    created_at_epoch: Date.parse(createdAt),
    ...overrides,
  };
}

let priorMode: unknown;
let priorModeId: unknown;

beforeEach(() => {
  const mode = ModeManager.getInstance();
  priorMode = Reflect.get(mode, 'activeMode');
  priorModeId = Reflect.get(mode, 'activeModeId');
  mode.loadMode('code');
});

afterEach(() => {
  const mode = ModeManager.getInstance();
  Reflect.set(mode, 'activeMode', priorMode);
  Reflect.set(mode, 'activeModeId', priorModeId);
});

describe('renderAgentTimeline summary clock reset', () => {
  it('resets lastTime across an expanded summary break and matches human timeline time visibility', () => {
    const obsTime = '2026-11-13T12:00:00';
    const summaryDisplayTime = '2026-11-13T11:30:00';
    const dates = createTimelineDateFormatters();
    const expectedClock = compactTime(dates.formatTime(obsTime));
    const expectedSummaryTime = dates.formatDateTime(summaryDisplayTime);
    const icon = ModeManager.getInstance().getTypeIcon('discovery');

    const timeline: TimelineItem[] = [
      { type: 'observation', data: makeObservation(1, obsTime, 'First') },
      {
        type: 'summary',
        data: {
          ...makeSummary(2, obsTime),
          displayEpoch: Date.parse(obsTime),
          displayTime: summaryDisplayTime,
          shouldShowLink: false,
        },
      },
      { type: 'observation', data: makeObservation(3, obsTime, 'Second', { memory_session_id: 's2' }) },
      { type: 'observation', data: makeObservation(4, obsTime, 'Third', { memory_session_id: 's2' }) },
    ];

    const lines = renderAgentTimeline(timeline, new Set(), BASE_CONFIG, 2);

    expect(lines).toEqual([
      `### ${dates.formatDate(obsTime)}`,
      `1 ${expectedClock} ${icon} First`,
      `S2 Session summary (${expectedSummaryTime})`,
      '**Investigated**: Checked X',
      '',
      `3 ${expectedClock} ${icon} Second`,
      `4 " ${icon} Third`,
    ]);

    const humanEntries = buildHumanTimelineEntries(timeline, new Set(), BASE_CONFIG, '/fixture', 2);
    const humanObsEntries = humanEntries.filter(entry => !entry.summary);
    expect(humanObsEntries).toHaveLength(3);
    expect(humanObsEntries[0].linesWithTime).toBeUndefined();
    expect(humanObsEntries[1].linesWithTime).toBeUndefined();
    expect(humanObsEntries[2].linesWithTime).toBeDefined();
  });

  it.each([
    ['default agent context (unexpanded summary)', undefined, false],
    ['codex agent context (inline expanded summary)', 'codex', true],
  ] as [string, string | undefined, boolean][])(
    'prints an explicit clock after a summary through renderContextFromRows in %s',
    (_label, platformSource, expectExpanded) => {
      const obs1 = makeObservation(1, '2026-11-13T12:00:00', 'First');
      const summary2 = makeSummary(2, '2026-11-13T12:00:10');
      const obs3 = makeObservation(3, '2026-11-13T12:00:20', 'Second', { memory_session_id: 's2' });
      const obs4 = makeObservation(4, '2026-11-13T12:00:30', 'Third', { memory_session_id: 's2' });

      const dates = createTimelineDateFormatters();
      const expectedClock = compactTime(dates.formatTime(obs1.created_at));
      const expectedSummaryTime = dates.formatDateTime(summary2.created_at);
      const icon = ModeManager.getInstance().getTypeIcon('discovery');

      const { text } = renderContextFromRows(
        { observations: [obs4, obs3, obs1], summaries: [summary2] },
        { includeHealthWarning: false, ...(platformSource ? { platformSource } : {}) },
        false,
        { config: BASE_CONFIG, cwd: '/fixture' },
      );

      const lines = text.split('\n');
      const dayIdx = lines.indexOf(`### ${dates.formatDate(obs1.created_at)}`);
      expect(dayIdx).toBeGreaterThan(-1);

      const expectedTimeline = [
        `### ${dates.formatDate(obs1.created_at)}`,
        `1 ${expectedClock} ${icon} First`,
        `S2 Session summary (${expectedSummaryTime})`,
        ...(expectExpanded ? ['**Investigated**: Checked X', ''] : []),
        `3 ${expectedClock} ${icon} Second`,
        `4 " ${icon} Third`,
      ];

      expect(lines.slice(dayIdx)).toEqual(expectedTimeline);
    },
  );

  it('prints an explicit clock on a full observation rendered immediately after a summary', () => {
    const obs1 = makeObservation(1, '2026-11-13T12:00:00', 'First', { narrative: 'First detail' });
    const summary2 = makeSummary(2, '2026-11-13T12:00:10');
    const obs3 = makeObservation(3, '2026-11-13T12:00:20', 'Second', {
      memory_session_id: 's2',
      narrative: 'Second detail',
    });
    const obs4 = makeObservation(4, '2026-11-13T12:00:30', 'Third', {
      memory_session_id: 's2',
      narrative: 'Third detail',
    });

    const dates = createTimelineDateFormatters();
    const expectedClock = compactTime(dates.formatTime(obs1.created_at));
    const icon = ModeManager.getInstance().getTypeIcon('discovery');

    const { text } = renderContextFromRows(
      { observations: [obs4, obs3, obs1], summaries: [summary2] },
      { includeHealthWarning: false },
      false,
      { config: { ...BASE_CONFIG, fullObservationCount: 2 }, cwd: '/fixture' },
    );

    const lines = text.split('\n');
    expect(lines).toContain(`1 ${expectedClock} ${icon} First`);
    expect(lines).toContain(`**3** ${expectedClock} ${icon} **Second**`);
    expect(lines).toContain(`**4** " ${icon} **Third**`);
    expect(lines).not.toContain(`**3** " ${icon} **Second**`);
  });

  it('preserves ditto marks for consecutive same-minute observations without a summary break', () => {
    const t1 = '2026-11-13T12:00:00';
    const t2 = '2026-11-13T12:00:30';
    const t3 = '2026-11-13T12:01:00';
    const dates = createTimelineDateFormatters();
    const clock1 = compactTime(dates.formatTime(t1));
    const clock3 = compactTime(dates.formatTime(t3));
    const icon = ModeManager.getInstance().getTypeIcon('discovery');

    const timeline: TimelineItem[] = [
      { type: 'observation', data: makeObservation(1, t1, 'Alpha') },
      { type: 'observation', data: makeObservation(2, t2, 'Beta') },
      { type: 'observation', data: makeObservation(3, t3, 'Gamma') },
    ];

    const lines = renderAgentTimeline(timeline, new Set(), BASE_CONFIG);

    expect(lines).toEqual([
      `### ${dates.formatDate(t1)}`,
      `1 ${clock1} ${icon} Alpha`,
      `2 " ${icon} Beta`,
      `3 ${clock3} ${icon} Gamma`,
    ]);
  });
});

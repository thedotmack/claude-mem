import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import {
  formatDate,
  groupByDate,
} from '../../src/shared/timeline-formatting.js';
import {
  buildHumanTimelineEntries,
  renderAgentTimeline,
} from '../../src/services/context/sections/TimelineRenderer.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { ContextConfig, Observation, TimelineItem } from '../../src/services/context/types.js';

const JAN_1 = '2026-01-01T12:00:00.000Z';
const JAN_2 = '2026-01-02T12:00:00.000Z';
const JAN_3 = '2026-01-03T12:00:00.000Z';

describe('groupByDate invalid date ordering', () => {
  it('keeps valid days chronologically ordered in ascending order when an invalid date sits between them', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const items = [
      { id: 1, created_at: JAN_3 },
      { id: 2, created_at: 'not-a-date' },
      { id: 3, created_at: JAN_1 },
    ];

    const ascResult = groupByDate(items, item => item.created_at, { order: 'asc' });
    const defaultResult = groupByDate(items, item => item.created_at);

    expect([...ascResult.keys()]).toEqual([jan1Heading, jan3Heading, 'Invalid Date']);
    expect([...defaultResult.keys()]).toEqual([jan1Heading, jan3Heading, 'Invalid Date']);
    expect(ascResult.get(jan1Heading)?.map(item => item.id)).toEqual([3]);
    expect(ascResult.get(jan3Heading)?.map(item => item.id)).toEqual([1]);
    expect(ascResult.get('Invalid Date')?.map(item => item.id)).toEqual([2]);
  });

  it('keeps valid days reverse-chronologically ordered in descending order when an invalid date sits between them', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const items = [
      { id: 3, created_at: JAN_1 },
      { id: 2, created_at: 'not-a-date' },
      { id: 1, created_at: JAN_3 },
    ];

    const descResult = groupByDate(items, item => item.created_at, { order: 'desc' });

    expect([...descResult.keys()]).toEqual([jan3Heading, jan1Heading, 'Invalid Date']);
    expect(descResult.get(jan3Heading)?.map(item => item.id)).toEqual([1]);
    expect(descResult.get(jan1Heading)?.map(item => item.id)).toEqual([3]);
    expect(descResult.get('Invalid Date')?.map(item => item.id)).toEqual([2]);
  });

  it('places invalid dates deterministically at the end regardless of input position or invalid representation', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan2Heading = formatDate(JAN_2);
    const jan3Heading = formatDate(JAN_3);
    const fixtures: Array<Array<{ id: number; created_at: string | number }>> = [
      [
        { id: 1, created_at: 'not-a-date' },
        { id: 2, created_at: JAN_3 },
        { id: 3, created_at: JAN_1 },
        { id: 4, created_at: JAN_2 },
      ],
      [
        { id: 2, created_at: JAN_3 },
        { id: 1, created_at: Number.NaN },
        { id: 4, created_at: JAN_2 },
        { id: 5, created_at: Number.POSITIVE_INFINITY },
        { id: 3, created_at: JAN_1 },
      ],
      [
        { id: 3, created_at: JAN_1 },
        { id: 2, created_at: JAN_3 },
        { id: 4, created_at: JAN_2 },
        { id: 1, created_at: '' },
      ],
    ];

    for (const items of fixtures) {
      const asc = groupByDate(items, item => item.created_at, { order: 'asc' });
      const desc = groupByDate(items, item => item.created_at, { order: 'desc' });
      expect([...asc.keys()]).toEqual([jan1Heading, jan2Heading, jan3Heading, 'Invalid Date']);
      expect([...desc.keys()]).toEqual([jan3Heading, jan2Heading, jan1Heading, 'Invalid Date']);
    }

    const multiInvalid = groupByDate(fixtures[1], item => item.created_at, { order: 'asc' });
    expect(multiInvalid.get('Invalid Date')?.map(item => item.id)).toEqual([1, 5]);
  });

  it('preserves relative encounter order for multiple distinct invalid groups under a custom formatter', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const items = [
      { id: 1, created_at: 'bad-first' },
      { id: 2, created_at: JAN_3 },
      { id: 3, created_at: 'bad-second' },
      { id: 4, created_at: JAN_1 },
    ];
    const customFormat = (value: string | number) =>
      Number.isNaN(new Date(value).getTime()) ? `Unknown: ${value}` : `Day:${formatDate(value)}`;

    const asc = groupByDate(items, item => item.created_at, { order: 'asc', formatDate: customFormat });
    const desc = groupByDate(items, item => item.created_at, { order: 'desc', formatDate: customFormat });

    expect([...asc.keys()]).toEqual([
      `Day:${jan1Heading}`,
      `Day:${jan3Heading}`,
      'Unknown: bad-first',
      'Unknown: bad-second',
    ]);
    expect([...desc.keys()]).toEqual([
      `Day:${jan3Heading}`,
      `Day:${jan1Heading}`,
      'Unknown: bad-first',
      'Unknown: bad-second',
    ]);
  });

  it('preserves compatibility controls for first-seen ordering, epoch zero, pre-1970 dates, and all-invalid inputs', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const mixed = [
      { id: 1, created_at: JAN_3 },
      { id: 2, created_at: 'not-a-date' },
      { id: 3, created_at: JAN_1 },
    ];
    const firstSeen = groupByDate(mixed, item => item.created_at, { order: 'first-seen' });
    expect([...firstSeen.keys()]).toEqual([jan3Heading, 'Invalid Date', jan1Heading]);

    const preEpoch = '1969-12-30T12:00:00.000Z';
    const epochZero = 0;
    const boundaryItems = [
      { id: 1, created_at: JAN_1 },
      { id: 2, created_at: 'not-a-date' },
      { id: 3, created_at: epochZero },
      { id: 4, created_at: preEpoch },
    ];
    const preEpochHeading = formatDate(preEpoch);
    const epochZeroHeading = formatDate(epochZero);

    const ascBoundary = groupByDate(boundaryItems, item => item.created_at, { order: 'asc' });
    const descBoundary = groupByDate(boundaryItems, item => item.created_at, { order: 'desc' });
    expect([...ascBoundary.keys()]).toEqual([preEpochHeading, epochZeroHeading, jan1Heading, 'Invalid Date']);
    expect([...descBoundary.keys()]).toEqual([jan1Heading, epochZeroHeading, preEpochHeading, 'Invalid Date']);

    const onlyInvalid = [
      { id: 1, created_at: 'bad-a' },
      { id: 2, created_at: Number.NaN },
    ];
    const allInvalid = groupByDate(onlyInvalid, item => item.created_at, { order: 'asc' });
    expect([...allInvalid.keys()]).toEqual(['Invalid Date']);
    expect(allInvalid.get('Invalid Date')?.map(item => item.id)).toEqual([1, 2]);
  });
});

describe('timeline renderer day ordering with invalid dates', () => {
  const config: ContextConfig = {
    totalObservationCount: 50,
    fullObservationCount: 0,
    sessionCount: 3,
    showReadTokens: false,
    showWorkTokens: false,
    observationTypes: new Set(['discovery']),
    observationConcepts: new Set(),
    fullObservationField: 'narrative',
    showLastSummary: false,
    showLastMessage: false,
    mainAgentOnly: false,
  };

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

  function makeObservation(id: number, title: string, createdAt: string): TimelineItem {
    const data: Observation = {
      id,
      memory_session_id: 'day-order-test',
      type: 'discovery',
      title,
      subtitle: null,
      narrative: null,
      facts: '[]',
      concepts: '[]',
      files_read: '[]',
      files_modified: '[]',
      discovery_tokens: 0,
      created_at: createdAt,
      created_at_epoch: Date.parse(createdAt),
    };
    return { type: 'observation', data };
  }

  it('renders valid timeline days chronologically in agent and human timelines when an observation has an invalid date', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const timeline: TimelineItem[] = [
      makeObservation(1, 'Later valid memory', JAN_3),
      makeObservation(2, 'Malformed timestamp memory', 'not-a-date'),
      makeObservation(3, 'Earlier valid memory', JAN_1),
    ];

    const agentLines = renderAgentTimeline(timeline, new Set(), config);
    const agentHeadings = agentLines.filter(line => line.startsWith('### '));
    const agentText = agentLines.join('\n');

    expect(agentHeadings).toEqual([`### ${jan1Heading}`, `### ${jan3Heading}`, '### Invalid Date']);
    expect(agentText.indexOf('Earlier valid memory')).toBeLessThan(agentText.indexOf('Later valid memory'));
    expect(agentText.indexOf('Later valid memory')).toBeLessThan(agentText.indexOf('Malformed timestamp memory'));

    const humanEntries = buildHumanTimelineEntries(timeline, new Set(), config, '/fixture');
    expect(humanEntries.map(entry => entry.day)).toEqual([jan1Heading, jan3Heading, 'Invalid Date']);
  });

  it('keeps normal all-valid timeline rendering unchanged', () => {
    const jan1Heading = formatDate(JAN_1);
    const jan3Heading = formatDate(JAN_3);
    const timeline: TimelineItem[] = [
      makeObservation(1, 'Later valid memory', JAN_3),
      makeObservation(2, 'Earlier valid memory', JAN_1),
    ];

    const agentLines = renderAgentTimeline(timeline, new Set(), config);
    const agentHeadings = agentLines.filter(line => line.startsWith('### '));
    const humanEntries = buildHumanTimelineEntries(timeline, new Set(), config, '/fixture');

    expect(agentHeadings).toEqual([`### ${jan1Heading}`, `### ${jan3Heading}`]);
    expect(humanEntries.map(entry => entry.day)).toEqual([jan1Heading, jan3Heading]);
  });
});

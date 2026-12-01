import { describe, expect, it } from 'bun:test';
import { evictIdleSessions } from '../../src/services/transcripts/processor.js';

describe('evictIdleSessions', () => {
  it('evicts the oldest idle sessions once over the cap', () => {
    const sessions = new Map<string, { pendingTools?: Map<string, unknown> }>();
    for (let i = 0; i < 5; i++) sessions.set(`s${i}`, { pendingTools: new Map() });

    evictIdleSessions(sessions, 3);

    expect([...sessions.keys()]).toEqual(['s2', 's3', 's4']);
  });

  it('keeps sessions with outstanding tools while trimming idle ones', () => {
    const sessions = new Map<string, { pendingTools?: Map<string, unknown> }>();
    sessions.set('busy', { pendingTools: new Map([['tool-1', {}]]) });
    for (let i = 0; i < 4; i++) sessions.set(`idle${i}`, { pendingTools: new Map() });

    evictIdleSessions(sessions, 2);

    expect(sessions.has('busy')).toBe(true);
    expect(sessions.size).toBe(2);
  });

  it('never drops a busy session just to meet the cap', () => {
    const sessions = new Map<string, { pendingTools?: Map<string, unknown> }>();
    sessions.set('a', { pendingTools: new Map([['tool-1', {}]]) });
    sessions.set('b', { pendingTools: new Map([['tool-2', {}]]) });

    evictIdleSessions(sessions, 1);

    expect(sessions.size).toBe(2);
  });
});
import { describe, expect, it } from 'bun:test';
import {
  INIT_PHASE_STATUS_DETAIL,
  INIT_PHASE_STATUS_HEADLINE,
  readInitPhaseFromHealth,
} from '../../src/services/server/init-phase.js';

// `claude-mem status` reads the worker's phase from /api/health (#7276).
describe('readInitPhaseFromHealth', () => {
  it('reads the phase the worker published, with its failure message', () => {
    expect(readInitPhaseFromHealth({ initPhase: { phase: 'db_ready' }, initialized: false })).toEqual({ phase: 'db_ready' });
    expect(readInitPhaseFromHealth({ initPhase: { phase: 'failed', message: 'database is locked' }, initialized: false }))
      .toEqual({ phase: 'failed', message: 'database is locked' });
  });

  it('falls back to the initialized flag for a worker that predates the phase', () => {
    expect(readInitPhaseFromHealth({ initialized: false })).toEqual({ phase: 'starting' });
    expect(readInitPhaseFromHealth({ initialized: true })).toEqual({ phase: 'ready' });
    expect(readInitPhaseFromHealth({})).toEqual({ phase: 'ready' });
  });

  it('ignores a phase it has no words for', () => {
    expect(readInitPhaseFromHealth({ initPhase: { phase: 'toString' }, initialized: true })).toEqual({ phase: 'ready' });
    expect(readInitPhaseFromHealth({ initPhase: 'ready', initialized: false })).toEqual({ phase: 'starting' });
  });
});

describe('status wording', () => {
  it('never says a starting or failed worker is running', () => {
    expect(INIT_PHASE_STATUS_HEADLINE.starting).toBe('Worker is starting');
    expect(INIT_PHASE_STATUS_HEADLINE.failed).toBe('Worker failed to initialize');
    expect(INIT_PHASE_STATUS_HEADLINE.ready).toBe('Worker is running');
  });

  it('names the database step while the worker is starting, and nothing once it is ready', () => {
    expect(INIT_PHASE_STATUS_DETAIL.starting).toContain('database');
    expect(INIT_PHASE_STATUS_DETAIL.ready).toBeNull();
  });
});

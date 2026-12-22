import { describe, expect, it } from 'bun:test';
import { savedCount } from '../../src/ui/viewer/utils/settings-form';

describe('savedCount (the Start summary counts)', () => {
  it('shows the saved count when it is a valid number', () => {
    expect(savedCount('CLAUDE_MEM_CONTEXT_OBSERVATIONS', { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '25' }, '50')).toBe(25);
  });

  it('falls back to the default for a hand-edited value the worker cannot read, never NaN', () => {
    expect(savedCount('CLAUDE_MEM_CONTEXT_OBSERVATIONS', { CLAUDE_MEM_CONTEXT_OBSERVATIONS: 'lots' }, '50')).toBe(50);
    expect(savedCount('CLAUDE_MEM_CONTEXT_SESSION_COUNT', {}, '10')).toBe(10);
  });

  it('is null when neither the saved value nor the default reads', () => {
    expect(savedCount('CLAUDE_MEM_CONTEXT_SESSION_COUNT', { CLAUDE_MEM_CONTEXT_SESSION_COUNT: 'x' }, undefined)).toBeNull();
  });
});

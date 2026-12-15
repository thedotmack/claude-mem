import { describe, expect, it } from 'bun:test';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { oneAtATime } from '../../src/services/context/one-at-a-time.js';
import { withTypesOf } from '../../src/services/worker/http/routes/SearchRoutes.js';

describe('the mode a session-start render is given', () => {
  it('adds the GStack types to the global code mode, keeping its id', () => {
    const modes = ModeManager.getInstance();
    modes.loadMode('code');
    const widened = withTypesOf(modes.getActiveMode(), modes.resolveMode('code--gstack'));
    expect(widened.id).toBe('code');
    const ids = widened.observation_types.map(type => type.id);
    expect(ids).toContain('shipped');
    expect(new Set(ids).size).toBe(ids.length);
    const shipped = modes.resolveMode('code--gstack').observation_types.find(type => type.id === 'shipped')!;
    // The reader thread takes it as its snapshot, so GStack rows get their own icon.
    modes.useModeSnapshot(widened);
    expect(modes.getTypeIcon('shipped')).toBe(shipped.emoji);
    modes.loadMode('code');
  });

  it('widens a non-code global mode too, since ingest switches it to GStack', () => {
    const modes = ModeManager.getInstance();
    modes.loadMode('law-study');
    const widened = withTypesOf(modes.getActiveMode(), modes.resolveMode('code--gstack'));
    expect(widened.id).toBe('law-study');
    const ids = widened.observation_types.map(type => type.id);
    expect(ids).toContain('case-holding');
    expect(ids).toContain('shipped');
    // It validates as one whole mode, so the reader can take it as a snapshot.
    modes.useModeSnapshot(widened);
    expect(modes.getTypeIcon('shipped')).toBeTruthy();
    modes.loadMode('code');
  });
});

describe('oneAtATime', () => {
  it('starts a render only after the one before it has finished', async () => {
    const next = oneAtATime();
    const order: string[] = [];
    let release!: () => void;
    const first = next(async () => {
      order.push('first starts');
      await new Promise<void>(resolve => { release = resolve; });
      order.push('first ends');
    });
    const second = next(async () => { order.push('second starts'); });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['first starts']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['first starts', 'first ends', 'second starts']);
  });

  it('keeps going after a task fails', async () => {
    const next = oneAtATime();
    await expect(next(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await next(async () => 'ok')).toBe('ok');
  });
});

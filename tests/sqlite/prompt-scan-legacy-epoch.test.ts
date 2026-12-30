import { describe, expect, it, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

const BASE = Date.UTC(2026, 5, 1, 12, 0, 0);
let store: SessionStore | undefined;

afterEach(() => {
  store?.close();
  store = undefined;
});

describe('listHookRecordedPrompts across epoch units', () => {
  it('includes newer legacy seconds prompts and returns milliseconds', () => {
    store = new SessionStore(':memory:');
    const msSession = store.createSDKSession('ms-session', 'project', 'older ms prompt');
    const legacySession = store.createSDKSession('legacy-session', 'project', 'newer legacy prompt');
    const legacyMs = BASE + 5_000;
    store.saveUserPrompt('ms-session', 1, 'older ms prompt', msSession, undefined, undefined, BASE + 1_000);
    // saveUserPrompt stores the number it receives; a legacy writer passed seconds.
    store.saveUserPrompt('legacy-session', 1, 'newer legacy prompt', legacySession, undefined, undefined, legacyMs / 1000);

    const rows = store.listHookRecordedPrompts(BASE);

    expect(rows.map(row => row.contentSessionId)).toEqual(['ms-session', 'legacy-session']);
    expect(rows.map(row => row.createdAtEpoch)).toEqual([BASE + 1_000, legacyMs]);
  });
});

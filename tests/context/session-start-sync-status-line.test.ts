import { describe, expect, it } from 'bun:test';
import { readSyncStatusLine, sessionStartBannerHeader } from '../../src/cli/handlers/context.js';

const synced = {
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'cm_pro_t', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'u1', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
  CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
};
const free = { CLAUDE_MEM_CLOUD_SYNC_TOKEN: '', CLAUDE_MEM_CLOUD_SYNC_USER_ID: '', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '', CLAUDE_MEM_PRO_PLAN: '' };

describe('SessionStart Cloud Sync status line', () => {
  it('stands where the trial pitch was', () => {
    expect(sessionStartBannerHeader(null, null, '', '☁ Cloud Sync: on')).toBe('☁ Cloud Sync: on');
    expect(sessionStartBannerHeader(null, null, '')).toContain('Try Cloud Sync free');
  });

  it('a free install gets the invitation without asking the worker', async () => {
    let asked = false;
    const line = await readSyncStatusLine(free, true, (async () => { asked = true; return new Response('{}'); }) as never);
    expect(asked).toBe(false);
    expect(line).toBe('☁ Cloud Sync is off · free for 30 days: https://cmem.ai/try-sync');
  });

  it('a synced install asks the worker for the bar, briefly', async () => {
    let seen: { path: string; timeoutMs?: number } | null = null;
    const line = await readSyncStatusLine(synced, true, (async (path: string, options: { timeoutMs?: number }) => {
      seen = { path, timeoutMs: options.timeoutMs };
      return Response.json({ local: { configured: true, state: 'current', pending: 0, stuck: 0, lastSyncAt: null }, account: { version: 1, plan: 'paid', trial: null, memories: 3, devices: 2, lastSyncAt: null, actionUrl: null } });
    }) as never);
    expect(seen!).toEqual({ path: '/api/sync/bar', timeoutMs: 1_000 });
    expect(line).toBe('☁ Cloud Sync is on · 3 memories · 2 computers');
  });

  it('does without the line when the worker fails, and in server runtime', async () => {
    expect(await readSyncStatusLine(synced, true, (async () => { throw new Error('ECONNREFUSED'); }) as never)).toBeNull();
    expect(await readSyncStatusLine(synced, true, (async () => new Response('no', { status: 500 })) as never)).toBeNull();
    expect(await readSyncStatusLine(synced, false, (async () => Response.json({})) as never)).toBeNull();
  });
});

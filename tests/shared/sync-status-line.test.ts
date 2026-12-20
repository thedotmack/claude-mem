import { describe, expect, it } from 'bun:test';
import {
  CONNECT_AGENTS_URL, parseCloudSyncAccountStatus, syncStatusLine, syncedAgo, trialDaysLeft, type CloudSyncAccountStatus, type SyncBarState,
} from '../../src/shared/sync-status-line.js';

const now = Date.parse('2026-12-19T12:00:00Z');
const addCard = 'https://cmem.ai/add-card';

function account(overrides: Partial<CloudSyncAccountStatus> = {}): CloudSyncAccountStatus {
  return {
    version: 1, plan: 'trial', trial: { endsAt: '2026-12-28T12:00:00Z', cardSaved: false, addCardUrl: addCard },
    memories: 4210, devices: 2, lastSyncAt: '2026-12-19T11:50:00Z', actionUrl: addCard, ...overrides,
  };
}
function bar(acc: CloudSyncAccountStatus | null, local: Partial<NonNullable<SyncBarState['local']>> = {}): SyncBarState {
  return { local: { configured: true, state: 'current', pending: 0, stuck: 0, lastSyncAt: now - 2 * 60_000, ...local }, account: acc };
}

describe('syncStatusLine', () => {
  it('invites a free install quietly', () => {
    const line = syncStatusLine('', false, null, now);
    expect(line).toBe('☁ Cloud Sync is off · free for 30 days: https://cmem.ai/try-sync');
    expect(syncStatusLine('none', false, null, now)).toBe(line);
  });

  it('says nothing for a plan this install does not sync with', () => {
    expect(syncStatusLine('teambrain_seat', false, null, now)).toBeNull();
  });

  it('shows a card-free trial only its days and the add-a-card link', () => {
    expect(syncStatusLine('cloud_sync', true, bar(account()), now))
      .toBe(`☁ Cloud Sync trial · 9 days left · add a card: ${addCard}`);
  });

  it('a trial with a card saved asks for nothing but more agents when there is one computer', () => {
    const saved = account({ trial: { endsAt: '2026-12-28T12:00:00Z', cardSaved: true, addCardUrl: null }, devices: 1, actionUrl: null });
    expect(syncStatusLine('cloud_sync', true, bar(saved), now))
      .toBe(`☁ Cloud Sync trial · 9 days left · card saved · connect your agents: ${CONNECT_AGENTS_URL}`);
  });

  it('a paid plan on two computers is one quiet line', () => {
    expect(syncStatusLine('cloud_sync', true, bar(account({ plan: 'paid', trial: null, actionUrl: null })), now))
      .toBe('☁ Synced 2 min ago · 4,210 memories · 2 computers');
  });

  it('says when this computer is catching up or cannot reach the cloud', () => {
    expect(syncStatusLine('cloud_sync', true, bar(account({ plan: 'paid', trial: null }), { state: 'catching-up', pending: 12 }), now))
      .toBe('☁ Cloud Sync is on · catching up · 12 records waiting to upload · 4,210 memories · 2 computers');
    expect(syncStatusLine('cloud_sync', true, bar(null, { state: 'offline', pending: 1 }), now))
      .toBe("☁ Cloud Sync is on · can't reach the cloud right now · 1 record waiting to upload");
  });

  it('a stopped plan offers the restart link', () => {
    const stopped = account({ plan: 'stopped', trial: null, actionUrl: 'https://cmem.ai/restart-sync' });
    expect(syncStatusLine('cloud_sync', true, bar(stopped), now))
      .toBe('☁ Cloud Sync stopped · start again: https://cmem.ai/restart-sync');
  });

  it('without an account answer it still shows this computer', () => {
    expect(syncStatusLine('cloud_sync', true, bar(null), now)).toBe('☁ Synced 2 min ago');
  });
});

describe('syncStatusLine emphasis (with color)', () => {
  const DIM = '\x1b[2m', YELLOW = '\x1b[33m', RESET = '\x1b[0m';
  const plain = (line: string | null) => line?.replace(/\x1b\[[0-9;]*m/g, '');

  it('a healthy paid plan and a free install draw entirely dim', () => {
    for (const line of [
      syncStatusLine('cloud_sync', true, bar(account({ plan: 'paid', trial: null, actionUrl: null })), now, true),
      syncStatusLine('', false, null, now, true),
    ]) {
      const withoutDim = line!.split(RESET).filter(Boolean).filter(piece => !piece.startsWith(DIM));
      expect(withoutDim).toEqual([]);
      expect(line).not.toContain(YELLOW);
    }
  });

  it('a card-free trial draws plain, with no yellow before its last days', () => {
    const line = syncStatusLine('cloud_sync', true, bar(account()), now, true);
    expect(plain(line)).toBe(`☁ Cloud Sync trial · 9 days left · add a card: ${addCard}`);
    expect(line).not.toContain(YELLOW);
    expect(line).toStartWith('☁ Cloud Sync trial');
  });

  it('only the days turn yellow in a trial\'s last 3 days', () => {
    const ending = account({ trial: { endsAt: '2026-12-22T00:00:00Z', cardSaved: false, addCardUrl: addCard } });
    const line = syncStatusLine('cloud_sync', true, bar(ending), now, true);
    expect(line).toContain(`${YELLOW}3 days left${RESET}`);
    expect(line!.match(/\x1b\[33m/g)).toHaveLength(1);
  });

  it('records held back are the yellow part', () => {
    const line = syncStatusLine('cloud_sync', true, bar(null, { stuck: 3 }), now, true);
    expect(plain(line)).toBe('☁ Cloud Sync is on · 3 records need attention');
    expect(line).toContain(`${YELLOW}3 records need attention${RESET}`);
  });

  it('without color the line carries no escape codes', () => {
    expect(syncStatusLine('cloud_sync', true, bar(null, { stuck: 3 }), now)).not.toContain('\x1b');
  });
});

describe('parseCloudSyncAccountStatus', () => {
  it('keeps only https cmem.ai links', () => {
    const parsed = parseCloudSyncAccountStatus({ ...account(), actionUrl: 'https://evil.example/x', trial: { endsAt: '2026-12-28T12:00:00Z', cardSaved: false, addCardUrl: 'http://cmem.ai/x' } });
    expect(parsed?.actionUrl).toBeNull();
    expect(parsed?.trial?.addCardUrl).toBeNull();
  });
  it('drops a cmem.ai link that carries tags or codes', () => {
    const parsed = parseCloudSyncAccountStatus({ ...account(), actionUrl: 'https://cmem.ai/add-card?from=status-bar', trial: { endsAt: '2026-12-28T12:00:00Z', cardSaved: false, addCardUrl: 'https://cmem.ai/add-card#t=abc' } });
    expect(parsed?.actionUrl).toBeNull();
    expect(parsed?.trial?.addCardUrl).toBeNull();
  });
  it('refuses a malformed or newer answer', () => {
    expect(parseCloudSyncAccountStatus({ version: 2, plan: 'paid' })).toBeNull();
    expect(parseCloudSyncAccountStatus({ version: 1, plan: 'gold' })).toBeNull();
    expect(parseCloudSyncAccountStatus({ version: 1, plan: 'trial', trial: null })).toBeNull();
    expect(parseCloudSyncAccountStatus(null)).toBeNull();
  });
  it('drops counts that are not whole numbers', () => {
    expect(parseCloudSyncAccountStatus({ ...account(), memories: -1, devices: 1.5 })).toMatchObject({ memories: null, devices: null });
  });
});

describe('time words', () => {
  it('counts trial days up', () => {
    expect(trialDaysLeft('2026-12-28T12:00:00Z', now)).toBe('9 days left');
    expect(trialDaysLeft('2026-12-20T11:00:00Z', now)).toBe('1 day left');
    expect(trialDaysLeft('2026-12-19T18:00:00Z', now)).toBe('ends today');
  });
  it('says how long ago', () => {
    expect(syncedAgo(now - 10_000, now)).toBe('just now');
    expect(syncedAgo(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(syncedAgo(now - 3 * 86_400_000, now)).toBe('3 days ago');
  });
});

describe('syncStatusLine with nothing known yet', () => {
  it('says nothing for configured sync with no local state and no account answer', () => {
    expect(syncStatusLine('cloud_sync', true, { local: null, account: null })).toBeNull();
    expect(syncStatusLine('cloud_sync', true, null)).toBeNull();
  });
});

describe('syncStatusLine with an outdated or partial picture', () => {
  const at = Date.parse('2026-12-19T12:00:00Z');
  const ended: CloudSyncAccountStatus = { version: 1, plan: 'trial', trial: { endsAt: '2026-12-18T00:00:00Z', cardSaved: false, addCardUrl: 'https://cmem.ai/x' }, memories: 5, devices: 2, lastSyncAt: null, actionUrl: 'https://cmem.ai/x' };
  it('a cached trial past its end claims no plan with nothing else known', () => {
    expect(syncStatusLine('cloud_sync', true, { local: null, account: ended }, at)).toBeNull();
  });
  it('a cached trial past its end leaves only this computer\'s own state', () => {
    const line = syncStatusLine('cloud_sync', true, { local: { configured: true, state: 'paused', pending: 0, stuck: 0, lastSyncAt: at - 60_000 }, account: ended }, at);
    expect(line).toBe('☁ Cloud Sync is on · paused');
  });
  it('older history outside the sync scope is no warning', () => {
    const line = syncStatusLine('cloud_sync', true, { local: { configured: true, state: 'partial', pending: 0, stuck: 0, lastSyncAt: at - 60_000 }, account: null }, at);
    expect(line).toBe('☁ Synced 1 min ago');
  });
  it('records held back keep a warning', () => {
    const one = syncStatusLine('cloud_sync', true, { local: { configured: true, state: 'partial', pending: 0, stuck: 1, lastSyncAt: at - 60_000 }, account: null }, at);
    expect(one).toBe('☁ Cloud Sync is on · 1 record needs attention');
    const many = syncStatusLine('cloud_sync', true, { local: { configured: true, state: 'partial', pending: 0, stuck: 4, lastSyncAt: at - 60_000 }, account: null }, at);
    expect(many).toBe('☁ Cloud Sync is on · 4 records need attention');
  });
});

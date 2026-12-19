import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudSyncAccountStatusReader } from '../../src/services/sync/CloudSyncAccountStatusReader.js';

const answer = {
  version: 1, plan: 'trial', trial: { endsAt: '2026-12-28T12:00:00Z', cardSaved: false, addCardUrl: 'https://cmem.ai/cloud-sync/renew?owner=u1&t=x&renewal_source=status_bar' },
  memories: 10, devices: 1, lastSyncAt: null, actionUrl: 'https://cmem.ai/cloud-sync/renew?owner=u1&t=x&renewal_source=status_bar',
};
const dirs: string[] = [];
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cm-account-'));
  dirs.push(dir);
  return join(dir, 'cloud-sync-account.json');
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fakeFetch(status: number, body: unknown, calls: Array<{ url: string; init: RequestInit }>): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('CloudSyncAccountStatusReader', () => {
  it('reads with the sync token, keeps the answer and saves it privately', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const path = file();
    const reader = new CloudSyncAccountStatusReader({ token: 'cm_pro_tok', userId: 'u1', filePath: path, origin: 'https://cmem.ai', fetchImpl: fakeFetch(200, answer, calls), now: () => 1_000 });
    expect(reader.current()).toBeNull();
    await reader.refresh();
    expect(calls[0].url).toBe('https://cmem.ai/api/cloud-sync/status');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer cm_pro_tok');
    expect(calls[0].init.redirect).toBe('error');
    expect(reader.current()?.plan).toBe('trial');
    expect(JSON.parse(readFileSync(path, 'utf8')).userId).toBe('u1');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('reads at most once per refresh window, and not again right after a failure', async () => {
    let clock = 0;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const reader = new CloudSyncAccountStatusReader({ token: 't', userId: 'u1', filePath: file(), origin: 'https://cmem.ai', fetchImpl: fakeFetch(503, {}, calls), now: () => clock, refreshMs: 1_000 });
    reader.current();
    await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
    reader.current();
    expect(calls.length).toBe(1);
    clock = 2_000;
    reader.current();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.length).toBe(2);
  });

  it('a restarted worker uses the saved answer only for the same account', () => {
    const path = file();
    writeFileSync(path, JSON.stringify({ userId: 'u1', fetchedAt: 5, status: answer }));
    const same = new CloudSyncAccountStatusReader({ token: 't', userId: 'u1', filePath: path, fetchImpl: fakeFetch(503, {}, []), now: () => 6 });
    expect(same.current()?.plan).toBe('trial');
    const other = new CloudSyncAccountStatusReader({ token: 't', userId: 'u2', filePath: path, fetchImpl: fakeFetch(503, {}, []), now: () => 6 });
    expect(other.current()).toBeNull();
  });

  it('forgets the answer when cmem.ai no longer knows the token', async () => {
    const path = file();
    writeFileSync(path, JSON.stringify({ userId: 'u1', fetchedAt: 5, status: answer }));
    const reader = new CloudSyncAccountStatusReader({ token: 't', userId: 'u1', filePath: path, origin: 'https://cmem.ai', fetchImpl: fakeFetch(401, { error: 'invalid_token' }, []), now: () => 6 });
    expect(reader.current()?.plan).toBe('trial');
    await reader.refresh();
    expect(reader.current()).toBeNull();
    expect(() => readFileSync(path, 'utf8')).toThrow();
  });

  it('ignores an answer it does not understand', async () => {
    const reader = new CloudSyncAccountStatusReader({ token: 't', userId: 'u1', filePath: file(), origin: 'https://cmem.ai', fetchImpl: fakeFetch(200, { version: 9 }, []), now: () => 1 });
    await reader.refresh();
    expect(reader.current()).toBeNull();
  });
});

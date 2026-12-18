import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FocusShareError, FocusShares, type FocusShareEntry } from '../../src/services/work-view/focus-share.js';
import { FocusSharePublisher, NOT_SHAREABLE } from '../../src/services/work-view/focus-share-publisher.js';
import type { WorkViewSnapshot } from '../../src/services/work-view/data-source.mjs';

// The trimmed real worker snapshot the viewer's mapper tests use, with focus areas placed on it.
const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
const NOW = Date.parse(fixture.generatedAt);
const area = (focusAreaId: string, status = 'kept') => ({
  focusAreaId, name: focusAreaId, goal: null, status, priorityRank: null, ownerRank: null, source: 'owner-goals',
  mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
});
function snapshot(placements: Record<string, string>, extra: Record<string, unknown> = {}): WorkViewSnapshot {
  const humanRequests = fixture.humanRequests.map((request: { id: string }) => placements[request.id] ? { ...request, focusAreaId: placements[request.id] } : request);
  return { ...fixture, focusAreas: [area('launch'), area('docs'), area('idea', 'suggested')], humanRequests, ...extra };
}
const [first, second, third] = fixture.humanRequests.map((request: { id: string }) => request.id);

/** A FocusShares stand-in: records each page it is handed and answers like the real one. */
function shares(shared: string[], publish?: (id: string, page: any) => Promise<{ entry: FocusShareEntry; sent: boolean }>) {
  const sent: Array<{ id: string; page: any; create?: boolean }> = [];
  const stopped: string[] = [];
  const entry = (id: string): FocusShareEntry => ({ token: 'a'.repeat(32), url: `https://cmem.ai/focus/${id}`, sharedAt: 'x', publishedAt: null, pageHash: null });
  return {
    sent,
    stopped,
    connected: () => true,
    list: () => Object.fromEntries(shared.filter(id => !stopped.includes(id)).map(id => [id, entry(id)])),
    publish: async (id: string, page: unknown, options?: { create?: boolean }) => { sent.push({ id, page, create: options?.create }); return publish ? publish(id, page) : { entry: entry(id), sent: true }; },
    stop: async (id: string) => { stopped.push(id); },
  };
}

describe('FocusSharePublisher', () => {
  it('publishes each shared area from the work view, with only the requests placed in it', async () => {
    let view = snapshot({ [first]: 'launch', [second]: 'docs' });
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => view, now: () => NOW, background: false });
    await publisher.publishAll();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].id).toBe('launch');
    expect(fake.sent[0].create).toBe(false);
    expect(fake.sent[0].page.requests.map((request: { id: string }) => request.id)).toEqual([first]);

    // A request placed in the area later is on the next round, with no viewer open; one moved out is gone.
    view = snapshot({ [second]: 'launch', [third]: 'launch' });
    await publisher.publishAll();
    expect(fake.sent[1].page.requests.map((request: { id: string }) => request.id).sort()).toEqual([second, third].sort());
  });

  it('a stop sent while a share is still reading the work view takes effect after that share', async () => {
    let release!: (view: WorkViewSnapshot) => void;
    const reading = new Promise<WorkViewSnapshot>(resolve => { release = resolve; });
    const fake = shares([]);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => reading, now: () => NOW, background: false });
    const order: string[] = [];
    const shared = publisher.publishArea('launch').then(() => { order.push(`shared after ${fake.stopped.length} stops`); });
    const stopped = publisher.stopArea('launch').then(() => { order.push(`stopped after ${fake.sent.length} shares`); });
    await Promise.resolve();
    release(snapshot({ [first]: 'launch' }));
    await Promise.all([shared, stopped]);
    expect(order).toEqual(['shared after 0 stops', 'stopped after 1 shares']);
  });

  it('stopping one area does not wait on another area still sharing', async () => {
    let release!: (view: WorkViewSnapshot) => void;
    const reading = new Promise<WorkViewSnapshot>(resolve => { release = resolve; });
    const fake = shares([]);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => reading, now: () => NOW, background: false });
    const shared = publisher.publishArea('launch');
    await publisher.stopArea('docs');
    expect(fake.stopped).toEqual(['docs']);
    expect(fake.sent).toHaveLength(0);
    release(snapshot({ [first]: 'launch' }));
    await shared;
  });

  it('a failed share does not stop a later stop', async () => {
    const fake = shares([]);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => snapshot({}), now: () => NOW, background: false });
    await expect(publisher.publishArea('idea')).rejects.toThrow(NOT_SHAREABLE);
    await publisher.stopArea('idea');
    expect(fake.stopped).toEqual(['idea']);
  });

  it('stops the link of an area merged away, dismissed or handed back to suggestions', async () => {
    const fake = shares(['idea', 'docs']);
    const merged = snapshot({});
    (merged.focusAreas as any[])[1] = { ...area('docs'), mergedInto: 'launch' };
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => merged, now: () => NOW, background: false });
    await publisher.publishAll();
    expect(fake.sent).toHaveLength(0);
    expect(fake.stopped.sort()).toEqual(['docs', 'idea']);
    await expect(publisher.publishArea('idea')).rejects.toThrow(NOT_SHAREABLE);
  });

  it('keeps the link when the owner undoes the merge while the round is still running', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fake = shares(['launch', 'docs'], async (id) => { await gate; return { entry: { token: 'a'.repeat(32), url: `https://cmem.ai/focus/${id}`, sharedAt: 'x', publishedAt: 'y', pageHash: null }, sent: true }; });
    const merged = snapshot({ [first]: 'launch' });
    (merged.focusAreas as any[])[1] = { ...area('docs'), mergedInto: 'launch' };
    let view = merged;
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => view, now: () => NOW, background: false });
    const round = publisher.publishAll();
    await Promise.resolve();
    view = snapshot({ [first]: 'launch' }); // merge undone while launch's update waits on cmem.ai
    release();
    await round;
    expect(fake.stopped).toEqual([]);
  });

  it('keeps the last page and says why when a shared area is missing from the read', async () => {
    const fake = shares(['gone']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => snapshot({}), now: () => NOW, background: false });
    await publisher.publishAll();
    expect(fake.sent).toHaveLength(0);
    expect(fake.stopped).toEqual([]);
    expect(publisher.errorFor('gone')).toContain(NOT_SHAREABLE);
  });

  it('remembers a failed update until one goes through, and forgets a link stopped elsewhere', async () => {
    let answer: 'fail' | 'ok' | 'gone' = 'fail';
    const fake = shares(['launch'], async (id) => {
      if (answer === 'fail') throw new FocusShareError('cmem.ai could not be reached.', 502);
      if (answer === 'gone') throw new FocusShareError('This page was stopped.', 410);
      return { entry: { token: 'a'.repeat(32), url: `https://cmem.ai/focus/${id}`, sharedAt: 'x', publishedAt: 'y', pageHash: null }, sent: true };
    });
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => snapshot({ [first]: 'launch' }), now: () => NOW, background: false });
    await publisher.publishAll();
    expect(publisher.errorFor('launch')).toBe('cmem.ai could not be reached.');
    answer = 'ok';
    await publisher.publishAll();
    expect(publisher.errorFor('launch')).toBeNull();
    answer = 'gone';
    await publisher.publishAll();
    expect(publisher.errorFor('launch')).toBeNull();
  });

  it('sends nothing while local work cannot be read, or nothing is shared', async () => {
    const offline = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: offline, snapshot: () => snapshot({ [first]: 'launch' }, { source: { ...fixture.source, connected: false } }), now: () => NOW, background: false });
    await publisher.publishAll();
    expect(offline.sent).toHaveLength(0);
    expect(publisher.errorFor('launch')).toContain('couldn’t be read');

    let reads = 0;
    const idle = new FocusSharePublisher({ shares: shares([]), snapshot: () => { reads++; return snapshot({}); }, now: () => NOW, background: false });
    await idle.publishAll();
    expect(reads).toBe(0);
  });

  it('joins a round already running instead of starting a second', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fake = shares(['launch'], async (id) => { await gate; return { entry: { token: 'a'.repeat(32), url: `https://cmem.ai/focus/${id}`, sharedAt: 'x', publishedAt: 'y', pageHash: null }, sent: true }; });
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => snapshot({ [first]: 'launch' }), now: () => NOW, background: false });
    const a = publisher.publishAll();
    const b = publisher.publishAll();
    release();
    await Promise.all([a, b]);
    expect(fake.sent).toHaveLength(1);
  });
});

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function until(predicate: () => boolean, timeout = 3_000) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) await Bun.sleep(10);
  expect(predicate()).toBe(true);
}

describe('push-based background focus publication', () => {
  it('catches up at start, coalesces a burst of changes, and does not read on an idle tick', async () => {
    let view = snapshot({ [first]: 'launch' });
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => { reads++; return view; }, now: () => NOW });
    const interval = spyOn(globalThis, 'setInterval');
    try {
      publisher.start();
      publisher.start();
      await until(() => fake.sent.length === 1);
      expect(reads).toBe(1);
      view = snapshot({ [second]: 'launch' });
      for (let n = 0; n < 20; n++) publisher.wake();
      await until(() => fake.sent.length === 2);
      expect(fake.sent[1].page.requests.map((request: { id: string }) => request.id)).toEqual([second]);
      await Bun.sleep(100);
      expect(reads).toBe(2);
      publisher.wake();
      publisher.close();
      await turn();
      expect(reads).toBe(2);
      expect(interval).not.toHaveBeenCalled();
    } finally { publisher.close(); interval.mockRestore(); }
  });

  it('pushes a known elapsed-time transition without another work-state read', async () => {
    const now = Date.now();
    const view = snapshot({ [first]: 'launch' });
    const request = view.humanRequests.find(request => request.id === first)!;
    request.startedAtEpoch = now - 59_100;
    request.updatedAtEpoch = now;
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => { reads++; return view; } });
    try {
      publisher.start();
      await until(() => fake.sent.length === 1);
      expect(fake.sent[0].page.requests[0].runningFor).toBe('Just started');
      await until(() => fake.sent.length === 2);
      expect(fake.sent[1].page.requests[0].runningFor).toBe('1 min');
      expect(reads).toBe(1);
    } finally { publisher.close(); }
  }, 5000);

  it('pushes the six-hour idle boundary and does not read the source again', async () => {
    const now = Date.now();
    const view = snapshot({ [first]: 'launch' });
    const request = view.humanRequests.find(request => request.id === first)!;
    request.startedAtEpoch = null;
    request.updatedAtEpoch = now - 6 * 60 * 60 * 1000 + 900;
    request.items = (request.items as any[]).map(item => ({ ...item, lastUpdateEpoch: request.updatedAtEpoch }));
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => { reads++; return view; } });
    try {
      publisher.start();
      await until(() => fake.sent.length === 1);
      expect(fake.sent[0].page.requests[0].state).toBe('working');
      await until(() => fake.sent.length === 2);
      expect(fake.sent[1].page.requests[0].state).toBe('idle');
      await Bun.sleep(1100);
      expect(fake.sent).toHaveLength(2);
      expect(reads).toBe(1);
    } finally { publisher.close(); }
  }, 5000);

  it('supersedes a pending clock transition with a new commit and cancels it on shutdown', async () => {
    const now = Date.now();
    let view = snapshot({ [first]: 'launch' });
    const request = view.humanRequests.find(request => request.id === first)!;
    request.startedAtEpoch = now - 59_100;
    request.updatedAtEpoch = now;
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => { reads++; return view; } });
    try {
      publisher.start();
      await until(() => fake.sent.length === 1);
      view = snapshot({ [second]: 'launch' });
      const replacement = view.humanRequests.find(request => request.id === second)!;
      replacement.startedAtEpoch = Date.now() - 58_100;
      replacement.updatedAtEpoch = Date.now();
      publisher.wake();
      await until(() => fake.sent.length === 2);
      expect(fake.sent[1].page.requests[0].id).toBe(second);
      expect(reads).toBe(2);
      publisher.close();
      await Bun.sleep(1200);
      expect(fake.sent).toHaveLength(2);
      expect(reads).toBe(2);
    } finally { publisher.close(); }
  }, 5000);

  it('bounds sustained change bursts and still publishes the final dirty state', async () => {
    let view = snapshot({ [first]: 'launch' });
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => { reads++; return view; }, now: () => NOW });
    try {
      publisher.start();
      await until(() => fake.sent.length === 1);
      for (let n = 0; n < 5; n++) {
        view = snapshot({ [n === 4 ? second : first]: 'launch' });
        publisher.wake();
        await Bun.sleep(100);
      }
      expect(reads).toBe(1);
      await until(() => fake.sent.length === 2);
      expect(fake.sent[1].page.requests.map((request: { id: string }) => request.id)).toEqual([second]);
      await Bun.sleep(1100);
      expect(reads).toBe(2);
    } finally { publisher.close(); }
  }, 5000);

  it('reads again for a commit that arrives during an older in-flight read', async () => {
    const older = snapshot({ [first]: 'launch' });
    const newer = snapshot({ [second]: 'launch' });
    let reads = 0;
    let release!: (view: WorkViewSnapshot) => void;
    const pending = new Promise<WorkViewSnapshot>(resolve => { release = resolve; });
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => ++reads === 1 ? pending : newer, now: () => NOW });
    try {
      publisher.start();
      await until(() => reads === 1);
      publisher.wake(); publisher.wake();
      release(older);
      await until(() => fake.sent.length === 2);
      expect(fake.sent[0].page.requests.map((request: { id: string }) => request.id)).toEqual([first]);
      expect(fake.sent[1].page.requests.map((request: { id: string }) => request.id)).toEqual([second]);
      expect(reads).toBe(2);
    } finally { release(older); publisher.close(); }
  });

  it('retries a failed publication once it can be delivered, then returns to idle', async () => {
    let attempts = 0;
    const fake = shares(['launch'], async () => {
      if (++attempts === 1) throw new FocusShareError('offline', 502);
      return { entry: { token: 'a'.repeat(32), url: 'https://cmem.ai/focus/launch', sharedAt: 'x', publishedAt: 'y', pageHash: null }, sent: true };
    });
    const publisher = new FocusSharePublisher({ shares: fake, snapshot: () => snapshot({ [first]: 'launch' }), now: () => NOW });
    try {
      publisher.start();
      await until(() => publisher.errorFor('launch') === 'offline');
      await until(() => attempts === 2 && publisher.errorFor('launch') === null);
      await Bun.sleep(1_100);
      expect(attempts).toBe(2);
    } finally { publisher.close(); }
  }, 5_000);

  it('catches up after reconnect without reading or publishing while disconnected', async () => {
    let connected = false;
    let reads = 0;
    const fake = shares(['launch']);
    const publisher = new FocusSharePublisher({ shares: { ...fake, connected: () => connected }, snapshot: () => { reads++; return snapshot({ [first]: 'launch' }); }, now: () => NOW });
    try {
      publisher.start();
      await turn(); await turn();
      expect(reads).toBe(0);
      connected = true;
      publisher.wake();
      await until(() => fake.sent.length === 1);
      expect(reads).toBe(1);
    } finally { publisher.close(); }
  });
});

describe('background publication through real FocusShares', () => {
  function setupReal() {
    const dir = mkdtempSync(join(tmpdir(), 'focus-publisher-retry-'));
    const registryPath = join(dir, 'focus-shares.json');
    const methods: string[] = [];
    const token = 'a'.repeat(32);
    const url = `https://cmem.ai/focus/${token}`;
    let throttle = false;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      methods.push(method);
      if (throttle && method !== 'POST') {
        throttle = false;
        return new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 });
      }
      return new Response(JSON.stringify({ token, url, stopped: true }), { status: method === 'POST' ? 201 : 200 });
    }) as unknown as typeof fetch;
    const real = new FocusShares({ origin: () => 'https://cmem.ai', credentials: () => ({ token: 't', userId: 'u' }), registryPath, fetch: fetchImpl });
    return { real, registryPath, methods, throttleNext: () => { throttle = true; }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  for (const method of ['PUT', 'DELETE'] as const) {
    it(`retries a rate-limited ${method} without another wake and returns to idle`, async () => {
      const test = setupReal();
      const view = snapshot({ [first]: 'launch' });
      if (method === 'DELETE') (view.focusAreas as any[])[0] = area('launch', 'suggested');
      const publisher = new FocusSharePublisher({ shares: test.real, snapshot: () => view, now: () => NOW });
      try {
        await test.real.publish('launch', { version: 1 });
        test.throttleNext();
        publisher.start();
        await until(() => publisher.errorFor('launch')?.includes('rate limited') === true);
        await until(() => test.methods.length === 3 && publisher.errorFor('launch') === null);
        expect(test.methods).toEqual(['POST', method, method]);
        expect(Boolean(test.real.list().launch)).toBe(method === 'PUT');
        await Bun.sleep(1_100);
        expect(test.methods).toHaveLength(3);
      } finally { publisher.close(); test.cleanup(); }
    }, 6_000);
  }

  it('recovers a failed registry read without another wake, then stays idle', async () => {
    const test = setupReal();
    let reads = 0;
    const publisher = new FocusSharePublisher({ shares: test.real, snapshot: () => { reads++; return snapshot({ [first]: 'launch' }); }, now: () => NOW });
    const list = spyOn(test.real, 'list');
    try {
      await test.real.publish('launch', { version: 1 });
      const saved = readFileSync(test.registryPath, 'utf8');
      writeFileSync(test.registryPath, '{');
      publisher.start();
      await until(() => list.mock.calls.length === 1);
      expect(reads).toBe(0);
      expect(test.methods).toEqual(['POST']);
      writeFileSync(test.registryPath, saved);
      await until(() => test.methods.length === 2 && publisher.errorFor('launch') === null);
      expect(test.methods).toEqual(['POST', 'PUT']);
      await Bun.sleep(1_100);
      expect(reads).toBe(1);
      expect(list.mock.calls).toHaveLength(2);
    } finally { publisher.close(); list.mockRestore(); test.cleanup(); }
  }, 6_000);
});

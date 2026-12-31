import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { MEDIA_PROMPT_PLACEHOLDER } from '../../../../src/services/sqlite/prompt-storage.js';
import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { setIngestContext } from '../../../../src/services/worker/http/shared.js';

/**
 * A fully-private turn saves no user_prompts row — and must not: Cloud Sync's
 * prompt drain, the Chroma backfill, /api/prompts, search and My Work all read
 * that table. Instead the turn anchors its number in private_prompt_turns, so
 * a tool use during it resolves to the anchor, the privacy validator takes its
 * entirely-private branch, and the next public turn is numbered after it.
 */

async function createFixture(contentSessionId: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-private-anchor-'));
  const store = new SessionStore(join(dir, 'sessions.sqlite'), { syncOpsEnabled: false });
  const dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => {
      const row = store.getSessionById(id);
      if (!row) throw new Error('Fixture session missing');
      return row;
    },
    getCloudSync: () => undefined,
  };
  const manager = new SessionManager(dbManager as any);
  const broadcaster = {
    broadcastNewPrompt() {}, broadcastSessionStarted() {},
    broadcastObservationQueued() {}, broadcastSummarizeQueued() {},
  };
  const routes = new SessionRoutes(manager, dbManager as any,
    {} as any, {} as any, {} as any, broadcaster as any, {} as any, {} as any);
  routes.ensureGeneratorRunning = async () => {};
  setIngestContext({
    sessionManager: manager, dbManager: dbManager as any, eventBroadcaster: broadcaster as any,
    ensureGeneratorRunning: (id, source) => routes.ensureGeneratorRunning(id, source),
  });
  const app = express(); app.use(express.json()); routes.setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  const post = async (route: string, body: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/sessions/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const init = (body: Record<string, unknown>) => post('init', { contentSessionId, project: 'fixture', platformSource: 'hermes', ...body });
  const observe = (toolUseId: string, body: Record<string, unknown> = {}) => post('observations', {
    contentSessionId, platformSource: 'hermes', tool_name: 'Read',
    tool_input: { file_path: join(dir, 'fixture.txt') }, tool_response: 'fixture marker',
    cwd: dir, tool_use_id: toolUseId, ...body,
  });
  return {
    store, manager, post, init, observe,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      store.close(); rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('private prompt turn anchors (v77)', () => {
  it.each([
    ['a system reminder', '<system-reminder>image attached</system-reminder>', MEDIA_PROMPT_PLACEHOLDER],
    ['injected context', '  <claude-mem-context>history</claude-mem-context>\n', MEDIA_PROMPT_PLACEHOLDER],
    ['several system blocks', '<system-reminder>one</system-reminder>\n<system-instruction>two</system-instruction>', MEDIA_PROMPT_PLACEHOLDER],
    ['an empty prompt', '', MEDIA_PROMPT_PLACEHOLDER],
    ['whitespace', '  \n\t ', MEDIA_PROMPT_PLACEHOLDER],
    ['partly private text', '<private>secret</private> visible text', 'visible text'],
  ])('records the prompt and allows tool uses and summaries for %s', async (_, prompt, expected) => {
    const fixture = await createFixture('public-turn');
    try {
      const { store, manager, init, observe, post } = fixture;
      const { body } = await init({ prompt });
      expect(body).toMatchObject({ status: 'initialized', skipped: false, promptNumber: 1 });
      expect(store.getSessionById(body.sessionDbId)?.user_prompt).toBe(expected);
      expect(store.getUserPrompt('public-turn', 1, body.sessionDbId)).toBe(expected);
      expect(manager.getSession(body.sessionDbId)?.userPrompt).toBe(expected);
      expect(store.hasPrivatePromptTurnAfter(body.sessionDbId, 0)).toBe(false);

      expect((await observe('public-tool')).body).toEqual({ status: 'queued' });
      expect(store.db.query('SELECT tool_use_id, prompt_number FROM tool_uses').all())
        .toEqual([{ tool_use_id: 'public-tool', prompt_number: 1 }]);
      const summary = await post('summarize', {
        contentSessionId: 'public-turn', platformSource: 'hermes', last_assistant_message: 'Done.', enqueuedAtEpochMs: Date.now(),
      });
      expect(summary.body).toEqual({ status: 'queued' });
      expect(manager.getMessageBuffer().getMessagesByIds(body.sessionDbId, [1, 2])).toMatchObject([
        { type: 'observation', userRequest: expected, prompt_number: 1 },
        { type: 'summarize', userRequest: expected, prompt_number: 1 },
      ]);
    } finally {
      await fixture.close();
    }
  });

  it('recognizes a native retry of a reminder-only turn sent without the reminder', async () => {
    const fixture = await createFixture('media-retry');
    try {
      const nativePromptId = 'image-1';
      const first = await fixture.init({ nativePromptId, prompt: '<system-reminder>image</system-reminder>' });
      expect(first.body).toMatchObject({ skipped: false, promptNumber: 1 });
      const retry = await fixture.init({ nativePromptId, prompt: '' });
      expect(retry.body).toMatchObject({ skipped: true, reason: 'duplicate', promptNumber: 1 });
    } finally {
      await fixture.close();
    }
  });

  it.each([
    '  <private>hidden work</private>\n',
    '<system-reminder>notice</system-reminder> <private>secret</private>',
    '<claude-mem-context>history</claude-mem-context><PRIVATE note="hidden"></PRIVATE>',
  ])('suppresses tool uses and saves only a private anchor for %s', async (prompt) => {
    const fixture = await createFixture('anchor-suppress');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init, observe } = fixture;
      const publicOne = await init({ prompt: 'public opening ask' });
      expect(publicOne.body.skipped).toBe(false);

      clock.mockReturnValue(at + 10);
      const privateTurn = await init({ prompt, eventOccurredAtEpochMs: at + 10 });
      expect(privateTurn.body).toMatchObject({ skipped: true, reason: 'private', promptNumber: 2 });
      // No user_prompts row: the drain, /api/prompts and My Work never see it.
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts WHERE session_db_id = ?').get(publicOne.body.sessionDbId))
        .toEqual({ n: 1 });
      // The anchored number reads as entirely private, not as the absent-row case.
      expect(store.getUserPrompt('anchor-suppress', 2, publicOne.body.sessionDbId)).toBe('');
      expect(store.getUserPrompt('anchor-suppress', 99, publicOne.body.sessionDbId)).toBeNull();

      clock.mockReturnValue(at + 20);
      const during = await observe('during-private', { enqueuedAtEpochMs: at + 15 });
      expect(during.status).toBe(200);
      expect(during.body).toMatchObject({ status: 'skipped', reason: 'private' });
      expect(store.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 0 });
      expect(store.db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });

      // The next legacy turn is numbered after the anchor.
      clock.mockReturnValue(at + 30);
      const next = await init({ prompt: 'public follow-up', eventOccurredAtEpochMs: at + 30 });
      expect(next.body.skipped).toBe(false);
      expect(next.body.promptNumber).toBe(3);
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('a native-id turn after a private anchor is numbered N+1 and a hook retry reuses the anchor', async () => {
    const fixture = await createFixture('anchor-native');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init } = fixture;
      const first = await init({ prompt: 'opening', nativePromptId: 'native-open' });
      expect(first.body.promptNumber).toBe(1);
      clock.mockReturnValue(at + 5);
      const privateTurn = await init({ prompt: '<private>x</private>', eventOccurredAtEpochMs: at + 5 });
      expect(privateTurn.body.promptNumber).toBe(2);
      clock.mockReturnValue(at + 10);
      const next = await init({ prompt: 'second ask', nativePromptId: 'native-second' });
      expect(next.body.promptNumber).toBe(3);

      // Hook retry: the same event time reuses the anchor instead of adding one.
      const retry = await init({ prompt: '<private>x</private>', eventOccurredAtEpochMs: at + 5 });
      expect(retry.body.promptNumber).toBe(2);
      expect(store.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 1 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('deleting the session removes its anchors', async () => {
    const fixture = await createFixture('anchor-cleanup');
    const clock = spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const { store, init } = fixture;
      const created = await init({ prompt: 'opening' });
      const sessionDbId = created.body.sessionDbId as number;
      await init({ prompt: '<private>gone</private>' });
      expect(store.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 1 });
      store.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(sessionDbId);
      expect(store.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({ n: 0 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('a legacy re-ask with a newer source time is a new turn; an old or untimed one stays deduped', async () => {
    const fixture = await createFixture('anchor-reask');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init, observe } = fixture;
      await init({ prompt: 'repeat me', telemetryPromptEpochMs: at });
      clock.mockReturnValue(at + 10);
      await init({ prompt: '<private>turn two</private>', eventOccurredAtEpochMs: at + 10 });
      // The re-ask's own source time is newer than the session's boundary
      // (the anchor at +10): a genuine turn, not a retry of row 1.
      clock.mockReturnValue(at + 20);
      const reask = await init({ prompt: 'repeat me', telemetryPromptEpochMs: at + 20 });
      expect(reask.body.skipped).toBe(false);
      expect(reask.body.promptNumber).toBe(3);
      // Its tool uses resolve to the new public row, not the anchor: the
      // observation passes privacy and is queued for the observer (storage
      // happens when the generator drains the queue).
      clock.mockReturnValue(at + 30);
      const during = await observe('after-reask', { enqueuedAtEpochMs: at + 30 });
      expect(during.body).toMatchObject({ status: 'queued' });
      // An old-timestamp retry proves nothing against the boundary the
      // re-ask itself set, and stays deduped.
      clock.mockReturnValue(at + 50);
      const stale = await init({ prompt: 'repeat me', telemetryPromptEpochMs: at + 20 });
      expect(stale.body).toMatchObject({ skipped: true, reason: 'duplicate' });
      // An untimed re-ask cannot prove newness either.
      const untimed = await init({ prompt: 'repeat me' });
      expect(untimed.body).toMatchObject({ skipped: true, reason: 'duplicate' });
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 2 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('without a private turn in between, a newer same-text legacy re-ask still dedupes', async () => {
    const fixture = await createFixture('anchor-no-private');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { store, init } = fixture;
      await init({ prompt: 'fired twice', telemetryPromptEpochMs: at });
      // A second hook firing for the same ask, stamped after the first was saved.
      clock.mockReturnValue(at + 20);
      const second = await init({ prompt: 'fired twice', telemetryPromptEpochMs: at + 20 });
      expect(second.body).toMatchObject({ skipped: true, reason: 'duplicate', promptNumber: 1 });
      // A private turn before the duplicated row does not open the carve-out either.
      clock.mockReturnValue(at + 30);
      await init({ prompt: '<private>earlier private</private>', eventOccurredAtEpochMs: at + 30 });
      clock.mockReturnValue(at + 40);
      expect((await init({ prompt: 'after private', telemetryPromptEpochMs: at + 40 })).body.promptNumber).toBe(3);
      clock.mockReturnValue(at + 50);
      const retry = await init({ prompt: 'after private', telemetryPromptEpochMs: at + 50 });
      expect(retry.body).toMatchObject({ skipped: true, reason: 'duplicate', promptNumber: 3 });
      expect(store.db.query('SELECT COUNT(*) AS n FROM user_prompts').get()).toEqual({ n: 2 });
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });

  it('a timed summary of a private turn is dropped; an untimed one keeps the last recorded turn', async () => {
    const fixture = await createFixture('anchor-summary');
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      const { init, post } = fixture;
      await init({ prompt: 'summarize me' });
      clock.mockReturnValue(at + 10);
      expect((await init({ prompt: '<private>summarize nothing</private>', eventOccurredAtEpochMs: at + 10 })).body.promptNumber).toBe(2);

      // The Stop hook sends its enqueue time: the summary resolves to the
      // private anchor at or before it, so it never reaches the observer.
      clock.mockReturnValue(at + 20);
      const during = await post('summarize', {
        contentSessionId: 'anchor-summary', platformSource: 'hermes',
        last_assistant_message: 'the private reply', enqueuedAtEpochMs: at + 15,
      });
      expect(during.body).toMatchObject({ status: 'skipped', reason: 'private' });

      // Without a time a summary cannot be placed against the anchor, so a late
      // Stop keeps the last recorded turn instead of being treated as private.
      const untimed = await post('summarize', {
        contentSessionId: 'anchor-summary', platformSource: 'hermes',
        last_assistant_message: 'the first reply',
      });
      expect(untimed.body.reason).not.toBe('private');
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  });
});

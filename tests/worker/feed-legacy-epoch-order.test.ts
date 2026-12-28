import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { PaginationHelper } from '../../src/services/worker/PaginationHelper.js';

/**
 * The viewer feed pages by date. An import or a restore can bring an export's
 * milliseconds rows (an older memory) beside a legacy seconds row (a newer one),
 * and the feed must order both by the instant they name.
 */
const project = 'feed-legacy-epochs';
const oldest = Date.UTC(2024, 0, 10, 9, 0);
const middle = Date.UTC(2025, 0, 1, 12, 0);
const newest = Date.UTC(2025, 5, 15, 14, 30);

describe('viewer feed order across mixed epoch units', () => {
  let store: SessionStore;
  let helper: PaginationHelper;
  let memory: string;
  let contentSessionId: string;
  let sessionDbId: number;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    helper = new PaginationHelper({ getSessionStore: () => store } as any);
    memory = store.getOrCreateManualSession(project);
    const session = store.db.query(
      'SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?',
    ).get(memory) as { id: number; content_session_id: string };
    sessionDbId = session.id;
    contentSessionId = session.content_session_id;
  });

  afterEach(() => store.close());

  /** `inSeconds` writes the same instant the older installs stored in seconds. */
  function observation(title: string, epoch: number, inSeconds = false): void {
    store.db.prepare(`
      INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES (?, ?, 'discovery', ?, ?, ?)
    `).run(memory, project, title, new Date(epoch).toISOString(), inSeconds ? epoch / 1000 : epoch);
  }

  function summary(request: string, epoch: number, inSeconds = false): void {
    store.db.prepare(`
      INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?)
    `).run(memory, project, request, new Date(epoch).toISOString(), inSeconds ? epoch / 1000 : epoch);
  }

  function prompt(text: string, epoch: number, inSeconds = false): void {
    store.db.prepare(`
      INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(sessionDbId, contentSessionId, epoch, text, new Date(epoch).toISOString(), inSeconds ? epoch / 1000 : epoch);
  }

  it('lists a newer seconds row above an older imported milliseconds row', () => {
    observation('imported oldest', oldest);
    observation('imported middle', middle);
    observation('legacy newest', newest, true);

    const page = helper.getObservations(0, 20, project);

    expect(page.items.map(item => item.title)).toEqual(['legacy newest', 'imported middle', 'imported oldest']);
    // The rows keep the values that are stored, as every other mixed-unit read does.
    expect(page.items[0].created_at_epoch).toBe(newest / 1000);
  });

  it('pages the observations feed without repeating or skipping the seconds row', () => {
    observation('imported oldest', oldest);
    observation('imported middle', middle);
    observation('legacy newest', newest, true);

    const first = helper.getObservations(0, 2, project);
    const second = helper.getObservations(2, 2, project);

    expect(first.items.map(item => item.title)).toEqual(['legacy newest', 'imported middle']);
    expect(first.hasMore).toBe(true);
    expect(second.items.map(item => item.title)).toEqual(['imported oldest']);
    expect(second.hasMore).toBe(false);
  });

  it('orders the summaries feed by instant too', () => {
    summary('imported oldest', oldest);
    summary('legacy newest', newest, true);

    expect(helper.getSummaries(0, 20, project).items.map(item => item.request))
      .toEqual(['legacy newest', 'imported oldest']);
  });

  it('orders the prompts feed by instant too', () => {
    prompt('imported oldest prompt', oldest);
    prompt('legacy newest prompt', newest, true);

    expect(helper.getPrompts(0, 20, project).items.map(item => item.prompt_text))
      .toEqual(['legacy newest prompt', 'imported oldest prompt']);
  });
});

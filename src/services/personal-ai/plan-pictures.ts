// SPDX-License-Identifier: Apache-2.0
/**
 * Story pictures from cmem.ai's own image model, for people on a paid plan.
 *
 * They cost the owner nothing, so they paint by themselves, one look at a
 * time, as the page shows them. Each is saved in the folder and painted once.
 * cmem.ai decides who has them and how many a month. When it says no, or
 * can't be reached, this quietly gives nothing and a matching photo is used.
 *
 * What leaves this computer is the look, a few plain words, and the story's
 * two colors, with the key of the owner's own account. Never the story, a
 * quote or a name.
 *
 * GET and POST /api/images/v1/scenes in thedotmack/claude-mem-pro.
 */
import { cmemProOrigin, isCmemMemoryKey } from '../../shared/cmem-gateway.js';
import { logger } from '../../utils/logger.js';
import { cleanLook, MAX_PICTURE_BYTES, readCapped, savedLook, savePainting, shrinkPicture, type PaintedPicture, type PictureStore, type Scene } from './pictures.js';

const PATH = '/api/images/v1/scenes';
const ASK_LIMIT_MS = 5_000;
const PICTURE_LIMIT_MS = 5 * 60_000;
/** How long an answer about the plan holds. */
const PLAN_MS = 10 * 60_000;
/** How long a failed question about the plan holds. */
const RETRY_MS = 60_000;
/** How long to stay away from cmem.ai after a failure, and from a look that made no picture. */
const PAUSE_MS = 10 * 60_000;
const MISS_MS = 24 * 60 * 60_000;
const NO_PLAN_MS = 60 * 60_000;
const MAX_ANSWER_BYTES = Math.ceil(MAX_PICTURE_BYTES * 4 / 3) + 64 * 1024;

export interface PlanPicturesDependencies {
  store: PictureStore;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readKey?: () => string | null | Promise<string | null>;
  shrink?: typeof shrinkPicture;
  now?: () => number;
}

/** The owner's cmem.ai key: the one Cloud Sync uses, or else the one memory runs on. */
export function chooseAccountKey(settings: { CLAUDE_MEM_CLOUD_SYNC_TOKEN?: string; CLAUDE_MEM_OPENROUTER_API_KEY?: string; CLAUDE_MEM_PRO_MEMORY_KEY?: string }): string | null {
  return [settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN, settings.CLAUDE_MEM_OPENROUTER_API_KEY, settings.CLAUDE_MEM_PRO_MEMORY_KEY]
    .map(key => key?.trim() ?? '').find(isCmemMemoryKey) ?? null;
}
async function readAccountKey(): Promise<string | null> {
  const [{ SettingsDefaultsManager }, { paths }] = await Promise.all([import('../../shared/SettingsDefaultsManager.js'), import('../../shared/paths.js')]);
  return chooseAccountKey(SettingsDefaultsManager.loadFromFile(paths.settings()));
}

interface Answer { remaining?: unknown; resets_at?: unknown; error?: unknown; image?: unknown }
const count = (value: unknown): number | null => Number.isInteger(value) && Number(value) >= 0 ? Number(value) : null;

/** One of these for the whole worker, so every page shares one count. */
export function createPlanPictures({ store, fetch: request = fetch, readKey = readAccountKey, shrink = shrinkPicture, now = Date.now }: PlanPicturesDependencies) {
  /** What the plan has left this month, for one key. Null when it has none of these pictures. */
  let plan: { key: string; until: number; left: Promise<number | null>; quietUntil: number } | null = null;
  /** Looks that made no picture, and when to ask again. One that always fails mustn't hold up the rest, or use up the month. */
  const missed = new Map<string, number>();
  /** Failures in a row. Two different looks failing means the service is, not the look. */
  let failures = 0;
  const going = new Map<string, Promise<PaintedPicture | null>>();

  async function send(key: string, limitMs: number, body?: unknown): Promise<{ status: number; answer: Answer }> {
    const response = await request(cmemProOrigin() + PATH, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // A redirect would carry the key somewhere else.
      redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(limitMs),
    });
    const bytes = await readCapped(response, MAX_ANSWER_BYTES);
    let answer: unknown = null;
    try { answer = JSON.parse(Buffer.from(bytes ?? []).toString('utf8')); } catch { /* not ours */ }
    return { status: response.status, answer: answer && typeof answer === 'object' ? answer as Answer : {} };
  }
  /** The kind of failure only: its message can hold an address or the look. */
  const note = (what: string, error: unknown) => logger.debug('WORKER', what, { error: error instanceof Error ? error.name : String(error) });

  /** How many pictures the owner's plan has left this month, or null when it has none of these. */
  async function left(): Promise<number | null> {
    const key = await Promise.resolve(readKey()).catch(() => null);
    if (!key || !isCmemMemoryKey(key)) return null;
    if (plan?.key === key && now() < plan.until) return plan.left;
    const before = plan?.key === key ? plan.left : Promise.resolve(null);
    const mine: NonNullable<typeof plan> = plan = { key, until: now() + PLAN_MS, quietUntil: plan?.key === key ? plan.quietUntil : 0, left: send(key, ASK_LIMIT_MS).then(async ({ status, answer }) => {
      if (status === 200) {
        const remaining = count(answer.remaining);
        if (remaining) mine.quietUntil = Math.min(mine.quietUntil, now() + PAUSE_MS); // the month's number may have been raised
        return remaining;
      }
      if (status === 401 || status === 402) return null;
      mine.until = now() + RETRY_MS; // it may only be busy
      return before;
    }).catch(error => { note('cmem.ai did not say what the plan has', error); mine.until = now() + RETRY_MS; return before; }) };
    return mine.left;
  }

  async function paint(scene: Scene, wanted: () => boolean): Promise<PaintedPicture | null> {
    const known = savedLook((await store.readLooks()).painted, scene.look);
    if (known) return known as PaintedPicture;
    if (now() < (missed.get(scene.look) ?? 0) || !await left()) return null;
    const mine = plan!;
    // The owner may have chosen something else while the plan was asked about.
    if (now() < mine.quietUntil || !wanted()) return null;
    const miss = () => {
      missed.set(scene.look, now() + MISS_MS);
      if (++failures > 1) mine.quietUntil = now() + PAUSE_MS;
      return null;
    };
    let reply: Awaited<ReturnType<typeof send>>;
    try {
      reply = await send(mine.key, PICTURE_LIMIT_MS, { scene: scene.look, colors: [scene.deep, scene.pop], consumer: 'personal-ai' });
    } catch (error) {
      note('cmem.ai could not be reached for a painting', error);
      mine.quietUntil = now() + PAUSE_MS;
      // After a timeout the picture may have been made and counted. Offline, nothing was.
      return error instanceof Error && error.name === 'TimeoutError' ? miss() : null;
    }
    const { status, answer } = reply;
    if (status === 200) {
      mine.left = Promise.resolve(count(answer.remaining));
      const data = typeof answer.image === 'string' ? /^data:image\/[a-z]+;base64,([a-z0-9+/]+={0,2})$/i.exec(answer.image) : null;
      if (!data) return miss();
      const saved = await savePainting(store, shrink, scene.look, Buffer.from(data[1], 'base64'));
      failures = 0;
      return saved;
    }
    note('cmem.ai painted nothing', status);
    if (answer.error === 'monthly_limit') {
      const again = Date.parse(String(answer.resets_at));
      mine.quietUntil = Number.isFinite(again) ? again : now() + NO_PLAN_MS;
      mine.left = Promise.resolve(0);
      return null;
    }
    if (status === 401 || status === 402) {
      mine.left = Promise.resolve(null);
      mine.until = now() + NO_PLAN_MS;
      return null;
    }
    if (status === 429) { mine.quietUntil = now() + PAUSE_MS; return null; }
    // Only this look, unless the whole service is away.
    if (status === 503 || status < 400) mine.quietUntil = now() + PAUSE_MS;
    return miss();
  }

  /**
   * A painting for the scene, saved in the folder. Null when the look may not
   * leave this computer, the plan has none left or cmem.ai can't be reached.
   * `wanted` is asked again just before anything is sent.
   */
  function draw(scene: Scene, names: readonly string[], wanted: () => boolean = () => true): Promise<PaintedPicture | null> {
    const look = cleanLook(scene.look, names);
    if (!look || !/^#[0-9a-f]{6}$/i.test(scene.deep) || !/^#[0-9a-f]{6}$/i.test(scene.pop) || !wanted()) return Promise.resolve(null);
    const already = going.get(look);
    if (already) return already;
    const mine = paint({ ...scene, look }, wanted).catch((error: unknown) => {
      note('No painting from cmem.ai', error);
      missed.set(look, now() + MISS_MS);
      return null;
    }).finally(() => going.delete(look));
    going.set(look, mine);
    return mine;
  }

  return { left, draw };
}

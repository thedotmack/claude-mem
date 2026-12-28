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
/** How long to stay away after a no or a failure that names no time of its own. */
const PAUSE_MS = 10 * 60_000;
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
  let plan: { key: string; until: number; left: Promise<number | null> } | null = null;
  let quietUntil = 0;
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
    const mine = plan = { key, until: now() + PLAN_MS, left: send(key, ASK_LIMIT_MS).then(async ({ status, answer }) => {
      if (status === 200) return count(answer.remaining);
      if (status === 401 || status === 402) return null;
      mine.until = now() + ASK_LIMIT_MS; // it may only be busy
      return before;
    }).catch(error => { note('cmem.ai did not say what the plan has', error); mine.until = now() + ASK_LIMIT_MS; return before; }) };
    return mine.left;
  }

  async function paint(scene: Scene): Promise<PaintedPicture | null> {
    const known = savedLook((await store.readLooks()).painted, scene.look);
    if (known) return known as PaintedPicture;
    if (now() < quietUntil || !await left()) return null;
    const mine = plan!;
    const { status, answer } = await send(mine.key, PICTURE_LIMIT_MS, { scene: scene.look, colors: [scene.deep, scene.pop], consumer: 'personal-ai' });
    if (status !== 200) {
      if (answer.error === 'monthly_limit') {
        const again = Date.parse(String(answer.resets_at));
        quietUntil = Number.isFinite(again) ? again : now() + NO_PLAN_MS;
        mine.left = Promise.resolve(0);
      } else if (status === 401 || status === 402) {
        mine.left = Promise.resolve(null);
        mine.until = now() + NO_PLAN_MS;
      } else if (status !== 400) quietUntil = now() + PAUSE_MS;
      note('cmem.ai painted nothing', status);
      return null;
    }
    mine.left = Promise.resolve(count(answer.remaining));
    const data = typeof answer.image === 'string' ? /^data:image\/[a-z]+;base64,([a-z0-9+/]+={0,2})$/i.exec(answer.image) : null;
    if (!data) { quietUntil = now() + PAUSE_MS; return null; }
    return savePainting(store, shrink, scene.look, Buffer.from(data[1], 'base64'));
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
    const mine = paint({ ...scene, look }).catch((error: unknown) => {
      note('No painting from cmem.ai', error);
      quietUntil = Math.max(quietUntil, now() + PAUSE_MS);
      return null;
    }).finally(() => going.delete(look));
    going.set(look, mine);
    return mine;
  }

  return { left, draw };
}

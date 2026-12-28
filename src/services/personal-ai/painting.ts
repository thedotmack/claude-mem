// SPDX-License-Identifier: Apache-2.0
/**
 * Paints the looks that have no picture yet, on the owner's own ChatGPT plan
 * (through the Codex CLI) or with an image key already in Claude-Mem's
 * settings. Both cost the owner something, so nothing here starts, repeats or
 * goes on by itself: one run at a time, in memory only, over at the first
 * failure. A restart forgets it.
 *
 * What leaves this computer is the look, the story's two colors and the fixed
 * style. Never the story, a quote or a name.
 *
 * Codex, read in https://github.com/openai/codex at 966b4b1 (Dec 27, 2026):
 *   - `$imagegen` calls the bundled skill, whose default is the built-in image
 *     tool. https://learn.chatgpt.com/docs/image-generation documents it, and
 *     that it counts toward the plan's Codex limits.
 *   - The tool is on by default (`features.image_generation`, stable). It only
 *     shows up for a ChatGPT sign-in, and not on the Free plan
 *     (core/src/tools/spec_plan.rs, image_generation_available).
 *   - Codex itself writes the picture, outside the model's sandbox, so the run
 *     needs no write access: $CODEX_HOME/generated_images/<thread id>/<call id>.png
 *     (ext/image-generation/src/artifact.rs and tool.rs).
 *   - `--json` prints {"type":"thread.started","thread_id":…} first. Its image
 *     item is only {"type":"tool_call","tool":"image_generation"}, with no path
 *     (exec/src/exec_events.rs), so the thread id is what ties a file to a run.
 *     https://learn.chatgpt.com/docs/non-interactive-mode
 *
 * Image keys:
 *   - OpenRouter's Image API, https://openrouter.ai/docs/guides/overview/multimodal/image-generation
 *   - Gemini, https://ai.google.dev/gemini-api/docs/generate-content/image-generation,
 *     field names from https://generativelanguage.googleapis.com/$discovery/rest?version=v1
 *     (GenerationConfig.imageConfig, revision 20261223).
 */
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isCmemMemoryKey, keysForEndpoint } from '../../shared/cmem-gateway.js';
import { isOpenRouterApiUrl } from '../../shared/openrouter-base-url.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { logger } from '../../utils/logger.js';
import { runCommand, type CommandResult } from '../agent-runner/detect.js';
import { runtimeReadRoots } from '../agent-runner/runtime-read-roots.js';
import { resolveCodexExecutable } from '../worker/codex-executable.js';
import { PICTURES_PATH, PICTURE_TYPES, pictureKind } from './folder.js';
import { cleanLook, lookSlug, MAX_PICTURE_BYTES, readCapped, savedLook, type PaintingSource, type PictureStore } from './pictures.js';

/**
 * The model both image services paint with: Google's current general one, and
 * the one its deprecations page names as the replacement for the others.
 * https://ai.google.dev/gemini-api/docs/deprecations
 * https://openrouter.ai/google/gemini-nano-banana-2.1
 */
export const PAINTING_MODEL = 'gemini-nano-banana-2.1';
const OPENROUTER_IMAGES_URL = 'https://openrouter.ai/api/v1/images';
const GEMINI_IMAGES_URL = `https://generativelanguage.googleapis.com/v1/models/${PAINTING_MODEL}:generateContent`;

export const PAINTING_STYLE = 'Painted scene, warm light, rich color, objects and places only, no people, no faces, no words, no logos. Tall 9:16. The lower third stays dark and quiet for text.';

const PICTURE_LIMIT_MS = 5 * 60_000;
const LOGIN_CHECK_LIMIT_MS = 10_000;
/** How long an answer about the ChatGPT sign-in holds for the page. A run always asks again. */
const LOGIN_ANSWER_MS = 60_000;
/** How long Codex gets to end after a stop before it's ended for it. */
const STOP_GRACE_MS = 5_000;
/** 12 MB of picture as base64, with room for the JSON around it. */
const MAX_ANSWER_BYTES = Math.ceil(MAX_PICTURE_BYTES * 4 / 3) + 1024 * 1024;

/** A run as the page shows it. `createPainter` is its one writer. */
export interface Painting { done: number; total: number; error?: string }
/** Is this run still going? */
export const isPainting = (painting: Painting | null): boolean => !!painting && !painting.error && painting.done < painting.total;

/** Why a run ended early, in words for the owner. The page puts "Painting stopped." in front. */
export const PAINTING_STOPS = {
  'no-codex': 'Codex isn’t on this computer, or it wouldn’t start.',
  'not-chatgpt': 'Codex isn’t signed in with your ChatGPT account. Run “codex login” and try again.',
  'plan-limit': 'Your ChatGPT plan has reached its limit for now. Try again later.',
  'codex-failed': 'Codex ended without finishing. Updating it may help.',
  'codex-no-picture': 'Codex didn’t make a picture. Free ChatGPT plans can’t make them this way.',
  'no-key': 'There’s no OpenRouter or Gemini key in Claude-Mem’s settings.',
  'key-refused': 'Your image key was refused. Check it in Claude-Mem’s settings.',
  'key-money': 'Your image account is out of credit.',
  'key-limit': 'Your image account has reached its limit for now. Try again later.',
  'key-failed': 'The image service couldn’t be reached or had a problem.',
  'key-no-picture': 'The image service didn’t send a picture.',
  'too-long': 'One picture took more than five minutes.',
  'not-a-picture': 'What came back wasn’t a picture we can use.',
  'not-saved': 'The picture couldn’t be saved in your folder.',
} as const;
export type PaintingStop = keyof typeof PAINTING_STOPS;
class Stopped extends Error {
  constructor(readonly why: PaintingStop) { super(why); }
}

/** One picture to paint: the look and the story's dark and bright colors. */
export interface Scene { look: string; deep: string; pop: string }
/** An image key and whose it is. */
export interface PaintingKey { service: 'openrouter' | 'gemini'; key: string }

export type CodexRunner = (executable: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input?: string; signal: AbortSignal }) => Promise<Pick<CommandResult, 'exitCode' | 'stdout' | 'stderr' | 'spawnError'>>;

export interface PainterDependencies {
  store: PictureStore;
  /** Called whenever the run moves, so the page can be told. */
  onChange?: () => void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  runCodex?: CodexRunner;
  codexExecutable?: () => string | Promise<string>;
  readKey?: () => PaintingKey | null | Promise<PaintingKey | null>;
  /** Makes a picture smaller. It may throw; the picture then stays as it came. */
  shrink?: (bytes: Uint8Array, mime: string) => Promise<Uint8Array>;
  environment?: () => NodeJS.ProcessEnv;
  now?: () => number;
  pictureLimitMs?: number;
}

/* ---------- what is asked for ---------- */

const color = (value: string, otherwise: string): string => /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : otherwise;
/** Everything an image service is told. */
export function paintingPrompt({ look, deep, pop }: Scene): string {
  return `${look}. Main colors ${color(deep, '#3b2a20')} and ${color(pop, '#f2b45a')}. ${PAINTING_STYLE}`;
}

/* ---------- Codex, on the ChatGPT plan ---------- */

/** Codex's environment, with every way to bill an API key or reach another server taken out. */
export function codexEnvironment(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = sanitizeEnv(from);
  for (const name of Object.keys(env)) {
    // CODEX_ACCESS_TOKEN goes too: it would stand in for the sign-in that was checked.
    if (/^OPENAI_/i.test(name) || /^CODEX_(API_KEY|ACCESS_TOKEN)$/i.test(name)) delete env[name];
  }
  // Keeps Claude-Mem's own hooks from recording the run.
  return { ...env, CLAUDE_MEM_INTERNAL: '1' };
}

/**
 * The permissions follow CODEX_EXEC_ARGS in agent-runner/run.ts: the model can
 * read the empty run folder and what Codex needs to start, write nothing and
 * reach no network. The image tool runs in Codex itself, outside of that.
 */
function codexArgs(executable: string, cwd: string): string[] {
  const reads = runtimeReadRoots(executable).map(path => `${JSON.stringify(path)}="read"`).join(',');
  return [
    'exec', '--strict-config',
    ...(process.platform === 'win32' ? ['-c', 'features.prefer_mxc=true'] : []),
    '-c', 'features.image_generation=true',
    '-c', 'default_permissions="claude-mem-painting"',
    '-c', `permissions.claude-mem-painting.filesystem={":root"="deny",":minimal"="read",":workspace_roots"={"."="read"},${reads}}`,
    '-c', 'permissions.claude-mem-painting.network.enabled=false',
    '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--json', '-C', cwd, '-',
  ];
}

/** The id of the run, from the first line `codex exec --json` prints. */
function threadId(stdout: string): string | null {
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line) as { type?: unknown; thread_id?: unknown };
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') return event.thread_id;
    } catch { /* not an event */ }
  }
  return null;
}

/** Plain files in a folder and the folders in it, with when each was written. Links are left out. */
function filesIn(folder: string, depth = 2): Map<string, number> {
  const found = new Map<string, number>();
  let names: string[];
  try { names = readdirSync(folder); } catch { return found; }
  for (const name of names) {
    const path = join(folder, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile()) found.set(path, stat.mtimeMs);
      else if (stat.isDirectory() && depth > 0) for (const [inner, at] of filesIn(path, depth - 1)) found.set(inner, at);
    } catch { /* gone again */ }
  }
  return found;
}

function readPicture(path: string): Uint8Array {
  if (lstatSync(path).size > MAX_PICTURE_BYTES) throw new Stopped('not-a-picture');
  return readFileSync(path);
}

/** Starts Codex, and after a stop ends it when it doesn't end by itself. */
const runCodexCli: CodexRunner = async (executable, args, options) => {
  let forced: ReturnType<typeof setTimeout> | undefined, group: number | undefined;
  const force = () => { forced = setTimeout(() => { try { if (group) process.kill(-group, 'SIGKILL'); } catch { /* it has ended */ } }, STOP_GRACE_MS); };
  options.signal.addEventListener('abort', force, { once: true });
  try {
    return await runCommand(executable, args, {
      ...options, onSpawn: started => { group = started.processGroupId; }, onStopNotSent: () => { /* `force` follows */ },
    });
  } finally {
    options.signal.removeEventListener('abort', force);
    clearTimeout(forced);
  }
};

async function defaultCodexExecutable(): Promise<string> {
  const [{ SettingsDefaultsManager }, { paths }] = await Promise.all([import('../../shared/SettingsDefaultsManager.js'), import('../../shared/paths.js')]);
  return resolveCodexExecutable(SettingsDefaultsManager.loadFromFile(paths.settings()).CLAUDE_MEM_CODEX_PATH?.trim() || 'codex');
}

/* ---------- an image key ---------- */

/**
 * The key to paint with. An OpenRouter key counts only when the settings send
 * it to openrouter.ai: with another address it belongs to another service. A
 * cmem.ai key never counts.
 */
export function choosePaintingKey(settings: { openRouter: { apiKey: string; apiUrl: string }; gemini: readonly string[] }): PaintingKey | null {
  const { apiKey, apiUrl } = settings.openRouter;
  if (apiKey && isOpenRouterApiUrl(apiUrl) && !isCmemMemoryKey(apiKey)) return { service: 'openrouter', key: apiKey };
  const gemini = keysForEndpoint(GEMINI_IMAGES_URL, settings.gemini)[0];
  return gemini ? { service: 'gemini', key: gemini } : null;
}

async function readPaintingKey(): Promise<PaintingKey | null> {
  const [{ resolveOpenRouterConfig }, { SettingsDefaultsManager }, { paths }, { getCredential }, { buildKeyPool }] = await Promise.all([
    import('../worker/OpenRouterProvider.js'), import('../../shared/SettingsDefaultsManager.js'), import('../../shared/paths.js'),
    import('../../shared/EnvManager.js'), import('../../shared/api-key-pool.js'),
  ]);
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  // The Gemini keys as GeminiProvider reads them.
  return choosePaintingKey({ openRouter: resolveOpenRouterConfig(paths.settings()), gemini: buildKeyPool(
    settings.CLAUDE_MEM_GEMINI_API_KEY || getCredential('GEMINI_API_KEY') || '',
    settings.CLAUDE_MEM_GEMINI_API_KEYS || getCredential('GEMINI_API_KEYS') || '',
  ) });
}

interface ImageAnswer {
  data?: Array<{ b64_json?: unknown }>;
  candidates?: Array<{ content?: { parts?: Array<{ thought?: boolean; inlineData?: { data?: unknown } }> } }>;
}

/** One request, never repeated: an answer that got lost may have been paid for. */
async function paintWithKey(scene: Scene, { service, key }: PaintingKey, request: NonNullable<PainterDependencies['fetch']>, signal: AbortSignal): Promise<Uint8Array> {
  if (isCmemMemoryKey(key)) throw new Stopped('no-key');
  const prompt = paintingPrompt(scene);
  const [address, auth, body] = service === 'openrouter'
    ? [OPENROUTER_IMAGES_URL, { authorization: `Bearer ${key}` }, { model: `google/${PAINTING_MODEL}`, prompt, aspect_ratio: '9:16', resolution: '1K' }]
    : [GEMINI_IMAGES_URL, { 'x-goog-api-key': key }, {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '9:16', imageSize: '1K' } },
      }];
  const response = await request(address, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth } as Record<string, string>, body: JSON.stringify(body),
    // A redirect would carry the key somewhere else.
    redirect: 'manual', credentials: 'omit', signal,
  });
  const bytes = await readCapped(response, MAX_ANSWER_BYTES);
  const text = bytes ? Buffer.from(bytes).toString('utf8') : '';
  if (response.status !== 200) {
    // Google answers a wrong key with 400.
    if (response.status === 401 || response.status === 403 || (response.status === 400 && /api[ _]key/i.test(text))) throw new Stopped('key-refused');
    if (response.status === 402) throw new Stopped('key-money');
    throw new Stopped(response.status === 429 ? 'key-limit' : 'key-failed');
  }
  if (!bytes) throw new Stopped('not-a-picture');
  let answer: ImageAnswer | null;
  try { answer = JSON.parse(text) as ImageAnswer | null; } catch { throw new Stopped('key-failed'); }
  // Gemini can send sketches it made while thinking; the picture is the last one that isn't.
  const image = service === 'openrouter' ? answer?.data?.[0]?.b64_json
    : answer?.candidates?.[0]?.content?.parts?.filter(part => part.inlineData && !part.thought).at(-1)?.inlineData?.data;
  if (typeof image !== 'string' || !image) throw new Stopped('key-no-picture');
  return Buffer.from(image, 'base64');
}

/** The full-size copy Claude-Mem would keep of any picture: WebP, under 1 MB. */
async function shrinkPicture(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  const { convertMedia } = await import('../media/converter.js');
  return (await convertMedia(bytes, mime, 'photo-v1')).viewer.bytes;
}

/* ---------- the runs ---------- */

/** The scenes that may leave this computer and have no painting yet, each once. */
export function toPaint(scenes: readonly Scene[], painted: Record<string, unknown>, names: readonly string[]): Scene[] {
  const wanted = new Map<string, Scene>();
  for (const scene of scenes) {
    const look = cleanLook(scene.look, names);
    if (look && !savedLook(painted, look) && !wanted.has(lookSlug(look))) wanted.set(lookSlug(look), { ...scene, look });
  }
  return [...wanted.values()];
}

/** One painter for the whole worker, so there is one run at a time. */
export function createPainter(dependencies: PainterDependencies) {
  const { store, onChange = () => {}, fetch: request = fetch, runCodex = runCodexCli, codexExecutable = defaultCodexExecutable,
    readKey = readPaintingKey, shrink = shrinkPicture, environment = () => process.env, now = Date.now, pictureLimitMs = PICTURE_LIMIT_MS } = dependencies;
  let painting: Painting | null = null;
  let run: { stop: AbortController; ended: Promise<void> } | null = null;
  let login: { asked: number; answer: Promise<boolean> } | null = null;

  /** Only "using ChatGPT" will do. An API key would be billed, and has no image tool. */
  async function signedInWithChatGpt(executable: string, signal: AbortSignal): Promise<boolean> {
    const result = await runCodex(executable, ['login', 'status'], {
      cwd: tmpdir(), env: codexEnvironment(environment()), signal: AbortSignal.any([signal, AbortSignal.timeout(LOGIN_CHECK_LIMIT_MS)]),
    });
    if (result.spawnError) throw new Stopped('no-codex');
    return result.exitCode === 0 && /^Logged in using ChatGPT\s*$/m.test(`${result.stdout}\n${result.stderr}`);
  }

  async function paintWithCodex(scene: Scene, executable: string, signal: AbortSignal): Promise<Uint8Array> {
    const env = codexEnvironment(environment());
    const generated = join(env.CODEX_HOME || join(homedir(), '.codex'), 'generated_images');
    // A folder of its own, so the run never sees the personal one.
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-painting-')));
    try {
      const before = filesIn(generated);
      const result = await runCodex(executable, codexArgs(executable, cwd), {
        cwd, env, signal,
        input: `$imagegen Make exactly one picture with the built-in image tool, then stop. Run no commands and copy no files. Send the image tool these words as they are:\n\n${paintingPrompt(scene)}\n`,
      });
      if (signal.aborted) throw signal.reason;
      if (result.spawnError) throw new Stopped('no-codex');
      // The owner may be making pictures in Codex at the same moment, so a new file alone proves nothing: it has to be in this run's folder.
      const id = threadId(result.stdout)?.replace(/[^a-z0-9_-]/gi, '_');
      const mine = [...(id ? filesIn(join(generated, id)) : []), ...filesIn(cwd)]
        .filter(([path]) => !before.has(path) && /\.(png|jpe?g|webp)$/i.test(path))
        .sort((a, b) => a[1] - b[1]);
      const picture = mine.at(-1);
      if (picture) return readPicture(picture[0]);
      const said = `${result.stdout}\n${result.stderr}`;
      if (/usage limit|rate limit|too many requests/i.test(said)) throw new Stopped('plan-limit');
      if (/not logged in|unauthorized|log ?in again|sign ?in again/i.test(said)) throw new Stopped('not-chatgpt');
      throw new Stopped(result.exitCode === 0 ? 'codex-no-picture' : 'codex-failed');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  async function save(look: string, came: Uint8Array): Promise<void> {
    let bytes = came, kind = came.length <= MAX_PICTURE_BYTES ? pictureKind(came) : null;
    if (!kind) throw new Stopped('not-a-picture');
    try {
      const smaller = await shrink(came, PICTURE_TYPES[kind]), smallerKind = pictureKind(smaller);
      if (smallerKind && smaller.length < came.length) { bytes = smaller; kind = smallerKind; }
    } catch { /* no converter here: it stays as it came */ }
    const name = `painted-${lookSlug(look)}.${kind}`;
    try {
      await store.savePicture(name, bytes);
      await store.saveLook('painted', look, { src: PICTURES_PATH + name });
    } catch {
      throw new Stopped('not-saved');
    }
  }

  async function paintAll(scenes: Scene[], source: PaintingSource, state: Painting, stop: AbortSignal): Promise<void> {
    let limit: AbortSignal | undefined;
    try {
      let paint: (scene: Scene, signal: AbortSignal) => Promise<Uint8Array>;
      if (source === 'chatgpt') {
        const found = await codexExecutable();
        // macOS's sandbox has to open the real file, not the link on PATH.
        let executable = found;
        try { executable = realpathSync(found); } catch { /* a bare name, for spawn to find */ }
        if (!await signedInWithChatGpt(executable, stop)) throw new Stopped('not-chatgpt');
        paint = (scene, signal) => paintWithCodex(scene, executable, signal);
      } else {
        const key = await readKey();
        if (!key) throw new Stopped('no-key');
        paint = (scene, signal) => paintWithKey(scene, key, request, signal);
      }
      for (const scene of scenes) {
        if (stop.aborted) return;
        limit = AbortSignal.timeout(pictureLimitMs);
        const bytes = await paint(scene, AbortSignal.any([stop, limit]));
        await save(scene.look, bytes);
        limit = undefined;
        state.done++;
        onChange();
      }
    } catch (error) {
      if (stop.aborted) return; // the owner stopped it
      const why: PaintingStop = error instanceof Stopped ? error.why : limit?.aborted ? 'too-long' : source === 'key' ? 'key-failed' : 'codex-failed';
      // The reason only: an error's own words can hold the look or an address.
      logger.warn('WORKER', 'Painting stopped', { source, why, done: state.done, total: state.total });
      state.error = PAINTING_STOPS[why];
    }
  }

  return {
    /** The run that's going or that ended last. Null when there was none, or the owner stopped it. */
    state: (): Painting | null => painting && { ...painting },

    /**
     * Paints every look that may leave this computer and has no painting yet.
     * While a run is going it only says how far that one is. Call it only
     * when the owner chose this source and pressed the button.
     */
    async start(scenes: readonly Scene[], source: PaintingSource, names: readonly string[]): Promise<Painting> {
      const { painted } = await store.readLooks();
      if (run) return { ...painting! };
      const wanted = toPaint(scenes, painted, names);
      const state: Painting = painting = { done: 0, total: wanted.length };
      if (!wanted.length) return { ...state };
      const stop = new AbortController();
      const ended = paintAll(wanted, source, state, stop.signal).then(() => {
        run = null;
        if (stop.signal.aborted) painting = null;
        onChange();
      });
      run = { stop, ended };
      onChange();
      return { ...state };
    },

    /** Stops the run and forgets it. The pictures it finished stay. Resolves once nothing is running. */
    async cancel(): Promise<void> {
      run?.stop.abort();
      await run?.ended;
    },

    /** Resolves when the run that's going ends. */
    ended: (): Promise<void> => run?.ended ?? Promise.resolve(),

    /** Which sources would work here now. */
    async can(): Promise<{ photos: true; chatgpt: boolean; key: PaintingKey['service'] | null }> {
      if (!login || now() - login.asked > LOGIN_ANSWER_MS) {
        login = { asked: now(), answer: Promise.resolve(codexExecutable()).then(executable => signedInWithChatGpt(executable, new AbortController().signal)).catch(() => false) };
      }
      const [chatgpt, key] = await Promise.all([login.answer, Promise.resolve(readKey()).catch(() => null)]);
      return { photos: true, chatgpt, key: key?.service ?? null };
    },
  };
}

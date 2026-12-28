// SPDX-License-Identifier: Apache-2.0
/**
 * `npx claude-mem me`: the owner's own page, and the same files from a
 * terminal. The page, the /me skill and this command change one folder, all
 * through the worker, so none of them can fall behind.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bulk, parts, readChoices, receipt, writeChoices, type Answer, type Menu } from '../../../plugin/ui/personal-ai/core.mjs';
import menuJson from '../../../plugin/ui/personal-ai/menu.json';
import { check } from '../../../plugin/ui/personal-ai/film/check.mjs';
import { ignoreInGit, personalAiDir, readFilm } from '../../services/personal-ai/folder.js';
import { readLocalApiToken } from '../../shared/hook-settings.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { ensureWorkerRunning, getWorkerPort, workerHttpRequest } from '../../shared/worker-utils.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { findBunExecutablePath } from '../install/tool-path.js';
import { npmPackagePluginDirectory } from '../utils/paths.js';

const menu = menuJson as Menu;
const HELP = `Your personal AI: a private page about you, on this computer.

  npx claude-mem me                     Make the folder if it's missing, and open your page
  npx claude-mem me answer "<reply>"    Say what may be looked at, like "everyday, no family, never money"
  npx claude-mem me where               Print the folder
  npx claude-mem me sync                Put me.md in top of mind, and put me.md in that order
  npx claude-mem me off                 Take me.md out of top of mind
  npx claude-mem me paint [--yes]       Say how many pictures are missing. With --yes, paint them
  npx claude-mem me film <story id>     Check a story's film, and say what to fix
  npx claude-mem me hide                Never show the invitation to this again

  me start --no-open makes the folder without opening the page.`;

/** How long \`me paint\` stays to say how it went. The page shows the rest. */
const PAINT_WATCH_MS = 90_000;
const PAINT_LOOK_MS = 3_000;
const TRIES = 5;

interface Reply { status: number; body: Record<string, unknown> | null }
export interface MeCommandIo {
  request?: (path: string, method: string, body?: unknown) => Promise<Reply>;
  ready?: () => Promise<boolean>;
  open?: (url: string) => void | Promise<void>;
  log?: (line: string) => void;
  error?: (line: string) => void;
  dir?: () => string;
  hide?: () => boolean;
  token?: () => string;
  port?: () => number;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

async function askWorker(path: string, method: string, body?: unknown): Promise<Reply> {
  const response = await workerHttpRequest(`/api/me/${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'x-personal-ai': '1' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json().catch(() => null) as Reply['body'] };
}

/** Claude runs this too, so it doesn't need a terminal of its own, only a screen. */
async function openPage(url: string): Promise<void> {
  const hasScreen = process.platform !== 'linux' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  if (hasScreen && !process.env.CI && !process.env.SSH_CONNECTION && !process.env.SSH_TTY) (await import('./install.js')).openBrowser(url);
}

/** Stops the invitation in Claude Code and Codex, and nothing else. It works without the worker. */
function hideInvitation(): boolean {
  const bun = findBunExecutablePath();
  const script = join(npmPackagePluginDirectory(), 'skills', '2026', 'scripts', 'hide-personal-ai.mjs');
  return bun !== null && spawnSync(bun, ['--no-env-file', script], {
    env: sanitizeEnv(process.env), stdio: 'ignore', windowsHide: true, timeout: 10_000,
  }).status === 0;
}

const plain = (text: string): string => text.replace(/[*“”"]/g, '').replace(/[’']/g, '’').replace(/\s+/g, ' ').trim().toLowerCase();
/** The film's quotes that aren't word for word in the story. */
function madeUpQuotes(dir: string, id: string, quotes: string[]): string[] {
  let stories: { id?: unknown; cards?: { text?: unknown; quote?: unknown; words?: unknown }[] }[] = [];
  try { stories = JSON.parse(readFileSync(join(dir, 'stories.json'), 'utf8')); } catch { /* the page says so */ }
  const story = Array.isArray(stories) ? stories.find(one => one?.id === id) : undefined;
  if (!Array.isArray(story?.cards)) throw new Refused(`There is no story called ${id} in stories.json, so its film has nowhere to play.`);
  const said = story.cards.flatMap(card => [card?.quote, card?.words, ...(typeof card?.text === 'string' ? card.text.match(/“[^”]+”|"[^"]+"/g) ?? [] : [])]).filter((line): line is string => typeof line === 'string').map(plain);
  return quotes.filter(quote => !said.some(line => line.includes(plain(quote))));
}

/** A no, in words for the owner. */
class Refused extends Error {}
const words = (value: unknown): string => typeof value === 'string' ? value : '';

/** Runs the command; returns the exit code. */
export async function runMeCommand(args: string[], io: MeCommandIo = {}): Promise<number> {
  const log = io.log ?? ((line: string) => console.log(line));
  const error = io.error ?? ((line: string) => console.error(line));
  const request = io.request ?? askWorker;
  const wait = io.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const now = io.now ?? Date.now;
  const dir = io.dir ?? (() => personalAiDir(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)));
  const [verb = 'start', ...rest] = args[0]?.startsWith('--') && args[0] !== '--help' ? ['start', ...args] : args;

  async function ask(path: string, method: string, body?: unknown, alsoFine: number[] = []): Promise<Record<string, unknown>> {
    const reply = await request(path, method, body);
    if ((reply.status >= 200 && reply.status < 300) || alsoFine.includes(reply.status)) return reply.body ?? {};
    // A worker from before this command has no such address.
    if (reply.status === 404 && !/npx claude-mem me/.test(words(reply.body?.error))) throw new Refused('The Claude-Mem that is running is older than this command. Run npx claude-mem update, then try again.');
    throw new Refused(words(reply.body?.error) || `Claude-Mem answered ${reply.status}.`);
  }

  async function start(): Promise<void> {
    const made = await ask('start', 'POST', {});
    const isNew = Array.isArray(made.made) && made.made.includes('me.md');
    log(isNew ? `Made your folder: ${words(made.dir)}` : `Your folder: ${words(made.dir)}`);
    if (made.hidesPasswords === false) log('Password hiding is off. Before any old mail is read, set CLAUDE_MEM_REDACT_ENABLED and CLAUDE_MEM_REDACT_GENERIC_ENABLED to "true" in Claude-Mem’s settings.');
    else if (isNew) log('Passwords are hidden in everything Claude-Mem saves, in all your projects.');
    if (made.planPaints === true) log('Your cmem.ai plan paints story pictures: answer "Pictures: painted by Claude-Mem" for those.');
    const page = `http://localhost:${(io.port ?? getWorkerPort)()}/me`;
    log(`Your page: ${page}`);
    if ((io.token ?? readLocalApiToken)()) log('Claude-Mem is locked with a token here. Open the page with ?token= and your token at the end.');
    else if (!rest.includes('--no-open')) await (io.open ?? openPage)(page);
  }

  async function answer(): Promise<number> {
    const reply = rest.join(' ').trim();
    if (!reply) { error('Say what may be looked at, like: npx claude-mem me answer "everyday, no family, never money"'); return 1; }
    const said = bulk(menu, reply);
    const saysParts = Object.keys(said.answers).length > 0, saysPlaces = Object.keys(said.places).length > 0;
    const unclear = said.unknown.length > 0 ? `I didn’t get: ${said.unknown.join(', ')}. Nothing changed for that.` : '';
    if (!saysParts && !saysPlaces && !said.pictures) {
      log(unclear || 'Nothing changed.');
      return unclear ? 1 : 0;
    }
    let file = await ask('file/choices', 'GET'), all: Record<string, Answer> = {};
    for (let i = 0; ; i++) {
      const before = readChoices(words(file.text), menu);
      // Every part gets its answer written down, so nobody asks about it again.
      all = Object.fromEntries(parts(menu).map(({ name }) => [name, said.answers[name] ?? before.parts[name] ?? 'not now']));
      const text = writeChoices(words(file.text), menu, {
        ...(saysParts ? { parts: all } : {}),
        ...(saysPlaces ? { places: Object.fromEntries(menu.places.map(({ name }) => [name, said.places[name] ?? before.places[name] ?? 'not now'])) } : {}),
        ...(said.pictures ? { pictures: said.pictures } : {}),
      });
      const saved = await ask('file/choices', 'PUT', { text, rev: words(file.rev) }, [409]);
      if (typeof saved.text !== 'string') { file = { text, rev: saved.rev }; break; }
      if (i >= TRIES) throw new Refused('choices.md kept changing, so nothing was saved. Try again.');
      file = saved;
    }
    log(receipt(menu, all));
    const now = readChoices(words(file.text), menu);
    if (saysPlaces) {
      const open = menu.places.filter(({ name }) => now.places[name] === 'yes').map(({ name }) => name.toLowerCase());
      log(open.length ? `Where I can look: ${open.join(', ')}.` : 'I can’t look anywhere. I go by what you tell me.');
    }
    if (said.pictures) log(`Pictures: ${menu.pictures.find(({ id }) => id === said.pictures)?.name.replace(/^[A-Z]/, first => first.toLowerCase())}.`);
    if (said.pictures === 'cmem') {
      // Making the folder again changes nothing, and its answer waits for cmem.ai.
      if ((await ask('start', 'POST', {})).planPaints !== true) log('Claude-Mem isn’t painting for this account, so matching photos fill in.');
    }
    if (said.showPrivate) {
      const closed = menu.groups.filter(group => !group.bulk).flatMap(group => group.parts).filter(({ name }) => all[name] !== 'yes').map(({ name }) => name.toLowerCase());
      if (closed.length) log(`The private side opens only by name. Still closed: ${closed.join(', ')}.`);
    }
    if (unclear) log(unclear);
    return 0;
  }

  async function paint(): Promise<number> {
    const state = await ask('state', 'GET');
    if (state.exists !== true) throw new Refused('There is no personal AI folder yet. Run npx claude-mem me start.');
    const source = readChoices(words((state.choices as { text?: unknown }).text), menu).pictures;
    if (source === 'cmem') { log('Those paint themselves as your page shows them.'); return 0; }
    if (source !== 'chatgpt' && source !== 'key') throw new Refused('Your pictures aren’t painted. To change that: npx claude-mem me answer "pictures: my ChatGPT"');
    const missing = Number(state.missing) || 0, whose = source === 'chatgpt' ? 'your ChatGPT plan' : 'your own image key, which costs you a little each';
    const going = state.painting as { done: number; total: number; error?: string } | null;
    const running = going && !going.error && going.done < going.total;
    if (!running && !missing) { log('No pictures are missing.'); return 0; }
    if (!running && !rest.includes('--yes')) {
      log(`${missing} ${missing === 1 ? 'picture is' : 'pictures are'} missing. Painting uses ${whose}.`);
      log('To paint them: npx claude-mem me paint --yes');
      return 0;
    }
    if (!running) await ask('paint', 'POST', {});
    for (const until = now() + PAINT_WATCH_MS; ;) {
      const painting = (await ask('state', 'GET')).painting as typeof going;
      if (!painting) { log('Painting was stopped.'); return 0; }
      if (painting.error) { error(`Painted ${painting.done} of ${painting.total}, then it stopped. ${painting.error}`); return 1; }
      if (painting.done >= painting.total) { log(`Painted ${painting.total} of ${painting.total}.`); return 0; }
      if (now() >= until) { log(`Painted ${painting.done} of ${painting.total} so far. The rest show up on your page as they’re done.`); return 0; }
      await wait(PAINT_LOOK_MS);
    }
  }

  async function sync(): Promise<void> {
    const { entries, leftOut } = await ask('sync', 'POST', {}) as { entries: number; leftOut: string[] };
    log(`${entries} ${entries === 1 ? 'entry' : 'entries'} of me.md in top of mind, and me.md is in that order.`);
    if (leftOut?.length) log(`Left out: ${leftOut.length}. They’re in a locked part, named twice, or there wasn’t room.`);
  }

  if (verb === 'help' || args.includes('--help') || args.includes('-h')) { log(HELP); return 0; }
  if (verb === 'where') { log(dir()); return 0; }
  if (verb === 'film') {
    const id = words(rest[0]).replace(/\.film$/, ''), folder = dir();
    if (!id) { error('Say which story, by its id: npx claude-mem me film one-show'); return 1; }
    const script = readFilm(folder, `${id}.film`);
    if (script === null) { error(`There is no ${id}.film in ${folder}, or it can’t be read. A story’s id has lowercase letters, numbers and dashes.`); return 1; }
    try {
      ignoreInGit(folder, '*.film');
      const { problems, notes, film } = check(script, folder);
      const quotes = film?.scenes.flatMap(scene => scene.say.filter(line => line.quote).map(line => line.text)) ?? [];
      const wrong = [...problems, ...madeUpQuotes(folder, id, quotes).map(quote => `“${quote}” isn’t in the story word for word. Use the exact words, or say it as the narrator.`)];
      if (wrong.length || !film) { error(wrong.join('\n')); return 1; }
      log(`Good. “${film.title}” runs ${Math.round(film.d)} seconds in ${film.scenes.length} ${film.scenes.length === 1 ? 'scene' : 'scenes'}. It’s on your page, at the end of the story.`);
      if (notes.length) log(`Worth a look:\n${notes.join('\n')}`);
      return 0;
    } catch (cause) {
      error(cause instanceof Refused ? cause.message : `That film couldn’t be checked (${cause instanceof Error ? cause.message : String(cause)}).`);
      return 1;
    }
  }
  if (verb === 'hide') {
    if (!(io.hide ?? hideInvitation)()) { error('That couldn’t be saved. Run npx claude-mem me hide again.'); return 1; }
    log('The invitation won’t show again. Type /me whenever you want to open yours.');
    return 0;
  }
  if (!['start', 'answer', 'sync', 'off', 'paint'].includes(verb)) { error(HELP); return 1; }
  try {
    if (!await (io.ready ?? ensureWorkerRunning)()) throw new Refused('Claude-Mem isn’t running and wouldn’t start. Run npx claude-mem doctor to see why.');
    if (verb === 'answer') return await answer();
    if (verb === 'paint') return await paint();
    if (verb === 'sync') await sync();
    else if (verb === 'off') {
      const { turnedOff } = await ask('sync', 'POST', { off: true });
      log(turnedOff ? 'me.md is out of top of mind.' : 'me.md wasn’t in top of mind.');
    } else await start();
    return 0;
  } catch (cause) {
    error(cause instanceof Refused ? cause.message : `Claude-Mem didn’t answer (${cause instanceof Error ? cause.message : String(cause)}). Run npx claude-mem doctor to see why.`);
    return 1;
  }
}

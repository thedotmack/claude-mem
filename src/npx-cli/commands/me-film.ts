// SPDX-License-Identifier: Apache-2.0
/**
 * `npx claude-mem me film`: a story as a short film, drawn in code by the
 * owner's own Claude. Claude writes `films/<story id>/film.mjs`. This fetches
 * the drawing package once, runs that file in a process of its own, and puts
 * the finished video where the page looks for it.
 *
 * film.mjs is a program, so running it is the same as Claude running any other
 * script it wrote. The /me skill doesn't pre-approve this command for that reason.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILM_ID, FILMS, ignoreInGit } from '../../services/personal-ai/folder.js';
import { DATA_DIR } from '../../shared/paths.js';
import { commandInvocation } from '../../shared/spawn.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { findBunExecutablePath } from '../install/tool-path.js';
import { npmPackagePluginDirectory } from '../utils/paths.js';

export const FILM_HELP = `A story as a short film.

  npx claude-mem me film start <story id>            Get ready to draw it, and say where everything is
  npx claude-mem me film look <story id> [moments]   Draw a few moments, to look at. Moments are seconds or scene names
  npx claude-mem me film make <story id>             Draw all of it, and put it on the page`;

export interface MeFilmIo {
  folder: string;
  log: (line: string) => void;
  error: (line: string) => void;
  /** The owner's address on my-space.ai, or ''. */
  page: () => Promise<string>;
  /** Runs Bun and gives its exit code. */
  run?: (args: string[], options: { cwd: string; tools: string }) => Promise<number>;
  tools?: string;
  /** The kit: plugin/skills/me/film. */
  kit?: string;
}

/** Only what a program needs to start and to find a temporary folder. No keys, no tokens. */
const PLAIN_ENV = ['PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'SystemRoot', 'SYSTEMROOT', 'windir', 'LANG', 'LC_ALL'];
const plainEnv = (): NodeJS.ProcessEnv => Object.fromEntries(PLAIN_ENV.flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]]));
function runBun(args: string[], { cwd, tools }: { cwd: string; tools: string }, { network = false } = {}): Promise<number> {
  const bun = findBunExecutablePath();
  if (!bun) return Promise.reject(new Error('Bun is missing. Run npx claude-mem install, then try again.'));
  // npm's Bun is a bun.cmd shim on Windows, which spawn cannot start by itself.
  const invocation = commandInvocation(bun, args);
  return new Promise((done, failed) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd, stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      env: sanitizeEnv({ ...(network ? process.env : plainEnv()), FILM_TOOLS: tools }),
    });
    child.on('error', failed);
    child.on('exit', code => done(code ?? 1));
  });
}

const kitFolder = (): string => join(npmPackagePluginDirectory(), 'skills', 'me', 'film');

/** Fetches the drawing package into Claude-Mem's own folder, at the exact versions this release was tested with. */
async function getTools(kit: string, tools: string, log: (line: string) => void, run: MeFilmIo['run']): Promise<void> {
  const from = join(kit, 'tools'), wanted = readFileSync(join(from, 'bun.lock'), 'utf8'), stamp = join(tools, 'ready.lock');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted) return;
  log('Getting what the film is drawn with. This happens once.');
  mkdirSync(tools, { recursive: true });
  rmSync(stamp, { force: true });
  for (const name of ['package.json', 'bun.lock']) copyFileSync(join(from, name), join(tools, name));
  const args = ['--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'];
  // The download may need the owner's proxy, so this one gets the ordinary environment.
  const code = await (run ? run(args, { cwd: tools, tools }) : runBun(args, { cwd: tools, tools }, { network: true }));
  if (code !== 0) throw new Error('What the film is drawn with couldn’t be downloaded. Check the connection, then try again.');
  writeFileSync(stamp, wanted);
}

interface Story { id: string; title?: unknown; cards: unknown[] }
function findStory(folder: string, id: string): Story | null {
  try {
    const stories: unknown = JSON.parse(readFileSync(join(folder, 'stories.json'), 'utf8').replace(/^\uFEFF/, ''));
    return (Array.isArray(stories) ? stories as Story[] : []).find(one => one?.id === id && Array.isArray(one.cards)) ?? null;
  } catch {
    return null;
  }
}

/** Runs the command; returns the exit code. */
export async function runMeFilm(args: string[], io: MeFilmIo): Promise<number> {
  const [verb = '', id = '', ...moments] = args, { folder, log, error } = io;
  if (!['start', 'look', 'make'].includes(verb)) { error(FILM_HELP); return 1; }
  if (!FILM_ID.test(id)) { error(`Say which story, by its id: npx claude-mem me film ${verb} one-show`); return 1; }
  const story = findStory(folder, id);
  if (!story) { error(`There is no story called ${id} in ${join(folder, 'stories.json')}.`); return 1; }
  const here = join(folder, FILMS, id), film = join(here, 'film.mjs'), tools = io.tools ?? join(DATA_DIR, 'film-tools');
  try {
    const kit = io.kit ?? kitFolder();
    if (verb !== 'start' && !existsSync(film)) { error(`There is no ${film} yet. Start with: npx claude-mem me film start ${id}`); return 1; }
    await getTools(kit, tools, log, io.run);
    ignoreInGit(folder, `${FILMS}/`);
    mkdirSync(here, { recursive: true, mode: 0o700 }); // from here on the page says it's being made
    if (verb === 'start') {
      log(`Write the film here: ${film}${existsSync(film) ? ' (there is one already)' : ''}`);
      log(`How: ${join(kit, '..', 'film.md')}`);
      log(`What you can draw, and how: the top of ${join(kit, 'parts.mjs')}, draw.mjs, words.mjs and sound.mjs beside it`);
      log(`The story: "${id}" in ${join(folder, 'stories.json')}. Its photos, if it has any, are in ${join(folder, 'pictures')}`);
      return 0;
    }
    const job = join(here, `.${verb}.json`), out = verb === 'look' ? join(here, 'look.png') : join(folder, FILMS, `${id}.mp4`);
    writeFileSync(job, JSON.stringify({ film, out, folder, story, page: await io.page(), times: moments.flatMap(one => one.split(',')).filter(Boolean) }), { mode: 0o600 });
    try {
      const code = await (io.run ?? runBun)(['--no-env-file', join(kit, 'run.mjs'), verb, job], { cwd: here, tools });
      if (code === 0 && verb === 'make') log('It’s on their page, on the first and last card of the story.');
      return code;
    } finally {
      rmSync(job, { force: true });
    }
  } catch (cause) {
    error(cause instanceof Error ? cause.message : String(cause));
    return 1;
  }
}

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mp4, rateFor } from '../../plugin/skills/me/film/mp4.mjs';
import { studio } from '../../plugin/skills/me/film/sound.mjs';
import { runMeFilm } from '../../src/npx-cli/commands/me-film.js';

const KIT = join(import.meta.dir, '../../plugin/skills/me/film');
let root: string, folder: string, tools: string, said: string[], wrong: string[], ran: { args: string[]; cwd: string; job: Record<string, any> | null }[], exit: number;
const film = (args: string[], page = '') => runMeFilm(args, {
  folder, tools, kit: KIT, log: line => said.push(line), error: line => wrong.push(line), page: async () => page,
  run: async (given, { cwd }) => { ran.push({ args: given, cwd, job: given.at(-1)!.endsWith('.json') ? JSON.parse(readFileSync(given.at(-1)!, 'utf8')) : null }); return exit; },
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pai-film-')); folder = join(root, 'me'); tools = join(root, 'tools'); said = []; wrong = []; ran = []; exit = 0;
  mkdirSync(folder); writeFileSync(join(folder, 'stories.json'), JSON.stringify([{ id: 'one-show', title: 'One show', cards: [{ when: '2005', quote: 'we were so loud' }] }]));
  writeFileSync(join(folder, '.gitignore'), 'me.md\npage.json\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const write = () => writeFileSync(join(folder, 'films/one-show/film.mjs'), 'export default () => ({})');

describe('npx claude-mem me film', () => {
  it('gets the drawing package once, at the versions this release was tested with', async () => {
    expect(await film(['start', 'one-show'])).toBe(0);
    expect(ran.map(r => r.args)).toEqual([['--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts']]);
    expect(ran[0].cwd).toBe(tools);
    for (const name of ['package.json', 'bun.lock']) expect(readFileSync(join(tools, name), 'utf8')).toBe(readFileSync(join(KIT, 'tools', name), 'utf8'));
    expect(said.join('\n')).toContain(join(folder, 'films', 'one-show', 'film.mjs'));
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('me.md\npage.json\nfilms/\n');
    await film(['start', 'one-show']);
    expect(ran).toHaveLength(1);
  });
  it('tries the download again when it failed', async () => {
    exit = 1;
    expect(await film(['start', 'one-show'])).toBe(1);
    expect(wrong.join()).toContain('Check the connection');
    expect(existsSync(join(folder, 'films'))).toBe(false); // so the page doesn't say that one is being made
    exit = 0;
    expect(await film(['start', 'one-show'])).toBe(0);
    expect(ran).toHaveLength(2);
  });
  it('hands the drawing its story, where to save, and the owner’s page', async () => {
    await film(['start', 'one-show']); write(); ran = [];
    expect(await film(['look', 'one-show', 'hook', '3,4.5'], 'my-space.ai/june')).toBe(0);
    expect(await film(['make', 'one-show'], 'my-space.ai/june')).toBe(0);
    expect(ran.map(r => r.args[2])).toEqual(['look', 'make']);
    expect(ran[0].job).toMatchObject({ times: ['hook', '3', '4.5'], page: 'my-space.ai/june', out: join(folder, 'films/one-show/look.png') });
    expect(ran[1].job).toMatchObject({ page: 'my-space.ai/june', out: join(folder, 'films/one-show.mp4'), story: { id: 'one-show' } });
    expect(existsSync(join(folder, 'films/one-show/.make.json'))).toBe(false);
  });
  it('says what is missing, and runs nothing', async () => {
    for (const args of [[], ['draw', 'one-show'], ['make'], ['make', '../me'], ['make', 'gone'], ['make', 'one-show']]) expect(await film(args)).toBe(1);
    expect(ran).toEqual([]);
    expect(wrong).toHaveLength(6);
    expect(wrong.at(-1)).toContain('me film start one-show');
  });
  it('passes on that drawing it went wrong', async () => {
    await film(['start', 'one-show']); write(); exit = 1;
    expect(await film(['make', 'one-show'])).toBe(1);
    expect(said.join()).not.toContain('on their page');
  });
});

describe('the kit', () => {
  it('makes sound of the right length that never clips, the same every time', () => {
    const score = () => { const a = studio(12, { sampleRate: 24_000 }); a.mood('sneaky', 0, 5); a.mood('bright', 5, 8.7, { key: 'F' }); a.boing(2); a.thud(5); a.ending(8.7); return a.done(); };
    const one = score(), two = score();
    expect(one.left).toHaveLength(12 * 24_000);
    for (const side of [one.left, one.right]) { let loudest = 0; for (const x of side) loudest = Math.max(loudest, Number.isFinite(x) ? Math.abs(x) : 9); expect(loudest).toBeGreaterThan(.1); expect(loudest).toBeLessThanOrEqual(1); }
    expect(one.left).toEqual(two.left);
  });
  it('packs an mp4 that starts playing from its first byte', () => {
    const chunks = [{ data: new Uint8Array(10).fill(1), key: true }, { data: new Uint8Array(4).fill(2), key: false }];
    const file = Buffer.concat(mp4({ desc: new Uint8Array(8), chunks, fps: 30, w: 1080, h: 1920 }, { desc: new Uint8Array(2), chunks: [{ data: new Uint8Array(6).fill(3) }], rate: 48_000 }));
    const boxes: string[] = []; for (let i = 0; i < file.length; i += file.readUInt32BE(i)) boxes.push(file.toString('latin1', i + 4, i + 8));
    expect(boxes).toEqual(['ftyp', 'moov', 'mdat']);
    const at = file.indexOf('stco') + 12, first = file.readUInt32BE(at);
    expect([...file.subarray(first, first + 14)]).toEqual([...Array(10).fill(1), ...Array(4).fill(2)]);
  });
  it('keeps a film of any length small enough for my-space.ai', () => {
    expect(rateFor(50)).toBe(6e6);
    for (let s = 5; s <= 185; s += 5) expect((rateFor(s) + 192_000) * s / 8).toBeLessThan(50 * 1024 * 1024 * .95);
  });
  it('pins both packages by their checksums', () => {
    const wanted = JSON.parse(readFileSync(join(KIT, 'tools/package.json'), 'utf8')).dependencies, lock = readFileSync(join(KIT, 'tools/bun.lock'), 'utf8');
    for (const [name, version] of Object.entries(wanted)) { expect(version).toMatch(/^\d+\.\d+\.\d+$/); expect(lock).toContain(`"${name}@${version}"`); }
    expect(lock.match(/"@napi-rs\/[^"]+@\d[^"]*", "", .*"sha512-/g)!.length).toBeGreaterThan(18);
  });
  it('credits the skill its way of telling comes from', () => {
    for (const path of ['../film.md', '../../../../docs/public/usage/personal-ai.mdx']) { const text = readFileSync(join(KIT, path), 'utf8'); expect(text).toContain('https://github.com/mromidev/claude-animated-shorts'); expect(text).toContain('Mr omi'); }
  });
});

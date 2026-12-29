import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check } from '../../plugin/ui/personal-ai/film/check.mjs';
import { plan, state } from '../../plugin/ui/personal-ai/film/film.mjs';
import { mp4 } from '../../plugin/ui/personal-ai/film/save.mjs';
import { parse } from '../../plugin/ui/personal-ai/film/script.mjs';
import { render, wav } from '../../plugin/ui/personal-ai/film/sound.mjs';
import { runMeCommand } from '../../src/npx-cli/commands/me.js';

const GUIDE = readFileSync(join(import.meta.dir, '../../plugin/skills/me/film.md'), 'utf8').replace(/\r\n/g, '\n');
const SAMPLE = GUIDE.match(/```\n(title:[\s\S]*?)```/)![1];

const SOCK = `title: The missing sock
colors: plum

bedroom, night
  dog from left > walk to 40 > look around
  say: Every week, *one sock* goes missing.

desk, night, brush
  envelope at 70 hidden > wait 1 > drop > open
  quote: we found the socks
`;

describe('the film kit', () => {
  it('plays the script in the guide', () => {
    const { problems, film } = check(SAMPLE);
    expect(problems).toEqual([]);
    expect(film!.scenes).toHaveLength(7);
  });
  it('names a mistake with its line, in plain words', () => {
    expect(check('title: X\n\nkitchen, night\n  catt at 50 > wlak to 60\n  say: Hello.\n').problems[0]).toMatch(/^Line 4/);
  });
  it('turns down what the page couldn’t play', () => {
    const say = (text: string) => check(`title: X\n\n${text}`).problems[0];
    expect(say('kitchen, night\n  say: Hello.\n\nagain\n')).toMatch(/nothing has yet/);
    expect(say('kitchen, night, 400s\n  cat at 50\n  say: Hello.\n')).toMatch(/Keep it under 3/);
    for (const src of ['https://example.com/x.jpg', '../me.jpg', '/api/me/x.jpg']) expect(say(`den, night\n  photo "${src}" at 50\n  say: Hello.\n`)).toMatch(/pictures folder/);
  });
  it('runs moves in order and ends them where they should', () => {
    const scene = plan(parse('title: X\n\nkitchen, night\n  cat from left > walk to 40 > sit\n  say: Hello.\n').film).scenes[0];
    const start = state(scene.parts[0], 0), end = state(scene.parts[0], scene.d);
    expect(start.x).toBeLessThan(100);
    expect(end.x).toBeGreaterThan(start.x + 200);
  });
  it('makes the same film from the same script', () => {
    const one = plan(parse(SAMPLE).film), two = plan(parse(SAMPLE).film);
    expect(one.d).toBe(two.d);
    expect(one.sounds).toEqual(two.sounds);
  });
  it('plays sound of the right length that never clips', () => {
    const film = plan(parse(SAMPLE).film), sound = render(film, 24000);
    expect(Math.abs(sound.L.length / 24000 - film.d)).toBeLessThan(0.1);
    for (const side of [sound.L, sound.R]) {
      let loudest = 0;
      for (const x of side) loudest = Math.max(loudest, Number.isFinite(x) ? Math.abs(x) : 2);
      expect(loudest).toBeGreaterThan(0.1);
      expect(loudest).toBeLessThanOrEqual(1);
    }
    expect(Buffer.from(wav(sound)).toString('latin1', 0, 4)).toBe('RIFF');
  });
  it('starts a video file the way one should', async () => {
    const frame = { data: new Uint8Array(10), key: true };
    const file = mp4({ codec: 'avc1.640028', desc: new Uint8Array(8), chunks: [frame, frame], fps: 24, w: 1080, h: 1920 }, { codec: 'opus', chunks: [{ data: new Uint8Array(4), dur: 960 }], sr: 48000 });
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.toString('latin1', 4, 8)).toBe('ftyp');
    expect(bytes.includes('moov') && bytes.includes('mdat')).toBe(true);
  });
});

describe('npx claude-mem me film', () => {
  let dir: string, lines: string[], errors: string[];
  const film = (...args: string[]) => runMeCommand(['film', ...args], { dir: () => dir, log: line => { lines.push(line); }, error: line => { errors.push(line); }, ready: async () => { throw new Error('the worker is not needed'); } });
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pai-film-')); lines = []; errors = [];
    write('stories.json', JSON.stringify([{ id: 'missing-sock', cards: [{ when: '2014', text: 'Your mom wrote “behind the dryer”.', quote: 'Guess what? We found the socks!' }] }]));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('says a good one is on the page, without Claude-Mem running', async () => {
    write('missing-sock.film', SOCK);
    expect(await film('missing-sock')).toBe(0);
    expect(lines[0]).toContain('“The missing sock”');
    expect(lines[0]).toContain('2 scenes');
    expect(errors).toEqual([]);
  });
  it('catches a quote that isn’t in the story', async () => {
    write('missing-sock.film', SOCK.replace('we found the socks', 'we never found them'));
    expect(await film('missing-sock')).toBe(1);
    expect(errors.join()).toContain('“we never found them”');
    // The narrator's words aren't a quote either, but what the narrator quotes is.
    write('missing-sock.film', SOCK.replace('we found the socks', 'your mom wrote'));
    expect(await film('missing-sock')).toBe(1);
    write('missing-sock.film', SOCK.replace('we found the socks', 'behind the dryer'));
    expect(await film('missing-sock.film')).toBe(0);
  });
  it('says which line is wrong, which file is missing, and which story isn’t there', async () => {
    write('missing-sock.film', 'title: X\n\nkitchen, night\n  catt at 50\n  say: Hello.\n');
    write('other.film', SOCK);
    expect([await film('missing-sock'), await film('nope'), await film('../me'), await film('other'), await film()]).toEqual([1, 1, 1, 1, 1]);
    expect(errors[0]).toMatch(/^Line 4/);
    expect(errors[1]).toContain('nope.film');
    expect(errors[3]).toContain('no story called other');
    expect(errors[4]).toContain('Say which story');
  });
  it('keeps films out of git in a folder from before films, once', async () => {
    write('missing-sock.film', SOCK); write('.gitignore', 'page.json\npictures/\n');
    await film('missing-sock'); await film('missing-sock');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('page.json\npictures/\n*.film\n');
  });
});

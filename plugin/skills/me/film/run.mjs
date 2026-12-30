#!/usr/bin/env bun
// Draws a film. `npx claude-mem me film` starts this in a process of its own, with FILM_TOOLS set to the drawing package.
//
//   run.mjs look job.json   pictures of chosen moments, side by side, to look at before saving
//   run.mjs make job.json   the whole film as an mp4
// The job: { film, out, story, folder, page, times, width }
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { basename, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codecs, createCanvas, loadImage, Path2D, PathOp } from './canvas.mjs';
import * as draw from './draw.mjs';
import { mp4, rateFor } from './mp4.mjs';
import * as parts from './parts.mjs';
import { studio } from './sound.mjs';
import * as words from './words.mjs';

const FPS = 30, RATE = 48_000, { W, H } = draw, LONGEST = 180;
const [verb, given, ...rest] = process.argv.slice(2), job = JSON.parse(readFileSync(given, 'utf8'));
const fail = message => { console.error(message); process.exit(1); };
/** Where in film.mjs it went wrong, for whoever is writing it. */
const whereabouts = e => /film\.mjs[^\s)]*?:(\d+):\d+/.exec(e?.stack || '')?.[1];
const explain = (e, where) => fail(`${where}: ${e?.message || e}${whereabouts(e) ? ` (film.mjs, line ${whereabouts(e)})` : ''}`);

/* ---------- reading the film ---------- */
/** Every line that was put on screen, so it can be checked against the story. */
const shown = [];
const noted = (kind, fn) => (c, t, text, from, to, o) => { if (scene) shown.push({ kind, scene: scene.id, text, from, to }); return fn(c, t, text, from, to, o); };
let scene = null;
const photo = async name => {
  const root = realpathSync(job.folder), path = realpathSync(join(root, name));
  if (!path.startsWith(root + sep) || !/\.(jpe?g|png|webp)$/i.test(path)) throw new Error(`${name} isn’t a picture in their folder`);
  return loadImage(readFileSync(path));
};
const kit = { ...draw, ...parts, ...words, createCanvas, Path2D, PathOp, photo, caption: noted('caption', words.caption), paper: noted('paper', words.paper), label: noted('label', words.label) };

async function open() {
  let film; try { film = await (await import(pathToFileURL(job.film).href)).default(kit); } catch (e) { explain(e, 'The film couldn’t be read'); }
  if (!film?.title || !Array.isArray(film.scenes) || !film.scenes.length) fail('film.mjs has to give back { title, scenes: [...] }.');
  const at = {}, names = new Set(); let t = 0;
  for (const [i, s] of film.scenes.entries()) {
    s.id ??= `scene${i + 1}`;
    if (names.has(s.id)) fail(`Two scenes are called ${s.id}.`); names.add(s.id);
    if (!(s.d >= .2 && s.d <= 30)) fail(`Scene ${s.id} needs d, its length in seconds, from 0.2 to 30.`);
    if (typeof s.draw !== 'function') fail(`Scene ${s.id} needs draw(c, t).`);
    s.at = at[s.id] = t; t += s.d;
  }
  if (t > LONGEST) fail(`It runs ${Math.round(t)} seconds. Keep it under ${LONGEST}.`);
  at.end = t; film.at = at; film.story = Math.round(t * FPS); film.frames = film.story + Math.round(words.ENDING * FPS);
  film.logo = await loadImage(readFileSync(fileURLToPath(new URL('./logo.webp', import.meta.url))));
  film.canvas = createCanvas(W, H); film.c = film.canvas.getContext('2d'); return film;
}
function paint(film, f) {
  const { c } = film; c.reset(); c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  if (f >= film.story) {
    if (!film.last) { paint(film, film.story - 1); film.last = createCanvas(W, H); film.last.getContext('2d').drawImage(film.canvas, 0, 0); c.reset(); }
    return words.ending(c, (f - film.story) / FPS, film.last, film.logo, job.page || 'cmem.ai/me', film.closing);
  }
  const t = f / FPS; scene = film.scenes.findLast(s => t >= s.at - 1e-6);
  try { c.save(); scene.draw(c, t - scene.at); c.restore(); for (const line of scene.say || []) kit.caption(c, t - scene.at, ...line); } catch (e) { explain(e, `Scene ${scene.id}, second ${(t - scene.at).toFixed(2)}`); }
  scene = null;
}
function music(film) {
  const a = studio(film.at.end + words.ENDING, { sampleRate: RATE });
  try { film.music?.(a, film.at); } catch (e) { explain(e, 'The music'); }
  a.ending(film.at.end); return a.done();
}

/* ---------- checking it ---------- */
const plain = s => words.plainWords(s).replace(/[“”"]/g, '').replace(/[’']/g, '’').replace(/\s+/g, ' ').trim().toLowerCase();
/** What to fix before anyone sees it, and what is worth another look. */
function check(film) {
  const problems = [], notes = [], story = plain(JSON.stringify(job.story ?? '').replace(/\\"/g, '"').replace(/\\n/g, ' '));
  const lines = [...new Map(shown.map(l => [JSON.stringify(l), l])).values()];
  for (const l of lines) {
    const n = words.plainWords(l.text).split(/\s+/).length, s = film.scenes.find(x => x.id === l.scene), up = Math.min(l.to, s.d) - l.from, need = .5 + n * .24;
    if (l.kind === 'paper' && job.story && !story.includes(plain(l.text))) problems.push(`“${words.plainWords(l.text)}” is on a card, so it has to be in the story word for word. Use the exact words, or say it as the narrator.`);
    if (up < need - .15) notes.push(`${l.scene}: “${words.plainWords(l.text)}” is up for ${up.toFixed(1)} seconds. ${n} words need about ${need.toFixed(1)}.`);
  }
  if (!lines.length) notes.push('No words come up on screen at all.');
  return { problems: [...new Set(problems)], notes };
}
const report = (film, { problems, notes }) => { if (notes.length) console.log(`Worth a look:\n${notes.map(n => `- ${n}`).join('\n')}`); if (problems.length) fail(`To fix:\n${problems.map(p => `- ${p}`).join('\n')}`); };

/* ---------- look ---------- */
if (verb === 'look') {
  const film = await open(), total = film.frames / FPS;
  // Asked for nothing: the start, middle and end of every scene, and the closing card.
  const times = job.times?.length ? job.times.flatMap(x => { const s = film.scenes.find(y => y.id === x); return s ? [.02, .2, .4, .6, .8, .98].map(k => s.at + s.d * k) : Number.isFinite(+x) ? [+x] : fail(`There’s no scene called ${x}. They are: ${film.scenes.map(y => y.id).join(', ')}.`); }) : [...film.scenes.flatMap(s => [.04, .5, .97].map(k => s.at + s.d * k)), film.at.end + 2];
  const w = job.width || (times.length > 24 ? 200 : times.length > 8 ? 270 : 400), h = Math.round(w * H / W), n = Math.min(times.length, Math.floor(2000 / (w + 6))), sheet = createCanvas((w + 6) * n, (h + 28) * Math.ceil(times.length / n)), g = sheet.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, sheet.width, sheet.height); g.fillStyle = '#111'; g.font = `500 15px ${words.MONO}`; g.imageSmoothingQuality = 'high';
  times.forEach((t, i) => { const f = Math.max(0, Math.min(film.frames - 1, Math.round(t * FPS))), x = i % n * (w + 6), y = Math.floor(i / n) * (h + 28); paint(film, f); g.drawImage(film.canvas, x, y + 24, w, h); g.fillText(`${film.scenes.findLast(s => t >= s.at - 1e-6 && f < film.story)?.id ?? 'ending'} ${t.toFixed(2)}`, x + 3, y + 17); });
  if (!job.times?.length) for (const s of film.scenes) for (let t = .1; t < s.d; t += .25) paint(film, Math.round((s.at + t) * FPS)); // meet every line, and every mistake
  writeFileSync(job.out, sheet.toBuffer('image/png'));
  console.log(`${film.title}: ${total.toFixed(1)} seconds with the ending. ${film.scenes.map(s => `${s.id} ${s.at.toFixed(1)}`).join(', ')}.\nPicture: ${job.out}`);
  report(film, check(film));
}

/* ---------- make ---------- */
const save = (path, chunks, desc) => { const list = chunks.map(c => ({ key: c.key, n: c.data.length })), head = Buffer.from(JSON.stringify({ list, desc: Buffer.from(desc).toString('base64') })), size = Buffer.alloc(4); size.writeUInt32LE(head.length); writeFileSync(path, Buffer.concat([size, head, ...chunks.map(c => c.data)])); };
const load = path => { const b = readFileSync(path), n = b.readUInt32LE(0), { list, desc } = JSON.parse(b.toString('utf8', 4, 4 + n)); let at = 4 + n; return { desc: Buffer.from(desc, 'base64'), chunks: list.map(c => ({ key: c.key, data: b.subarray(at, at += c.n) })) }; };
const bytes = d => d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
/** Collects what an encoder gives back. */
const collect = () => { const out = { chunks: [], desc: null, failed: null }; return { out, output: (c, m) => { const data = new Uint8Array(c.byteLength); c.copyTo(data); out.chunks.push({ data, key: c.type === 'key' }); if (m?.decoderConfig?.description) out.desc = bytes(m.decoderConfig.description).slice(); }, error: e => { out.failed = e; } }; };

/** The picture as video keeps it: brightness for every dot, color for every four, in HD's own numbers (BT.709). Left to the encoder it would be the old TV ones, and every color a little off. */
function yuv(rgba, out) {
  const cw = W / 2, u = W * H, v = u + cw * H / 2;
  for (let y = 0, i = 0, n = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) out[n++] = 16.5 + rgba[i] * .182586 + rgba[i + 1] * .614231 + rgba[i + 2] * .062007;
  for (let y = 0, n = 0; y < H; y += 2) for (let x = 0; x < W; x += 2, n++) {
    const a = (y * W + x) * 4, b = a + W * 4, r = rgba[a] + rgba[a + 4] + rgba[b] + rgba[b + 4], g = rgba[a + 1] + rgba[a + 5] + rgba[b + 1] + rgba[b + 5], l = rgba[a + 2] + rgba[a + 6] + rgba[b + 2] + rgba[b + 6];
    out[u + n] = 128.5 - r * .025161 - g * .084643 + l * .109804; out[v + n] = 128.5 + r * .109804 - g * .099734 - l * .010070;
  }
}
if (verb === 'part') {
  const film = await open(), { VideoEncoder, VideoFrame } = codecs(), { out, ...hear } = collect(), encoder = new VideoEncoder(hear), [from, to] = rest.map(Number), path = rest[2];
  encoder.configure({ codec: 'avc1.640028', width: W, height: H, bitrate: rateFor(film.frames / FPS), framerate: FPS, latencyMode: 'quality', avc: { format: 'avc' } });
  const dots = new Uint8Array(W * H * 1.5);
  for (let f = from; f < to; f++) {
    paint(film, f); if (out.failed) throw out.failed; yuv(film.c.getImageData(0, 0, W, H).data, dots);
    const picture = new VideoFrame(dots, { format: 'I420', codedWidth: W, codedHeight: H, timestamp: Math.round((f - from) * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
    encoder.encode(picture, { keyFrame: (f - from) % (FPS * 2) === 0 }); picture.close();
    while (encoder.encodeQueueSize > 3) await new Promise(r => setTimeout(r, 2));
    if ((f - from) % 15 === 14) console.log('drawn 15');
  }
  const { problems } = check(film); if (problems.length) fail(`To fix:\n${problems.map(p => `- ${p}`).join('\n')}`); // every picture has been drawn, so no card was too quick to be seen
  await encoder.flush(); if (out.failed) throw out.failed;
  save(path, out.chunks, out.desc); process.exit(0);
}
if (verb === 'make') {
  const film = await open(), started = Date.now();
  for (const s of film.scenes) for (let t = .1; t < s.d; t += .25) paint(film, Math.round((s.at + t) * FPS));
  report(film, check(film));
  const { left, right } = music(film), { AudioEncoder, AudioData } = codecs(), { out, ...hear } = collect(), encoder = new AudioEncoder(hear);
  encoder.configure({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 });
  for (let i = 0; i < left.length; i += 4800) { const n = Math.min(4800, left.length - i), data = new Float32Array(n * 2); data.set(left.subarray(i, i + n)); data.set(right.subarray(i, i + n), n); const piece = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i * 1e6 / RATE), data }); encoder.encode(piece); piece.close(); }
  await encoder.flush(); if (out.failed) throw out.failed;

  // One process a stretch. Each leaves room for whatever else the computer is doing.
  const many = Math.max(1, Math.min(6, availableParallelism() - 1, Math.floor(totalmem() / 2e9), Math.ceil(film.frames / 60))), tmp = mkdtempSync(join(tmpdir(), 'claude-mem-film-')), going = new Set(); let drawn = 0, told = 0;
  const cut = i => Math.round(film.frames * i / many);
  try {
    const paths = await Promise.all(Array.from({ length: many }, (_, i) => new Promise((yes, no) => {
      const path = join(tmp, `${i}.part`), child = spawn(process.execPath, ['--no-env-file', fileURLToPath(import.meta.url), 'part', given, String(cut(i)), String(cut(i + 1)), path], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); let said = '';
      going.add(child); child.stderr.on('data', d => { said += d; });
      child.stdout.on('data', d => { drawn += (String(d).match(/drawn/g) || []).length * 15; const k = Math.floor(drawn / film.frames * 10); if (k > told) { told = k; console.log(`Drawing it: ${Math.min(99, k * 10)}%`); } });
      child.on('error', no); child.on('exit', code => { going.delete(child); code === 0 ? yes(path) : no(new Error(said.trim().split('\n').slice(0, 6).join('\n') || 'Drawing stopped.')); });
    })));
    const pieces = paths.map(load), file = mp4({ desc: pieces[0].desc, chunks: pieces.flatMap(p => p.chunks), fps: FPS, w: W, h: H }, { desc: out.desc, chunks: out.chunks, rate: RATE });
    const half = `${job.out}.${process.pid}.part`; writeFileSync(half, Buffer.concat(file)); renameSync(half, job.out);
  } catch (e) { fail(e.message); } finally { for (const c of going) c.kill(); rmSync(tmp, { recursive: true, force: true }); }
  console.log(`Saved ${basename(job.out)}: ${(film.frames / FPS).toFixed(0)} seconds, drawn in ${Math.round((Date.now() - started) / 1000)}.`);
}
process.exit(0);

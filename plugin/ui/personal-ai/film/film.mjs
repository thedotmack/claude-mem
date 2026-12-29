// Turns a script into a film: works out who does what and when, then draws any moment of it.
import { W, H, FPS, clamp, lerp, ease, rnd, rect, poly, oval, tube, tuft, Painter } from './paint.mjs';
import { palette, mix } from './look.mjs';
import { PLACES, FLOOR, SHELF, quiet } from './places.mjs';
import { PROPS } from './props.mjs';
import { ANIMALS } from './animals.mjs';
import { M } from './moves.mjs';
import { readTime, bare } from './script.mjs';
import { aim } from './camera.mjs';
const px = (v) => 60 + v / 100 * 960, TOP = { sit: 440, stand: 330, walk: 330, loaf: 300 };
const tall = (q) => (q.animal ? 470 : q.part === 'can' ? 560 : PROPS[q.part].h);
const height = (a) => (a.animal ? TOP.sit : PROPS[a.part].h) * a.k;

/** Longer than this and a page would run out of room for its sound and its pictures. In seconds. */
export const LONGEST = 180;
export const tooLong = (film) => (film.d > LONGEST ? `The film runs ${Math.round(film.d / 60) || 1} minutes. Keep it under ${LONGEST / 60}, and it’s best under one.` : null);
/** Work out the timing of every scene. */
export function plan(film) {
  let T = 0; const beats = [], sounds = [], lively = film.pace !== 'gentle'; film.scenes.forEach((sc, si) => {
    sc.hits = []; sc.gentle = !lively; let say = lively ? .06 : .15; for (const w of sc.say) { w.t = w.at ?? say; w.d = readTime(w.text, lively); say = w.t + w.d; w.gap = Math.min(.09, (w.d * .5) / w.text.split(/\s+/).length); } const heard = (word) => { for (const w of sc.say) { const i = bare(w.text.replace(/\|/g, ' ')).split(' ').indexOf(bare(word)); if (i >= 0) return Math.max(0, w.t + i * w.gap - .04); } return 0; }, mine = [];
    const place = PLACES[sc.place], pair = sc.place === 'split', tips = (q) => q.acts.some((a) => ['topple', 'fall'].includes(a.m)), z = pair ? clamp(Math.min(...sc.parts.map((q) => 480 / tall(q))), .5, 2.6) : place.zoom, by = {}; if (pair) for (const q of sc.parts) if (q.x !== null && !q.of) { q.up += q.x < 50 ? SHELF / 11 : 0; q.x = tips(q) ? 27 : (q.x % 50) * 2; }
    sc.parts.forEach((q, i) => { const free = sc.parts.length === 1 ? 50 : 24 + 52 * i / (sc.parts.length - 1), dz = q.depth === 'near' ? 1.25 : q.depth === 'far' ? .72 : 1, k = z * q.size * dz; Object.assign(q, { k, i, base: { part: q.part, animal: q.animal, seed: i * 3 + si, zoom: z, x: q.from === 'left' ? -240 : q.from === 'right' ? 1320 : px(q.x ?? free), y: q.up / 100 * 1100, rot: 0, size: k, op: 1, face: q.face || 1, pose: 'sit', look: [0, 0], lid: .22, mouth: 'flat', hidden: q.hidden || 0, floor: q.depth === 'near' ? 74 : q.depth === 'far' ? -46 : 0, ...q.opt }, tl: [] }); by[q.id] = q; if (q.from) q.base.pose = 'stand'; if (q.part === 'clock' && !q.up) q.base.y = z > 1.5 ? 0 : 620; });
    for (const q of sc.parts) { if (q.part === 'squirrel') { const o = sc.parts.find((x) => x !== q && !x.of && x.i !== q.i); if (o && o.base.x > (q.from ? 300 : q.base.x)) q.base.tail = -1; } if (q.acts.some((a) => a.m === 'gap')) q.base.gap = 0; }
    for (const q of sc.parts) if (q.of) { const o = by[q.of]; if (q.x === null) q.base.x = o.base.x; if (q.rel === 'on') { q.base.y += o.base.y + topOf(o); q.base.floor = o.base.floor; q.z = 1; } if (q.rel === 'behind') { q.z = -1; if (q.animal) { q.base.pose = 'peek'; q.base.up = q.acts.some((a) => a.m === 'peek') ? 0 : 1; q.base.y = o.base.y + topOf(o, 1) - 22 * o.k; q.edge = o; } else q.base.floor -= 26; } if (q.rel === 'in' && !q.animal && o.part === 'can') { q.base.y = o.base.y + 6 * o.k; q.base.size = Math.min(q.k, o.k); q.z = 1; } else if (q.rel === 'in') { q.base.pose = 'dive'; q.base.y = o.base.y + topOf(o); q.z = 1; } }
    // walk through every part's moves in order
    const at = (x, q, t) => { if (x === undefined) return null; const n = parseFloat(x); if (!Number.isNaN(n)) return { x: px(n) }; const o = by[x]; if (o) { const s = state(o, t); return { x: s.x, y: s.y + topOf(o), s }; } return { left: { x: px(8) }, right: { x: px(92) }, middle: { x: 540 }, center: { x: 540 } }[x] || null; };
    const queue = sc.parts.map((q) => ({ q, t: 0, i: 0 })); // earliest first, so “push can” sees where the can is by then
    for (;;) { const c = queue.filter((c) => c.i < c.q.acts.length).sort((a, b) => a.t - b.t)[0]; if (!c) break; const a = c.q.acts[c.i++], m = M[a.m]; if (a.word) { c.t = Math.max(c.t, heard(a.word)); continue; } const s = state(c.q, c.t), to = at(a.args[0], c.q, c.t), n = parseFloat(a.args[0]), x = { a: a.args, s, n: Number.isNaN(n) ? undefined : n, to: to?.x, toY: to?.y };
      if (['walk', 'run', 'creep'].includes(a.m) && to?.s) x.to = to.x - Math.sign(to.x - s.x) * 210 * z; if (a.m === 'dive') x.top = to.y; if ((a.m === 'fly' || a.m === 'jump') && !to?.s) x.toY = a.args[1] !== undefined ? parseFloat(a.args[1]) / 100 * 1100 : 0; if (a.m === 'fly' && to?.s) x.toY = to.y + 20;
      if (to?.s) { const o = by[a.args[0]]; x.ow = o.animal ? 130 * to.s.size : PROPS[o.part].w * to.s.size; x.oh = o.animal ? 400 * to.s.size : PROPS[o.part].h * to.s.size; x.long = ['towels', 'paper', 'letter'].includes(o.part); }
      const own = typeof m.d === 'function' ? m.d(x) : m.d, d = a.d ?? own; c.q.tl.push({ t: c.t, d, m, x }); (typeof m.snd === 'function' ? m.snd(d, x) : m.snd || []).forEach(([u, n, v]) => !a.quiet && mine.push({ t: c.t + u * d, n, v: v * (c.q.base.hidden && a.m === 'wait' ? 0 : 1), x: clamp((s.x - 540) / 540, -1, 1) * .6 })); if (m.hit && !a.quiet) sc.hits.push({ t: c.t + m.hit * d, q: c.q, pow: m.pow ?? .7, kind: a.m }); if (a.m === 'fill' && x.n > (s.fill || 0) && x.n >= 2) for (let i = Math.ceil(s.fill || 0); i < x.n; i++) sc.hits.push({ t: c.t + (i + .95 - (s.fill || 0)) / (x.n - (s.fill || 0)) * d, q: c.q, pow: .42, kind: 'fill' });
      if (a.m === 'push') { const o = by[a.args[0]], q = Math.sign(x.to - s.x) || 1, over = a.args[1] === 'over', mm = M[over ? 'topple' : a.args[1] === 'away' ? 'move' : 'sway'], t0 = c.t + d * x.heave, dd = a.args[1] === 'away' ? .7 : mm.d; o.tl.push({ t: t0, d: dd, m: mm, x: { a: [q > 0 ? 'right' : 'left'], s: o.base, to: x.to + q * 200 } }); (Array.isArray(mm.snd) ? mm.snd : []).forEach(([u, n, v]) => mine.push({ t: t0 + u * dd, n, v, x: .2 * q })); if (mm.hit) sc.hits.push({ t: t0 + mm.hit * dd, q: o, hitter: c.q, pow: mm.pow ?? 1, kind: over ? 'fall' : 'sway' }); }
      if (a.m === 'eat' && a.args[0] && by[a.args[0]] && !x.long) { const o = by[a.args[0]]; o.tl.push({ t: c.t + d * .1, d: d * .8, m: { run(s, u) { s.size *= 1 - Math.floor(u * 3.01) / 3 * .999; } }, x: {} }); }
      c.t += d; }
    if (sc.again) { // the same thing again, already under way
      const h = sc.hit = sc.hits.findLast((x) => x.pow >= .7) || sc.hits[0] || (() => { const q = sc.parts.find((x) => x.tl.length) || sc.parts[0], e = q.tl.at(-1); return { t: (e?.t || 0) + .3, q, pow: 0 }; })(), from = Math.max(0, h.t - .42); sc.flip = sc.again % 2 && !sc.parts.some((q) => q.opt.text || q.opt.src); for (const q of sc.parts) for (const e of q.tl) e.t -= from; for (const x of sc.hits) x.t -= from; for (const x of mine) x.t -= from; sc.d ??= Math.max(1.0, say + .02); }
    for (const x of mine) if (x.t > -.05 && (!sc.d || x.t < sc.d)) sounds.push({ ...x, t: T + x.t });
    const busy = Math.max(0, ...sc.parts.flatMap((q) => q.tl.map((e) => e.t + e.d)));
    sc.d = sc.d ?? Math.max(busy + (lively ? .3 : .55), say + (lively ? .06 : .15), lively ? 1.2 : 1.6); for (let i = 0; i < sc.say.length; i++) sc.say[i].end = i + 1 < sc.say.length ? sc.say[i + 1].t : sc.d; for (const w of sc.say) sounds.push({ t: T + w.t, n: '', v: 0 }); for (const s of sc.sounds) sounds.push({ t: T + s.at, n: s.name, v: .8, x: 0 });
    { let last = 0; for (const c of sc.shots) { if (c.word) c.at = heard(c.word); else if (c.at === null || c.at === undefined) c.at = sc.say[c.after] ? sc.say[c.after].t : sc.say.length ? (sc.say.at(-1).t + sc.d) / 2 : sc.d / 2; c.at = last = Math.max(last, Math.min(c.at, sc.d - .3)); } }
    sc.t = T; if (sc.cut === 'brush') sounds.push({ t: T - .12, n: 'whoosh', v: .5, x: 0 }); beats.push(T); T += sc.d;
  });
  film.scenes.at(-1).last = film.title.length; film.scenes.forEach((s) => (s.air = PLACES[s.place].air)); film.end = T + 2.6; film.d = film.end; film.beats = beats; film.sounds = sounds.filter((s) => s.n).sort((a, b) => a.t - b.t); film.col = palette(film.colors, film.deep, film.pop); return film;
}
const topOf = (o, lid) => (o.animal ? 400 : o.part === 'can' && !lid ? 420 : PROPS[o.part].h) * o.k;
/** What a part looks like t seconds into its scene. */
export function state(q, t) { const s = { ...q.base, look: [...q.base.look] }; for (const e of [...q.tl].sort((a, b) => a.t - b.t)) { if (t < e.t) break; e.m.run(s, e.d ? clamp((t - e.t) / e.d) : 1, e.x); } return s; }

function drawPart(p, q, s, t) {
  if (s.hidden || s.op < .01) return; const st = { ...s, t: t + q.i * .7 }, sq = s.sq || 0; if (!p.sil) p.op = s.op;
  if (q.animal && !st.blink) { const b = (t * .9 + rnd(q.i + 3) * 3) % 3.1; if (b < .16) st.blink = Math.sin(b / .16 * Math.PI); }
  p.move(s.x, FLOOR + s.floor - s.y); if (s.rot) { const h = q.animal ? 0 : PROPS[q.part].w * s.size * .8, pivot = s.tipd && !s.air ? Math.sign(s.tipd) * h : 0, mid = pivot || q.animal ? 0 : -PROPS[q.part].h * s.size * .5; p.move(pivot, mid); p.turn(s.rot); p.move(-pivot, -mid); }
  if (q.part === 'squirrel' && s.moving) p.move(0, -Math.abs(Math.sin(s.walk)) * 46 * s.size);
  p.size(s.size * (1 - sq * .7) * (s.sx || 1) * (q.animal && ['walk', 'stand', 'push', 'leap', 'loaf', 'sleep'].includes(s.pose) ? s.face : 1), s.size * (1 + sq)); if (s.halo) p.glow(0, -PROPS[q.part]?.h * .5 || -200, 300, .6 * s.halo);
  if (q.animal) { p.lift = p.sil ? 0 : .16; ANIMALS[q.part](p, st); p.lift = 0; } else PROPS[q.part].draw(p, st); q.front = st.front; q.last = st;
}
const inside = (p, f) => { p.save(); f(); p.restore(); };

/** the dark at the top, for the words to sit on */
function shade(p, v) { const c = p.b, a = p.a, g = c.createLinearGradient(0, 0, 0, 700), n = p.c('night'), h = a.createLinearGradient(0, 0, 0, 700); g.addColorStop(0, `rgb(${Math.round(255 - 235 * v)},255,255)`); g.addColorStop(.55, `rgb(${Math.round(255 - 170 * v)},255,255)`); g.addColorStop(1, 'rgb(255,255,255)'); c.globalCompositeOperation = 'multiply'; c.fillStyle = g; c.fillRect(0, 0, W, 700); c.globalCompositeOperation = 'source-over'; h.addColorStop(0, n + 'b0'); h.addColorStop(1, n + '00'); a.globalAlpha = v; a.fillStyle = h; a.fillRect(0, 0, W, 700); a.globalAlpha = 1; }

export class Film {
  constructor(canvas, film, { width = 1080, photos = {} } = {}) { this.p = new Painter(canvas, width); this.film = film; for (const s of film.scenes) for (const q of s.parts) if (q.opt.src) q.base.image = photos[q.opt.src]; }
  draw(t) {
    const F = this.film, end = F.scenes[F.scenes.length - 1], T = end.t + end.d, i = Math.max(0, F.scenes.findLastIndex((s) => t >= s.t - 1e-6)), s = F.scenes[i], last = t >= T, lt = Math.min(t - s.t, s.d);
    const step = Math.floor(lt * 12 + 1e-4) / 12, cam = this.camera(s, lt); this.scene(s, step, lt, cam, last && !end.parts.some((q) => q.opt.src) ? clamp((t - T) / .5) * .8 : 0, s.cut === 'brush' && i > 0 ? Math.floor(lt * 24 + .01) / 24 / .42 : 1);
    const g = this.p.out; if (!s.gentle && !last) for (const h of s.hits) { const k = (lt - h.t) / .15; if (h.pow >= 1 && k >= 0 && k < 1) { g.globalAlpha = .62 * (1 - k); g.fillStyle = F.col.cream; g.fillRect(0, 0, W, H); g.globalAlpha = 1; } }
    if (last) this.ending(t - T); else this.words(s, lt); const f = i === 0 && t < .35 && s.gentle ? 1 - t / .35 : t > F.end - .5 ? clamp((t - F.end + .5) / .45) : s.cut === 'fade' && lt < .3 ? 1 - lt / .3 : 0; if (f > 0) { g.globalAlpha = f; g.fillStyle = F.col.night; g.fillRect(0, 0, W, H); g.globalAlpha = 1; }
  }
  camera(s, t) { return aim(s, t, state, PLACES[s.place].zoom); }
  /** what a landing throws up: dust along the floor, or short strokes flying out */
  puffs(p, s, t) {
    for (const h of s.hits) { const k = (t - h.t) / (h.pow >= .7 ? .6 : .3), a = state(h.q, h.t), y = FLOOR + a.floor - a.y; if (k < 0 || k >= 1 || h.kind === 'dive' || h.kind === 'sway') continue; const w = PROPS[h.q.part]?.w * a.size || 120, side = h.kind === 'fall' ? Math.sign(a.rot || 1) : 0, cx = a.x + side * (w + PROPS[h.q.part]?.h * a.size * .5 || 0);
      if (h.kind === 'fill') { for (let i = 0; i < 9; i++) { const g = Math.PI * (1 + i / 8), r = w * (1.15 + .5 * k), n = w * .34 * (1 - k); p.fill(tube([[a.x + Math.cos(g) * r, y - 30 + Math.sin(g) * r * .8], [a.x + Math.cos(g) * (r + n), y - 30 + Math.sin(g) * (r + n) * .8]], 11 * (1 - k) + 1, 3), 'cream', { raw: 1 }); } continue; }
      for (let i = 0; i < 9; i++) { const u = (i - 4) / 4, x = cx + u * w * (1.5 + k * 1.5) * (side ? 1.5 : 1), r = (22 + rnd(i + 4) * 22) * (.6 + k) * a.size; p.fill(tuft(x, y - 14 - Math.abs(Math.sin(i * 2.1)) * 60 * k, r, r * .8, 8, r * .22, i + 2), 'cream', { l: .86, op: .9 * (1 - k) ** 1.2 }); } }
  }
  scene(s, t, smooth, [cx, cy, z, lean, shot], fade, wipe) {
    const P = PLACES[s.place], F = this.film; s.parts.forEach((q) => (q.s = state(q, t))); const order = [...s.parts].sort((a, b) => (a.s.floor + (a.z || 0) * 1) - (b.s.floor + (b.z || 0) * 1));
    this.p.paint(s.colors ? palette(s.colors) : F.col, (p) => { p.side = s.side; p.clear = s.words !== 'low';
      const view = (k) => { const zz = 1 + (z - 1) * k; p.move(540, 960); p.size(zz); p.move(-540 - (cx - 540) * k, -960 - (cy - 900) * k); };
      const bigs = order.filter((q) => q.big); const wallShadow = bigs.length ? () => bigs.forEach((q) => p.shadow(.15, () => { p.move(q.s.x, 1096); p.size(1.32); p.move(-q.s.x, -FLOOR); drawPart(p, q, q.s, t); })) : null;
      p.save(); view(1); if (lean) p.each((c) => { c.translate(cx, cy + 60); c.rotate(lean); c.translate(-cx, -cy - 60); }); if (s.flip) { p.move(W, 0); p.size(-1, 1); } P.draw(p, { t: smooth, time: s.time, wallShadow }); { const c = s.shots[shot], who = c.on && s.parts.find((q) => q.id === c.on || q.part === c.on); if (s.again || (who?.animal && c.size !== 'wide' && c.size !== 'full')) p.dark(rect(-400, -900, 1900, 3300), .52); } // step the room back, so a face stands out
      for (const q of order) if (!q.only && !q.s.hidden && q.part !== 'clock') p.shadow(.1, () => { const y = FLOOR + q.s.floor - 6; p.each((c) => { c.translate(q.s.x, y); c.transform(1, 0, s.side * .95, .2, 0, 0); c.translate(-q.s.x, -y); }); drawPart(p, q, q.s, t); });
      for (const q of order) if (!q.only) { inside(p, () => { p.drag = .1; if (q.edge && q.s.pose === 'peek') { p.each((c) => { c.beginPath(); c.rect(-400, -600, 1900, 600 + FLOOR + q.edge.s.floor - topOf(q.edge, 1) - q.edge.s.y + 60); c.clip(); }); } drawPart(p, q, q.s, t); }); for (const o of order) if (o.edge === q && o.front && o.s.pose === 'peek') inside(p, () => { p.move(o.s.x, FLOOR + o.s.floor - o.s.y); p.size(o.s.size); o.front(p); }); }
      if (!fade) this.puffs(p, s, smooth); p.restore(); if (s.words === 'low') quiet(p, 1296); else if (s.say.length || s.when || fade >= 0) shade(p, s.say.length || s.when || !s.d ? 1 : .3); if (P.front && z < 1.5) inside(p, () => { view(1.25); P.front(p, { t }); }); if (wipe < 1) this.brush(p, wipe);
    }, { cam: [cx, cy, z], boil: 0, fade, grain: s.shots[shot].fit.z ** .55 });
  }
  // ---- words
  font(size, hand) { const g = this.p.out; g.font = hand ? `700 ${size}px Caveat, cursive` : `700 ${size}px Gabarito, "Trebuchet MS", sans-serif`; g.textBaseline = 'alphabetic'; g.textAlign = 'left'; }
  layout(text, size, max, hand) { const a = this.wrap(text, size, max, hand), n = a.lines.length; if (n < 2) return a; let lo = max * .4, hi = max; for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2, b = this.wrap(text, a.size, m, hand); if (b.lines.length <= n && b.size === a.size) hi = m; else lo = m; } return this.wrap(text, a.size, hi, hand); } // even lines, no lonely last word
  wrap(text, size, max, hand) { const g = this.p.out; for (;;) { this.font(size, hand); const sp = g.measureText(' ').width, lines = [], ws = []; let line = [], w = 0, hot = false; for (const tok of text.replace(/\|/g, ' | ').split(/\s+/).filter(Boolean)) { if (tok === '|') { lines.push([line, w - sp]); line = []; w = 0; continue; } let s = tok; const a = s.startsWith('*'); if (a) { hot = true; s = s.slice(1); } const m = /\*([.,:;!?”"]*)$/.exec(s), h = hot; if (m) { s = s.replace(/\*/, ''); } const l = g.measureText(s).width; if (w + l > max && line.length) { lines.push([line, w - sp]); line = []; w = 0; } line.push({ s, l, x: w, h }); w += l + sp; if (m) hot = false; } if (line.length) lines.push([line, w - sp]); if ((lines.length <= 3 && Math.max(...lines.map((l) => l[1])) <= max) || size < 44) return { lines, size }; size *= .92; } }
  /** How big, and where the first line sits. Few words are said louder. */
  lay(s, x) { const low = s.words === 'low', n = x.text.split(/\s+/).length, L = this.layout(x.quote ? `“${x.text}”` : x.text, (x.quote ? 1.14 : 1) * (low ? 98 : n < 3 ? 142 : n < 6 ? 120 : 106), 930, x.quote), lh = L.size * (x.quote ? .96 : 1.08), k = L.lines.length - 1; return { ...L, lh, y: low ? 1540 - k * lh * .36 : (s.when ? 330 : 296) + L.size * .4 + Math.max(0, 1 - k) * 34 }; }
  put(text, x, y, color) { const g = this.p.out; g.lineJoin = 'round'; g.lineWidth = 15; g.strokeStyle = this.film.col.night; g.strokeText(text, x, y); g.fillStyle = color; g.fillText(text, x, y); }
  words(s, t) {
    const g = this.p.out, c = this.film.col, w = s.say.findLast((x) => t >= x.t);
    if (s.when) { s.top ??= s.words === 'low' ? Math.min(1470, ...s.say.map((x) => { const L = this.lay(s, x); return L.y - L.size * .74 - 16; })) : 240; g.globalAlpha = ease(t / .3) * (1 - clamp((t - s.d + .1) / .1)); g.font = '600 60px Figtree, "Trebuchet MS", sans-serif'; g.textAlign = 'center'; this.put(s.when, 540, s.top - 12, mix(c.key, c.cream, .35)); g.globalAlpha = 1; }
    if (!w) return; const L = this.lay(s, w), out = 1 - clamp((t - w.end + .06) / .06); let n = 0;
    L.lines.forEach(([line, lw], i) => line.forEach((k) => { const u = clamp((t - w.t - n++ * w.gap) / .16); if (u <= 0) return; const e = 1 - (1 - u) ** 3, z = k.h && !s.gentle ? lerp(1.34, 1, e) : lerp(.9, 1, e); g.globalAlpha = Math.min(1, e * 1.4) * out; this.font(L.size, w.quote); g.save(); g.translate(540 - lw / 2 + k.x + k.l / 2, L.y + i * L.lh - L.size * .3); g.scale(z, z); this.put(k.s, -k.l / 2, L.size * .3, k.h ? c.key : c.cream); g.restore(); })); g.globalAlpha = 1;
  }
  ending(t) {
    const g = this.p.out, c = this.film.col, F = this.film, real = F.scenes.at(-1).parts.some((q) => q.opt.src), L = this.layout(F.title, real ? 112 : 124, 900), lh = L.size * 1.06, y0 = real ? 296 + L.size * .4 : 900 - (L.lines.length - 1) * lh / 2;
    let n = 0; L.lines.forEach(([line, lw], i) => line.forEach((k) => { const e = ease((t - .12 - n++ * .07) / .28); g.globalAlpha = e; this.font(L.size); g.textAlign = 'left'; this.put(k.s, 540 - lw / 2 + k.x, y0 + i * lh + (1 - e) * 24, c.cream); }));
    if (F.when && !real) { g.globalAlpha = ease((t - .6) / .4); g.font = '600 52px Figtree, "Trebuchet MS", sans-serif'; g.textAlign = 'center'; this.put(F.when, 540, y0 + L.lines.length * lh + 14, c.key); } g.globalAlpha = 1;
  }
  brush(p, u) { // six wide strokes sweep across and take the last picture with them
    p.drag = 1; for (let i = 0; i < 6; i++) { const k = u * 1.5 - i * .09, a = lerp(-300, 1500, ease(clamp(k * 1.7))), b = lerp(-300, 1500, ease(clamp(k * 1.7 - .75))), y = i * 330 - 60; if (a - b > 8) p.fill(poly([[b, y], [a, y - 70 + rnd(i) * 40], [a + 60, y + 170], [a - 30, y + 370], [b - 40, y + 400], [b + 50, y + 180]]), 'base', { l: .97, ang: .06 }); } }
}
export { FPS };

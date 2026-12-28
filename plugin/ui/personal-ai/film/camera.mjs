// The camera. It fits each shot to what's in it, so the thing the story is about is always big.
// A shot is wide (the whole place), full (everyone in it), close (one part) or face.
import { clamp, ease, lerp } from './paint.mjs';
import { FLOOR, L, R, T, B } from './places.mjs';
import { PROPS } from './props.mjs';
// how much room an animal takes, by pose: left, right, up, down from its feet; then its head: x, y, half width
const SPACE = { sit: [130, 190, 470, 0, 0, -330, 118], side: [215, 275, 390, 0, 152, -245, 118], rear: [255, 200, 560, 0, -20, -400, 118], loaf: [170, 235, 330, 0, 104, -180, 118], sleep: [170, 235, 230, 0, 104, -100, 118], peek: [120, 120, 280, 30, 0, -150, 118], dive: [150, 150, 205, 300, 0, -60, 130] };
const pose = (s) => s.pose === 'push' || s.pose === 'leap' ? (s.rear > .3 ? 'rear' : 'side') : SPACE[s.pose] ? s.pose : 'side';
/** the box a part fills, in the picture's own units */
export function boxOf(q, s) {
  const y = FLOOR + s.floor - s.y, k = s.size;
  if (q.animal) { const [a, b, u, d] = SPACE[pose(s)], f = pose(s) === 'sit' || pose(s) === 'dive' || pose(s) === 'peek' ? 1 : s.face, peek = s.pose === 'peek' ? 1 - (s.up ?? 1) : 0; return [s.x - (f > 0 ? a : b) * k, y - u * k * (1 - peek * .8), s.x + (f > 0 ? b : a) * k, y + d * k]; }
  const w = PROPS[q.part].w * k, h = (q.part === 'can' ? s.clear || s.new ? 570 : 510 : PROPS[q.part].h) * k, r = Math.abs(s.rot % (Math.PI * 2)); if (r > .9 && r < 2.3) { const d = Math.sign(s.rot); return d > 0 ? [s.x, y - 2 * w, s.x + w + h, y] : [s.x - w - h, y - 2 * w, s.x, y]; } return [s.x - w, y - h, s.x + w, y];
}
const headOf = (q, s) => { const [, , , , hx, hy, hw] = SPACE[pose(s)], y = FLOOR + s.floor - s.y, k = s.size; return [s.x + hx * k * (['side', 'rear', 'loaf', 'sleep'].includes(pose(s)) ? s.face : 1), y + (hy + (s.pose === 'peek' ? 120 * (1 - (s.up ?? 1)) : 0)) * k, hw * k]; };
const join = (a, b) => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b);
const mid = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

/** where the words sit decides where the picture may be */
export const room = (sc) => (sc.words === 'low' ? [230, 1170] : sc.say.length || sc.when || sc.last ? [300 + 118 * Math.max(sc.when ? 2 : 1, ...sc.say.map((x) => Math.ceil(x.text.length / 17)), sc.last ? Math.ceil(sc.last / 16) : 0) + 40, 1690] : [360, 1690]);

/** The shot at t: [x, y, zoom, lean]. state(q, t) says what a part looks like then. */
export function aim(sc, t, state, big) {
  const i = Math.max(0, sc.shots.findLastIndex((c) => t >= c.at - 1e-6)), c = sc.shots[i], end = sc.shots[i + 1]?.at ?? sc.d, [top, bot] = room(sc), len = Math.max(.1, end - c.at), dt = t - c.at;
  const q = c.on && (sc.parts.find((x) => x.id === c.on) || sc.parts.find((x) => x.part === c.on)) || (sc.parts.length === 1 && sc.parts[0]);
  if (!c.fit) { // worked out once for each shot, so it never jumps
    const ts = [0, .2, .4, .6, .8, 1].map((u) => c.at + len * u * .98), seen = (p, s) => !s.hidden && s.op > .1 && s.x > -60 && s.x < 1140 && s.y < 1000;
    let b = null, z; if (sc.again) { const h = sc.hit, w = h.hitter || h.q, s = state(w, h.t - .05), s2 = state(h.q, h.t - .25); b = join(boxOf(w, s), boxOf(h.q, s2)); z = Math.min(980 / (b[2] - b[0]), (bot - top) / (b[3] - b[1])) * (h.hitter || w.animal ? [1.08, 1.36, 1.7] : [.8, .94, 1.08])[Math.min(2, sc.again - 1)]; const m = mid(b); c.fit = { z, fix: [m[0], lerp(m[1], b[3], .1)] }; }
    else if (sc.place === 'split' && !(q && c.size !== 'full' && c.size !== 'wide' && c.on)) c.fit = { z: Math.min(1, (bot - top) / 1150), fix: null, floor: 1 };
    else if (c.size === 'wide') c.fit = { z: big > 1.5 ? .86 : 1, fix: null, floor: 1 };
    else if ((c.size === 'close' || c.size === 'face') && q) { let w = 1, h = 1, r = 0; for (const u of ts) { const s = state(q, u); if (s.hidden) continue; const o = boxOf(q, s); w = Math.max(w, o[2] - o[0]); h = Math.max(h, o[3] - o[1]); if (q.animal) r = Math.max(r, headOf(q, s)[2]); } z = c.size === 'face' && r ? 400 / r : Math.min(980 / w, (bot - top) * .98 / h) * (c.size === 'face' ? 1.4 : 1); c.fit = { z: Math.min(z, 5), on: q, head: c.size === 'face' && q.animal }; }
    else { for (const p of sc.parts) for (const u of p.from ? ts.slice(3) : p.acts.some((a) => a.m === 'leave') ? ts.slice(0, 3) : ts) { const s = state(p, u); if (seen(p, s) && !p.only) b = join(b, boxOf(p, s)); } if (!b) b = [200, 700, 880, FLOOR]; b = [Math.max(b[0], -40), b[1], Math.min(b[2], 1120), Math.max(b[3], FLOOR - 60)]; z = clamp(Math.min(960 / (b[2] - b[0]), (bot - top - 90) / (b[3] - b[1])), .95, 2.6); c.fit = { z, fix: [mid(b)[0], 0], floor: 1 }; }
  }
  const f = c.fit, creep = c.move === 'still' ? 1 : c.move === 'out' ? 1 + .035 * Math.max(0, 3 - dt) : 1 + .035 * Math.min(dt, 5); let z = f.z * creep, x, y;
  if (f.on) { let sx = 0, sy = 0; for (const k of [-.24, -.12, 0, .12, .24]) { const s = state(f.on, clamp(t + k, c.at, end - .01)), m = f.head ? headOf(f.on, s) : mid(boxOf(f.on, s)); sx += m[0] / 5; sy += m[1] / 5; } x = sx; y = sy + ((960 - (f.head ? lerp(top, bot, .5) : (top + bot) / 2)) / z); }
  else if (f.floor) { x = f.fix ? f.fix[0] : 540; y = FLOOR + 14 - (bot - 90 - 960) / z; } else { x = f.fix[0]; y = f.fix[1] + (960 - (top + bot) / 2) / z; }
  const u = ease(dt / len); if (c.move === 'left') x += lerp(40, -40, u) / z; if (c.move === 'right') x += lerp(-40, 40, u) / z; if (c.move === 'up') y += lerp(60, -60, u) / z; if (c.move === 'down') y += lerp(-60, 60, u) / z;
  let lean = c.lean ? -.055 : 0;
  for (const h of sc.hits) { const n = Math.floor((t - h.t) * 24 + .01); if (n >= 0 && n < 9) { const a = (1 - n / 9) ** 1.4 * 30 * h.pow * (sc.gentle ? .3 : 1) / z; x += (n % 2 ? -1 : 1) * a * .45; y += (n % 2 ? 1 : -1) * a; z *= 1 + .035 * h.pow * (1 - n / 9); } }
  x = 540 / z * 2 > R - L ? 540 : clamp(x, L + 540 / z, R - 540 / z); y = clamp(y, T + 960 / z, B - 960 / z); if (sc.flip) x = 1080 - x;
  return [x, y - 60, z, lean, i];
}

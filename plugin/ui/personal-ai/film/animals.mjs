// Animals. Each is drawn from its feet up: (0,0) is the floor under it.
// pose: sit, walk, stand, push, peek, loaf, sleep, dive, leap
import { poly, blob, oval, rect, tube, tuft, lerp, rnd, along } from './paint.mjs';
import { mix } from './look.mjs';

const COATS = {
  orange: ['#e58a35', '#a9501c', '#fff0d6', 1], cream: ['#ffbf62', '#c8752a', '#fff1d8', .5], gray: ['#8b93a6', '#4d5468', '#eef0f4', 1],
  black: ['#2b2a38', '#17161f', '#3b3a4c', 0], white: ['#f4ead9', '#cdbfa9', '#fffaf0', 0], brown: ['#8a5a35', '#4d2c17', '#ecd7b8', 1], red: ['#ff5b3a', '#b8301f', '#ffe3cf', 0],
};
const EYE = { cat: '#ffe07a', dog: '#fff3dc', squirrel: '#fff3dc' };

function furlines(p, pts, col, len, ang, seed = 1, w = 5, l = 'form') { // short strokes that follow the fur
  pts.forEach(([x, y], i) => { const a = ang + (rnd(seed + i) - .5) * .7, l = len * (.6 + rnd(seed * 2 + i) * .7); p.fill(tube([[x, y], [x + Math.cos(a) * l * .5, y + Math.sin(a) * l * .5 + 1], [x + Math.cos(a) * l, y + Math.sin(a) * l]], (t) => w * (1 - t) + .6, 4), col, { l, hi: .8, lo: .3, ang: a }); });
}
function eyes(p, kind, s, gap, y, size) {
  const { look = [0, 0], lid = .25, brow = 0, wide = 0, happy = 0 } = s, bl = s.blink || 0;
  for (const q of [-1, 1]) {
    const x = q * gap, r = size * (1 + wide * .22);
    if (happy > .5 || bl > .92) { if (bl > .92 && happy <= .5) { p.fill(tube([[x - r, y], [x, y + r * .5], [x + r, y]], r * .26, 6), 'night', { l: .05 }); continue; } p.fill(tube([[x - r, y + r * .25], [x, y - r * .55], [x + r, y + r * .25]], r * .34, 6), 'night', { l: .05 }); continue; }
    const e = oval(x, y, r, r * 1.02);
    p.fill(oval(x, y - r * .04, r * 1.13, r * 1.14), 'night', { l: .05 });
    p.clip(e, () => {
      p.fill(e, EYE[kind], { l: .86 });
      const pw = kind === 'cat' ? lerp(.36, .74, wide || .35) : .68;
      p.fill(oval(x + look[0] * r * .42, y + look[1] * r * .36, r * pw, r * (kind === 'cat' ? .86 : .7)), '#120c1c', { l: .04 });
      p.fill(oval(x + look[0] * r * .42 - r * .2, y + look[1] * r * .3 - r * .3, r * .17, r * .2), 'cream', { l: 1 });
      const cut = Math.max(bl, lid); if (cut > .02) p.fill(rect(x - r * 1.4, y - r * 1.6, r * 2.8, r * (.5 + 2.1 * cut)), s.C[0], { l: .42 });
      if (cut > .02) p.fill(rect(x - r * 1.4, y - r * 1.18 + r * 2.1 * cut, r * 2.8, r * .2), 'night', { l: .05 });
    });
    if (brow) p.fill(tube([[x - q * r * 1.3, y - r * (1.35 - brow * .55)], [x + q * r * 1.2, y - r * (1.5 + brow * .4)]], r * .3, 3), s.C[1], { l: .12 });
  }
}
function mouth(p, m, y, s, open = 0) {
  const o = { l: .06 };
  if (m === 'open' || open > .05) { const k = m === 'open' ? 1 : open; p.fill(blob([[-s * .55, y], [0, y - s * .1], [s * .55, y], [s * .34, y + s * .95 * k], [0, y + s * 1.12 * k], [-s * .34, y + s * .95 * k]]), '#6e1f2c', { l: .3 }); p.fill(oval(0, y + s * .8 * k, s * .26, s * .22 * k), '#ee7d78', { l: .66 }); return; }
  const c = m === 'smug' ? [[-s * 1.1, y - s * .32], [-s * .5, y + s * .3], [0, y], [s * .5, y + s * .3], [s * 1.1, y - s * .32]] : m === 'sad' ? [[-s * .7, y + s * .5], [0, y + s * .1], [s * .7, y + s * .5]] : [[-s * .66, y + s * .1], [-s * .32, y + s * .3], [0, y], [s * .32, y + s * .3], [s * .66, y + s * .1]];
  p.fill(tube(c, s * .17, 6), 'night', o);
}

// ---------- cat
function catHead(p, s) {
  if (p.sil && s.profile) { p.fill(blob([[-78, 40], [-84, -30], [-58, -74], [-10, -88], [44, -78], [76, -40], [112, -6], [116, 14], [98, 34], [60, 44], [40, 78], [-30, 84]], .8), 'night'); p.fill(poly([[-62, -58], [-52, -150], [2, -80]]), 'night'); p.fill(poly([[-8, -80], [26, -146], [52, -66]]), 'night'); return; }
  const [f, d, c, st] = s.C, lion = s.lion, L = s.look || [0, 0];
  p.save(); p.turn(s.tilt || 0);
  if (lion) p.fill(tuft(0, 16, 124, 118, 17, 19, 5), mix(f, d, .55), { hi: .8, lo: .2, ang: 1.2 });
  const er = (s.ears || 0) * 26;
  for (const q of [-1, 1]) {
    p.fill(blob([[q * 26, -66], [q * (66 + er), -142 + er * .9], [q * 78 + q * er * .5, -128 + er * .9], [q * 96, -30]], .5), f, { hi: .84, lo: .2, ang: 1.3 });
    p.fill(blob([[q * 42, -70], [q * (68 + er), -122 + er * .9], [q * 82, -48]], .4), '#e58c7c', { hi: .7, lo: .2, ang: 1.3 });
    furlines(p, [[q * 46, -62], [q * 56, -62], [q * 66, -56]], c, 34, -1.57 + q * .2, q + 3, 7);
  }
  // cheeks, then the face
  p.fill(blob([[0, -92], [58, -82], [96, -34], [112, 14], [98, 40], [104, 56], [76, 66], [40, 88], [0, 94], [-40, 88], [-76, 66], [-104, 56], [-98, 40], [-112, 14], [-96, -34], [-58, -82]], .9), f, { l: 'ball', hi: .9, lo: .14, ang: 1.1 });
  p.save(); p.move(L[0] * 12, L[1] * 8);
  p.fill(blob([[0, -8], [22, 12], [58, 26], [62, 54], [34, 78], [0, 84], [-34, 78], [-62, 54], [-58, 26], [-22, 12]], .9), c, { l: 'ball', hi: .96, lo: .34, ang: .3 });
  if (st) for (const q of [-1, 1]) {
    p.fill(tube([[q * 12, -86], [q * 15, -66], [q * 11, -46]], (t) => 13 * Math.sin(Math.PI * (t * .8 + .15)), 6), d, { hi: .5, lo: .1, op: .9 });
    p.fill(tube([[q * 38, -80], [q * 40, -64], [q * 34, -48]], (t) => 11 * Math.sin(Math.PI * (t * .8 + .15)), 6), d, { hi: .5, lo: .1, op: .9 });
    p.fill(tube([[q * 104, 8], [q * 84, 4], [q * 68, 10]], (t) => 11 * (1 - t) + 1, 6), d, { hi: .5, lo: .1, op: .9 });
    p.fill(tube([[q * 102, 34], [q * 86, 28], [q * 72, 34]], (t) => 10 * (1 - t) + 1, 6), d, { hi: .5, lo: .1, op: .9 });
  }
  if (st) p.fill(tube([[0, -92], [1, -70], [0, -56]], (t) => 14 * Math.sin(Math.PI * (t * .8 + .15)), 6), d, { hi: .5, lo: .1, op: .9 });
  eyes(p, 'cat', s, 44, -10, 23);
  p.fill(blob([[-14, 24], [0, 21], [14, 24], [5, 36], [0, 39], [-5, 36]], .8), '#d9675f', { hi: .8, lo: .3 });
  if (s.mouth !== 'open') p.fill(tube([[0, 38], [0, 48]], 4, 3), 'night', { l: .06 });
  mouth(p, s.mouth || 'flat', 48, 26, s.talk || 0);
  for (const q of [-1, 1]) for (const i of [-1, 0, 1]) p.fill(tube([[q * 52, 40 + i * 9], [q * 100, 34 + i * 17], [q * 142, 40 + i * 26 - L[0] * q * 6]], (t) => 3.4 * (1 - t) + .8, 6), 'cream', { l: .84 });
  if (s.strip) { const n = 40 + 170 * s.strip, w = Math.sin(s.t * 13) * 5; p.fill(blob([[-24, 50], [24, 50], [28 + w, 50 + n * .5], [20 + w * 2, 50 + n], [-26 + w * 2, 44 + n], [-22 + w, 50 + n * .5]], .5), 'cream', { hi: 1, lo: .5, ink: 3 }); for (let y = 92; y < 40 + n; y += 44) p.line(poly([[-22 + w * .6, y], [24 + w * .6, y + 3]]), 'base', 3, { l: .4, op: .7 }); }
  if (s.crumbs) for (let i = 0; i < 9; i++) { const u = (s.t * 1.1 + i * .29) % 1, x = Math.sin(i * 4) * 40 + (i % 3 - 1) * 90 * u, y = 60 + 40 * u + 260 * u * u; p.fill(rect(x, y, 13 - 5 * u, 11 - 4 * u, 2), s.strip ? 'cream' : '#d9a05a', { l: .9, op: 1 - u * .7 }); }
  if (s.holds) s.holds(p);
  p.restore(); p.restore();
}
const stripe = (p, pts, w, d) => p.fill(tube(pts, (t) => w * Math.sin(Math.PI * (t * .86 + .07)), 6), d, { hi: .52, lo: .06, ang: 1.2, op: .92 });
function paw(p, x, y, r, c) { p.fill(blob([[x - r, y], [x - r * .9, y - r * .7], [x, y - r], [x + r * .95, y - r * .65], [x + r * 1.05, y]], .8), c, { hi: .92, lo: .26 }); for (const i of [-.3, .3]) p.fill(tube([[x + i * r, y - r * .42], [x + i * r * 1.05, y - 2]], 3, 3), 'deep', { l: .1 }); }
function catTail(p, pts, s) {
  const [f, d, , st] = s.C;
  const w = s.lion ? (t) => lerp(34, 20, t) : (t) => lerp(42, 34, t) * (t > .92 ? 1 - (t - .92) * 5 : 1);
  p.fill(tube(pts, w, 9), f, { hi: .84, lo: .14, ang: 0 });
  if (st && !s.lion) { const q = along(pts, 9); for (let i = 5; i < q.length - 2; i += 5) { const a = Math.atan2(q[i + 1][1] - q[i - 1][1], q[i + 1][0] - q[i - 1][0]) + Math.PI / 2, r = w(i / q.length) * .5; p.fill(tube([[q[i][0] - Math.cos(a) * r, q[i][1] - Math.sin(a) * r], [q[i][0] + 3, q[i][1]], [q[i][0] + Math.cos(a) * r, q[i][1] + Math.sin(a) * r]], 13, 3), d, { hi: .5, lo: .06, op: .9 }); } }
  if (s.lion) { const e = pts[pts.length - 1]; p.fill(tuft(e[0], e[1], 40, 44, 12, 12, 3), mix(f, d, .35), { l: 'ball', hi: .84, lo: .14, ang: 1 }); }
}
function catSit(p, s) {
  const [f, d, c, st] = s.C, b = Math.sin(s.t * 2.6) * 3, a = Math.sin(s.t * 1.9 + s.seed);
  catTail(p, [[58, -34], [122, -20], [170, -52 - a * 8], [178 + a * 12, -124 - a * 12], [150 + a * 22, -164]], s);
  p.fill(blob([[0, -250], [56, -226 - b], [84, -150], [112, -72], [100, -8], [40, 0], [-40, 0], [-100, -8], [-112, -72], [-84, -150], [-56, -226 - b]], .9), f, { hi: .84, lo: .08, ang: 1.45 });
  if (st > .6) for (const q of [-1, 1]) for (const [y, x0, x1] of [[-168, 86, 44], [-124, 100, 50], [-80, 112, 62], [-40, 110, 70]]) stripe(p, [[q * x0, y], [q * (x0 + x1) / 2, y + 12], [q * x1, y + 30]], 19, d);
  p.fill(blob([[0, -226], [36, -188], [40, -118], [0, -60], [-40, -118], [-36, -188]], .9), c, { hi: .9, lo: .22, ang: 1.5 });
  furlines(p, [[-18, -196], [2, -190], [20, -196], [-10, -164], [12, -160], [0, -134]], c, 40, 1.57, 4, 11);
  for (const q of [-1, 1]) { p.fill(tube([[q * 34, -150], [q * 40, -80], [q * 38, -14]], (t) => lerp(46, 40, t), 6), f, { l: 'tube', hi: .84, lo: .12, ang: 1.5 }); if (st > .6) for (const y of [-100, -66]) stripe(p, [[q * 38 - 20, y], [q * 38, y + 5], [q * 38 + 20, y]], 11, d); paw(p, q * 40, 0, 31, c); }
  p.at(s.lean ? s.lean * 30 : 0, -318 - b, () => catHead(p, s));
}
function catSide(p, s) { // faces right
  const [f, d, c, st] = s.C, push = s.pose === 'push' ? 1 : 0, leap = push ? 0 : s.leap || 0, low = push ? 0 : s.low || 0, w = s.walk || 0, mv = s.moving || 0, bob = Math.abs(Math.sin(w)) * 7 * mv, lift = push * (s.rear != null ? s.rear * .92 : .46) + leap * -.25, cy = -146 - bob + low * 44; if (s.wig) p.move(Math.sin(s.t * 34) * 5, 0); if (s.trem) p.move(Math.sin(s.t * 70) * 3, 0);
  const R = (x, y) => { const a = -lift, X = x + 100, Y = y; return [-100 + X * Math.cos(a) - Y * Math.sin(a), cy + X * Math.sin(a) + Y * Math.cos(a)]; };
  const sw = Math.sin(s.t * 3 + s.seed) * 14;
  catTail(p, s.flat ? [R(-104, -10), R(-170, 10), R(-240, 6 + sw)] : [R(-104, -14), R(-168, -40), R(-196 + sw, -118), R(-168 + sw * 1.6, -190), R(-130 + sw * 1.8, -204)], s);
  const leg = (x, ph, back, far) => {
    const col = far ? mix(f, d, .55) : f, o = { l: 'form', hi: far ? .34 : .74, lo: far ? .04 : .16, ang: 1.4 };
    if (!back && (push || leap)) { const a = R(x, 20), r = s.reach || 0, e = [a[0] + 74 + r * 46, a[1] - 34 - (far ? 16 : 0) + leap * 26]; p.fill(tube([a, [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2 + 12], e], (t) => lerp(48, 34, t), 6), col, o); p.fill(oval(e[0] + 8, e[1], 24, 19), c, { l: 'ball', hi: far ? .5 : .94, lo: .2 }); return; }
    if (back && leap) { const a = R(x, 14), e = R(x - 96, 62 + (far ? 12 : 0)); p.fill(tube([a, R(x - 40, 60), e], (t) => lerp(60, 32, t), 6), col, o); p.fill(oval(e[0], e[1], 22, 17), c, { hi: .8, lo: .2 }); return; }
    const u = Math.sin(w + ph) * mv, up = Math.max(0, Math.cos(w + ph)) * 26 * mv, a = R(x, 24), kx = a[0] + u * 12 + (back ? -14 : 8), fx = a[0] + u * 46;
    p.fill(tube([a, [kx, (a[1] - up) * .52], [fx, -16 - up]], (t) => lerp(back ? 92 : 66, 40, Math.sqrt(t)), 7), col, o);
    p.fill(blob([[fx - 22, -up], [fx - 20, -22 - up], [fx + 6, -28 - up], [fx + 36, -16 - up], [fx + 38, -up]], .8), c, { hi: far ? .4 : .94, lo: .2 });
  };
  leg(92, 3.4, 0, 1); leg(-78, .3, 1, 1); if (!(push || leap)) leg(80, 0, 0, 0); leg(-88, 3.6, 1, 0);
  p.fill(blob([R(-136, -8), R(-104, -70), R(-10, -72), R(72, -88), R(132, -62), R(140, 18), R(88, 68), R(0, 58), R(-76, 68), R(-130, 40)], .95), f, { hi: .88, lo: .08, ang: .1 });
  if (st > .6) for (const x of [-72, -30, 12, 54]) stripe(p, [R(x, -74), R(x + 10, -30), R(x - 2, 18)], 23, d);
  p.fill(blob([R(-40, 52), R(30, 48), R(84, 58), R(20, 66)], .9), c, { l: .26 });
  if (push || leap) leg(84, 0, 0, 0); else p.fill(blob([R(58, -30), R(98, -34), R(120, 10), R(100, 54), R(62, 52)], .9), f, { hi: .7, lo: .4, ang: 1.3, op: .75 });
  p.fill(blob([R(-126, -30), R(-84, -46), R(-48, -6), R(-56, 48), R(-96, 66), R(-128, 34)], .95), f, { hi: .74, lo: .26, ang: 1.1, op: .5 }); if (st > .6) stripe(p, [R(-122, -8), R(-92, 2), R(-62, 22)], 18, d);
  if (s.lion) p.at(...R(112, -40), () => p.fill(tuft(0, 0, 60, 84, 15, 13, 9), mix(f, d, .25), { hi: .82, lo: .24, ang: 1.3 }));
  const h = R(152 + low * 16, -92 + low * 34 + (push ? (s.rear || 0) * 26 : 0)); p.at(h[0], h[1], () => catHead(p, { ...s, profile: 1 }), 0, .94);
}
function catPeek(p, s) { // only what shows over the edge of something: put it behind that thing
  const [f, , c] = s.C, u = s.up ?? 1; p.at(0, 120 * (1 - u), () => { p.fill(blob([[0, -110], [84, -80], [104, 60], [-104, 60], [-84, -80]]), f, { hi: .7, lo: .1 }); p.at(0, -140, () => catHead(p, s)); });
  s.front = (q) => { for (const k of [-1, 1]) q.fill(blob([[k * 58 - 27, -10], [k * 58 - 24, -32], [k * 58, -40], [k * 58 + 24, -32], [k * 58 + 27, -10], [k * 58, 12]], .9), c, { hi: .95, lo: .25, op: u > .4 ? 1 : 0 }); };
}
function catLoaf(p, s) {
  const [f, d, c, st] = s.C, b = Math.sin(s.t * 1.8) * 3;
  p.fill(blob([[-150, -10], [-168, -66], [-120, -128 - b], [-20, -138 - b], [80, -128], [150, -70], [140, -8], [0, 2]], .95), f, { hi: .88, lo: .1, ang: .3 });
  if (st > .6) for (const x of [-110, -64, -18, 28]) stripe(p, [[x, -128 - b], [x + 12, -86], [x + 2, -44]], 22, d);
  catTail(p, [[-120, -30], [-60, -10], [20, -20], [70, -26]], s);
  p.fill(blob([[60, -110], [130, -96], [148, -40], [110, -8], [64, -30]], .9), c, { hi: .92, lo: .2, ang: 1.4 });
  for (const x of [96, 142]) paw(p, x, 0, 30, c);
  p.at(104, s.pose === 'sleep' ? -96 : -178 - b, () => catHead(p, s.pose === 'sleep' ? { ...s, blink: 1, tilt: .24 } : s));
}
function catDive(p, s) { // head down inside something: rump, back feet and tail over the rim
  const [f, d, c, st] = s.C, a = Math.sin(s.t * 2.6) , w = Math.sin(s.t * 5.2) * 5;
  p.fill(blob([[w, -196], [78 + w, -176], [116, -96], [112, 10], [60, 60], [-60, 60], [-112, 10], [-116, -96], [-78 + w, -176]], .95), f, { hi: .9, lo: .1, ang: 1.4 });
  if (st > .6) for (const q of [-1, 1]) for (const y of [-140, -92, -44]) stripe(p, [[q * 104, y], [q * 70, y - 14], [q * 34, y - 12]], 20, d);
  p.fill(blob([[w, -172], [24, -110], [22, -50], [0, -20], [-22, -50], [-24, -110]], .9), mix(f, d, .35), { hi: .6, lo: .1, ang: 1.4 });
  for (const q of [-1, 1]) { p.fill(blob([[q * 62, -60], [q * 122, -48], [q * 138, 20], [q * 124, 82], [q * 78, 86], [q * 56, 30]], .95), f, { hi: .88, lo: .14, ang: 1.4 }); p.fill(oval(q * 98, 86, 35, 29), c, { l: 'ball', hi: .95, lo: .26 }); for (const i of [-10, 10]) p.fill(tube([[q * 98 + i, 92], [q * 98 + i, 110]], 3.4, 3), 'deep', { l: .1 }); }
  catTail(p, [[w, -110], [w + a * 6, -30], [a * 26, 70], [a * 58, 170], [a * 100, 262]], s);
}
function cat(p, s) { s.C = COATS[s.coat] || COATS.orange; s.lion = s.cut === 'lion'; ({ walk: catSide, stand: catSide, push: catSide, leap: catSide, peek: catPeek, loaf: catLoaf, sleep: catLoaf, dive: catDive }[s.pose] || catSit)(p, s); }

// ---------- dog
function dogHead(p, s) {
  const [f, d, c] = s.C, L = s.look || [0, 0];
  p.save(); p.turn(s.tilt || 0);
  p.fill(blob([[0, -94], [56, -86], [84, -40], [84, 14], [60, 60], [0, 82], [-60, 60], [-84, 14], [-84, -40], [-56, -86]], .95), f, { l: 'ball', hi: .9, lo: .14, ang: 1.2 });
  p.fill(blob([[-8, -92], [10, -92], [16, -30], [0, 0], [-16, -30]], .8), c, { hi: .9, lo: .4 });
  p.save(); p.move(L[0] * 12, L[1] * 8);
  p.fill(blob([[0, 2], [40, 12], [58, 44], [40, 80], [0, 92], [-40, 80], [-58, 44], [-40, 12]], .95), c, { l: 'ball', hi: .96, lo: .34 });
  eyes(p, 'dog', { ...s, lid: Math.max(0, (s.lid ?? .22) - .16) }, 40, -16, 17);
  p.fill(blob([[-22, 20], [0, 14], [22, 20], [12, 38], [0, 43], [-12, 38]], .9), '#1d1620', { l: 'ball', hi: .7, lo: .04 });
  p.fill(tube([[0, 42], [0, 56]], 5, 3), 'night', { l: .06 }); mouth(p, s.mouth || 'smug', 56, 26, s.talk || 0);
  p.restore();
  const e = (s.ears || 0) * 24, sw = Math.sin(s.t * 6) * (s.moving ? 8 : 1.5);
  for (const q of [-1, 1]) p.fill(blob([[q * 50, -88], [q * 92, -80 - e], [q * (118 + e), -16 + sw - e], [q * 106, 44 + sw - e * 2], [q * 84, 48 + sw - e * 2], [q * 74, -20]], .9), d, { hi: .72, lo: .1, ang: 1.4 });
  p.restore();
}
function dog(p, s) {
  s.C = COATS[s.coat] || COATS.brown; const [f, d, c] = s.C, b = Math.sin(s.t * 2.6) * 3, wag = Math.sin(s.t * 11) * (s.wag ?? .6) * 26;
  if (['walk', 'stand', 'push', 'leap'].includes(s.pose)) {
    const w = s.walk || 0, mv = s.moving || 0, bob = Math.abs(Math.sin(w)) * 8 * mv, y = -170 - bob;
    p.fill(tube([[-120, y - 26], [-168, y - 72], [-170 + wag, y - 140]], (t) => lerp(30, 12, t), 7), f, { hi: .8, lo: .16 });
    const leg = (x, ph, far) => { const u = Math.sin(w + ph) * mv, up = Math.max(0, Math.cos(w + ph)) * 28 * mv, col = far ? mix(f, d, .5) : f; p.fill(tube([[x, y + 30], [x + u * 10, (y - up) * .5], [x + u * 50, -14 - up]], (t) => lerp(78, 40, Math.sqrt(t)), 7), col, { l: 'form', hi: far ? .34 : .76, lo: far ? .04 : .16, ang: 1.4 }); p.fill(blob([[x + u * 50 - 24, -up], [x + u * 50 - 20, -24 - up], [x + u * 50 + 34, -18 - up], [x + u * 50 + 38, -up]], .8), c, { hi: far ? .4 : .92, lo: .2 }); };
    leg(84, 3.4, 1); leg(-84, .3, 1); leg(76, 0, 0); leg(-90, 3.6, 0);
    p.fill(blob([[-126, y - 20], [-80, y - 62], [40, y - 60], [118, y - 70], [140, y - 10], [96, y + 58], [0, y + 40], [-90, y + 56]], .95), f, { hi: .88, lo: .08, ang: .1 });
    p.fill(tube([[92, y - 66], [126, y - 26], [122, y + 24]], 17, 6), 'pop', { hi: .9, lo: .3 });
    p.fill(blob([[-126, y - 22], [-84, y - 40], [-50, y], [-62, y + 50], [-98, y + 66], [-128, y + 34]], .95), f, { hi: .74, lo: .26, ang: 1.1, op: .5 }); p.at(156, y - 96, () => dogHead(p, s), 0, .92); return;
  }
  p.fill(tube([[70, -28], [130, -26], [170 + wag * .6, -84]], (t) => lerp(34, 14, t), 7), f, { hi: .8, lo: .16 });
  p.fill(blob([[0, -266], [58, -238 - b], [86, -150], [112, -66], [104, -6], [0, 0], [-104, -6], [-112, -66], [-86, -150], [-58, -238 - b]], .95), f, { hi: .86, lo: .08, ang: 1.45 });
  p.fill(blob([[0, -226], [42, -180], [38, -100], [0, -60], [-38, -100], [-42, -180]], .95), c, { hi: .92, lo: .24, ang: 1.5 });
  for (const q of [-1, 1]) { p.fill(tube([[q * 40, -150], [q * 46, -80], [q * 44, -14]], (t) => lerp(52, 44, t), 6), f, { l: 'tube', hi: .84, lo: .12, ang: 1.5 }); paw(p, q * 46, 0, 34, c); }
  p.fill(tube([[-56, -232], [0, -206], [56, -232]], 20, 6), 'pop', { hi: .9, lo: .3 }); p.fill(oval(0, -194, 15), 'key', { l: 'ball' });
  p.at(0, -330 - b, () => dogHead(p, s));
}

// ---------- squirrel
function squirrel(p, s) {
  if (s.tail < 0) { p.size(-1, 1); s = { ...s, tail: 1, look: [-(s.look?.[0] || 0), s.look?.[1] || 0] }; }
  s.C = COATS[s.coat] || COATS.red; const [f, d, c] = s.C, b = Math.sin(s.t * 3) * 3, a = Math.sin(s.t * 1.7) * 7, tk = s.talk || 0, L = s.look || [0, 0], knit = mix(p.c('base'), '#1d7f74', .4), hot = mix(f, c, .42), low = mix(f, d, .6);
  // the tail: one big curl, then strands of fur along it
  const T = [[34, -34], [128, -44], [206, -130], [236 + a * .5, -250], [206 + a, -372], [118 + a, -420], [58 + a, -372], [78 + a, -306]], wf = (t) => (t < .5 ? lerp(46, 150, Math.sin(t * Math.PI)) : lerp(26, 150, Math.sin(t * Math.PI))), q = along(T, 9), n = q.length;
  const off = (i, k) => { const u = q[Math.max(0, i - 1)], v = q[Math.min(n - 1, i + 1)], l = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1, r = wf(i / (n - 1)) * .5 * k; return [q[i][0] - (v[1] - u[1]) / l * r, q[i][1] + (v[0] - u[0]) / l * r]; };
  p.fill(tube(T, wf, 9), f, { hi: .92, lo: .3, ang: 1.2 });
  for (let h = 0; h < 34; h++) { const side = h % 2 ? 1 : -1, i = 6 + Math.round((n - 14) * (h / 34)), A = off(i, side * .86), B = off(Math.min(n - 1, i + 5), side * 1.06), C = off(Math.min(n - 1, i + 8), side * (1.22 + rnd(h) * .16)); p.fill(tube([A, B, C], (t) => 17 * (1 - t) + 1, 5), side > 0 ? hot : f, { hi: .94, lo: .34, ang: 1.2 }); }
  for (let h = 0; h < 15; h++) { const k = -.78 + 1.56 * h / 14, i0 = 5 + Math.round(rnd(h + 3) * 14), i1 = Math.min(n - 3, i0 + 26 + Math.round(rnd(h * 2 + 5) * 22)), P = []; for (let i = i0; i <= i1; i += 5) P.push(off(i, k)); if (P.length > 2) p.fill(tube(P, (t) => 13 * Math.sin(Math.PI * t) + 1, 5), [hot, low, mix(f, c, .7)][h % 3], { hi: .98, lo: h % 3 === 1 ? .16 : .5, ang: 1.2, op: .9 }); }
  // feet, body, and the cardigan
  for (const k of [-1, 1]) p.fill(blob([[k * 14, 0], [k * 18, -26], [k * 62, -34], [k * 96, -4], [k * 80, 2]], .8), f, { hi: .9, lo: .34 });
  p.fill(blob([[0, -222], [56, -188 - b], [86, -100], [84, -22], [0, -8], [-84, -22], [-86, -100], [-56, -188 - b]], .95), knit, { hi: .8, lo: .22, ang: 1.45 });
  p.fill(poly([[-34, -206], [34, -206], [6, -104], [-6, -104]]), c, { hi: .95, lo: .5, ang: 1.5 });
  for (const k of [-1, 1]) p.fill(tube([[k * 34, -204], [k * 24, -150], [k * 6, -98]], 18, 6), mix(knit, c, .16), { hi: .86, lo: .28, ang: 1.3 });
  p.fill(tube([[0, -98], [0, -18]], 5, 3), 'night', { l: .1 }); for (const y of [-78, -42]) p.fill(oval(12, y, 8), hot, { l: 'ball', hi: .95, lo: .4 });
  for (const k of [-1, 1]) for (let i = 0; i < 4; i++) p.fill(tube([[k * 42, -132 + i * 24], [k * 50, -138 + i * 24], [k * 58, -132 + i * 24]], 5, 3), c, { l: .7, op: .85 });
  p.fill(tube([[-80, -20], [0, -8], [80, -20]], 17, 6), mix(knit, c, .16), { hi: .84, lo: .26, ang: 1.5 });
  // head
  p.save(); p.move(0, -276 - b); p.turn((s.tilt || 0) - .06 * tk);
  for (const k of [-1, 1]) {
    p.fill(blob([[k * 22, -58], [k * 40, -118], [k * 62, -136], [k * 78, -96], [k * 80, -30]], .7), f, { hi: .92, lo: .3, ang: 1.4 }); p.fill(blob([[k * 40, -60], [k * 54, -108], [k * 66, -88], [k * 68, -44]], .7), '#f6a48e', { hi: .84, lo: .4 });
    furlines(p, [[k * 48, -114], [k * 56, -122], [k * 64, -122], [k * 71, -110]], f, 46, -1.57 + k * .16, k + 5, 13);
    furlines(p, [[k * 72, 8], [k * 72, 26], [k * 64, 42], [k * 52, 56]], c, 30, k > 0 ? .5 : Math.PI - .5, k + 9, 17, .74);
  }
  p.fill(blob([[0, -80], [56, -68], [86, -16], [84, 34], [46, 66], [0, 74], [-46, 66], [-84, 34], [-86, -16], [-56, -68]], .95), f, { l: 'ball', hi: .92, lo: .34 });
  furlines(p, [[-24, -62], [-8, -68], [8, -68], [24, -62], [-14, -48], [14, -48]], hot, 26, -1.5, 4, 8, .62);
  p.save(); p.move(L[0] * 12, L[1] * 7);
  for (const k of [-1, 1]) { p.fill(oval(k * 38, -14, 31, 33, k * .2), hot, { l: 'ball', hi: .94, lo: .5 }); p.fill(oval(k * 34, 34, 34, 27), c, { l: 'ball', hi: .97, lo: .55 }); }
  p.fill(oval(0, 42, 34, 28), c, { l: 'ball', hi: .97, lo: .55 }); eyes(p, 'squirrel', { ...s, lid: Math.max(0, (s.lid ?? .22) - .2) }, 38, -12, 22);
  p.fill(blob([[-13, 12], [0, 8], [13, 12], [4, 24], [-4, 24]], .8), '#4a1a1e', { l: 'ball', hi: .8, lo: .05 }); mouth(p, s.mouth || 'smug', 36, 30, tk);
  if (tk > .3 || s.mouth === 'open') for (const x of [-9, 1]) p.fill(rect(x, 34, 8, 12, 2), 'cream', { l: .97 });
  for (const k of [-1, 1]) for (const i of [-1, 0, 1]) p.fill(tube([[k * 46, 32 + i * 7], [k * 88, 24 + i * 14], [k * 118, 28 + i * 22]], (t) => 3 * (1 - t) + .8, 5), 'cream', { l: .84 });
  p.restore(); p.restore();
  // arms: a sleeve, a cuff, a paw. One goes up when it talks
  const up = tk > .2 ? Math.sin(s.t * 7) * 14 : 0;
  for (const k of [-1, 1]) { const e = s.holds ? [k * 28, -128] : [k * 70 + k * tk * 34, -112 - tk * (k > 0 ? 34 : 74) - up * k], m = [k * 88, -112]; for (const [u, v, w0, w1] of [[[k * 50, -176], m, 50, 44], [m, e, 44, 36]]) p.fill(tube([u, v], (t) => lerp(w0, w1, t), 5), mix(knit, p.c('deep'), .1), { hi: .8, lo: .3, ang: 1.2 }); p.fill(oval(e[0], e[1], 21, 15, k * .5), c, { l: 'ball', hi: .97, lo: .5 }); p.fill(oval(e[0] + k * tk * 10 - k * 4, e[1] - 17, 15, 19), f, { l: 'ball', hi: .92, lo: .4 }); for (const x of [-5, 4]) p.fill(tube([[e[0] + k * tk * 10 - k * 4 + x, e[1] - 34], [e[0] + k * tk * 10 - k * 4 + x, e[1] - 22]], 3, 3), low, { l: .2 }); }
  if (s.holds) p.at(0, -128, () => s.holds(p));
}
export const ANIMALS = { cat, dog, squirrel };
export const ANIMAL_TOP = { cat: { sit: 460, peek: 200, walk: 330, loaf: 330, dive: 200 }, dog: { sit: 440, walk: 370 }, squirrel: { sit: 430 } };

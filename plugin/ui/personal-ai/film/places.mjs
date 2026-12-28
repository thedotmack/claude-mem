// Places. The floor or tabletop line is y = 1190. Below it the picture falls
// into the dark, so the words always have a quiet place to sit.
import { poly, blob, oval, rect, tube, tuft, W, H, rnd, lerp } from './paint.mjs';
import { mix } from './look.mjs';
export const FLOOR = 1190;
export const L = -220, R = W + 220, T = -760, B = H + 260;

/** sky seen through a window or outside: moon, sun or stars */
export function sky(p, x, y, w, h, s, col) {
  const night = s.time === 'night', cx = x + w * .6, cy = y + h * .36, r = Math.min(w, h) * .17;
  p.fill(rect(x, y, w, h), col || (night ? mix(p.c('deep'), p.c('night'), .5) : 'key'), { l: night ? .5 : .8, raw: 1 });
  if (night) { for (let i = 0; i < Math.min(26, w * h / 9000); i++) { const a = .5 + .5 * Math.sin(s.t * 1.1 + i * 2.1), q = rnd(i + 5) * 2.2 + 1.6; p.fill(oval(x + rnd(i * 3 + 1) * w, y + rnd(i * 7 + 2) * h * .8, q), 'cream', { raw: 1, op: .35 + .5 * a }); } moon(p, cx, cy, r); }
  else p.fill(oval(cx, cy + (s.time === 'dusk' ? h * .18 : 0), r * 1.1), 'cream', { raw: 1 });
}
export function moon(p, x, y, r) { const m = new Path2D(); m.arc(x, y, r, .9, 4.6); m.arc(x + r * .42, y - r * .3, r * .86, 3.95, 1.32, true); m.closePath(); p.fill({ p: m, b: [x - r, y - r, x + r, y + r] }, mix(p.c('key'), p.c('cream'), .45), { raw: 1 }); }
function windowFrame(p, x, y, w, h, s) {
  sky(p, x, y, w, h, s);
  for (let i = 0; i < 9; i++) { const bx = x + rnd(i + 3) * w * .34 + (i % 2 ? w * .68 : 0), by = y + h - rnd(i * 5) * h * .17; p.fill(tuft(bx, by, 24, 18, 7, 12, i, true), 'night', { l: .1, raw: 0 }); }
  const c = mix(p.c('base'), p.c('cream'), .3), o = { hi: .62, lo: .22, ang: 1.5 };
  p.fill(rect(x + w / 2 - 8, y, 16, h), c, o); p.fill(rect(x, y + h * .52, w, 15), c, { ...o, ang: 0 });
  for (const [a, b, cc, d] of [[x - 30, y - 30, w + 60, 32], [x - 30, y, 32, h], [x + w - 2, y, 32, h]]) p.fill(rect(a, b, cc, d), c, o);
  p.fill(rect(x - 54, y + h, w + 108, 40, 6), c, { hi: .84, lo: .26, ang: 0 }); p.dark(rect(x - 40, y + h + 40, w + 80, 22), .5);
}
/** the hard slanted light that crosses a wall */
function slant(p, s, v = .86) {
  const f = p.side, X = (x) => (f > 0 ? x : W - x), o = Math.sin(s.t * .25) * 6;
  p.light(poly([[X(1320), 40 + o], [X(300), 640 + o], [X(120), 1130], [X(1320), 1130]]), v);
}
function wallpaint(p, col = 'base', l = .3) { const pr = p.drag; p.drag = .9; p.fill(rect(L, T, R - L, B - T), col, { l, ang: 2.55 }); p.drag = pr; }
function floor(p, col, s, { y = FLOOR - 60, lit = 1, tiles = 1 } = {}) {
  p.drag = .8; const f = p.side, X = (x) => (f > 0 ? x : W - x);
  p.fill(rect(L, y, R - L, B - y), col, { l: .26, ang: .06 });
  if (tiles) { for (let i = -7; i < 15; i++) p.fill(poly([[540 + (i - 4) * 150, y], [540 + (i - 4) * 150 + 5, y], [540 + (i - 4) * 420 + 9, y + 460], [540 + (i - 4) * 420, y + 460]]), 'deep', { l: .16, op: .5 }); for (const [k, h] of [[34, 4], [92, 5], [180, 7], [300, 8]]) p.fill(rect(L, y + k, R - L, h), 'deep', { l: .16, op: .5, ang: 0 }); }
  if (lit) p.light(poly([[X(1320), y], [X(110), y], [X(-60), y + 96], [X(150), y + 180], [X(700), y + 236], [X(1320), y + 210]]), .84);
  p.drag = .1; quiet(p, y + 150);
}
/** the dark lower part that the words sit on */
export function quiet(p, y = 1290) { if (p.clear) return; const b = p.b, a = p.a; for (const [c, k] of [[b, 0], [a, 1]]) { const g = c.createLinearGradient(0, y, 0, y + 250); if (!k) { g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(1, 'rgb(0,255,255)'); c.globalCompositeOperation = 'multiply'; } else { const n = p.c('deep'); g.addColorStop(0, n + '00'); g.addColorStop(1, n); } c.fillStyle = g; c.fillRect(L, y, R - L, B - y); c.globalCompositeOperation = 'source-over'; } }

function kitchen(p, s) {
  const f = p.side, X = (x, w = 0) => (f > 0 ? x : W - x - w);
  wallpaint(p); slant(p, s);
  p.fill(rect(L, 1086, R - L, 50), mix(p.c('base'), p.c('deep'), .3), { l: .3, ang: 0 }); p.light(rect(X(150, 1200), 1086, 1200, 14), .7);
  s.wallShadow?.(p);
  windowFrame(p, X(70, 300), 150, 300, 400, s);
  // counter, sink and towel
  const cx = X(-240, 560), c = mix(p.c('base'), p.c('deep'), .35), top = mix(p.c('base'), p.c('cream'), .5);
  p.fill(rect(cx, 760, 560, 380), c, { hi: .4, lo: .2, ang: 1.5 }); const dx = X(20, 250);
  p.fill(rect(dx, 800, 250, 290, 6), mix(c, p.c('base'), .4), { hi: .42, lo: .2, ang: 1.5 }); p.dark(rect(dx + 26, 826, 198, 238, 4), .72); p.fill(oval(X(240), 930, 13), 'key', { l: 'ball' });
  p.fill(rect(X(-260, 610), 716, 610, 50, 8), top, { hi: .9, lo: .4, ang: 0 });
  const tx = X(190);
  p.fill(tube([[tx, 720], [tx, 610], [tx + f * 26, 566], [tx + f * 74, 572], [tx + f * 88, 628]], 19, 8), top, { hi: .9, lo: .1 });
  p.fill(rect(tx - 26, 700, 52, 18, 6), top, { hi: .9, lo: .2 });
  p.fill(blob([[X(236), 722], [X(308), 722], [X(316), 806], [X(306), 894], [X(276), 886], [X(248), 898], [X(238), 806]], .5), 'cream', { hi: .92, lo: .2, ang: 1.5 }); for (const y of [840, 856]) p.fill(rect(X(240, 72), y, 72, 7), 'base', { hi: .7, lo: .2 });
  floor(p, mix(p.c('base'), p.c('deep'), .25), s);
}

const lampcone = (p, x, y, s, w = 330, v = .8) => { p.light(poly([[x - 46, y], [x + 46, y], [x + w, 1290], [x - w, 1290]]), v); p.glow(x, y + 20, 230, .5); };
function rug(p, x, y, w, c = 'pop') { p.fill(oval(x, y, w, w * .16), c, { l: .42, ang: 0 }); p.line(oval(x, y, w * .84, w * .125), 'cream', 6, { l: .5 }); }

function bedroom(p, s) {
  const X = (x, w = 0) => (p.side > 0 ? x : W - x - w);
  wallpaint(p); slant(p, s, .84); s.wallShadow?.(p); windowFrame(p, X(620, 330), 170, 330, 430, s);
  for (const [i, q] of [[0, -1], [1, 1]]) { const x = X(620, 330) + (i ? 340 : -90), w = Math.sin(s.t * .9 + i) * 8; p.fill(blob([[x, 130], [x + 90, 130], [x + 86 + w, 400], [x + 100 + w, 680], [x + 40, 668], [x - 12 + w, 684], [x + 8, 400]], .6), 'cream', { hi: .8, lo: .2, ang: 1.5 }); }
  const bx = X(-120, 620); p.fill(rect(bx, 690, 620, 410, 26), '#7a4426', { hi: .7, lo: .14, ang: 1.5 }); for (let i = 0; i < 6; i++) p.dark(rect(bx + 70 + i * 86, 740, 40, 300, 12), .5);
  floor(p, mix(p.c('base'), p.c('deep'), .3), s, { tiles: 0 }); for (let i = 0; i < 6; i++) p.fill(rect(L, 1150 + i * 38 + i * i * 4, R - L, 4), 'deep', { l: .16, op: .5, ang: 0 });
  p.fill(blob([[bx - 60, 960], [bx + 120, 900], [bx + 260, 930], [bx + 430, 900], [bx + 640, 960], [bx + 660, 1130], [bx + 560, 1200], [bx, 1210], [bx - 90, 1130]], .8), 'cream', { hi: .92, lo: .2, ang: .2 }); p.fill(blob([[bx + 40, 860], [bx + 200, 820], [bx + 300, 870], [bx + 280, 950], [bx + 110, 960], [bx + 30, 930]], .9), 'cream', { hi: .98, lo: .34, ang: .4 });
  for (const q of [120, 300, 470]) p.fill(tube([[bx + q, 940], [bx + q + 30, 1040], [bx + q - 10, 1180]], (t) => 20 * Math.sin(Math.PI * t) + 1, 7), 'base', { l: .3, op: .5 });
}
function den(p, s) {
  const X = (x, w = 0) => (p.side > 0 ? x : W - x - w);
  wallpaint(p, 'base', .26); slant(p, s, .8); s.wallShadow?.(p); windowFrame(p, X(90, 420), 160, 420, 440, s);
  for (const [x, y, w, h] of [[640, 250, 170, 130], [840, 210, 130, 180]]) { const a = X(x, w); p.fill(rect(a - 12, y - 12, w + 24, h + 24), '#7a4426', { hi: .8, lo: .2 }); p.fill(rect(a, y, w, h), 'cream', { hi: .8, lo: .3 }); p.fill(poly([[a, y + h], [a + w * .4, y + h * .4], [a + w * .7, y + h * .75], [a + w, y + h * .5], [a + w, y + h]]), 'base', { l: .5 }); }
  floor(p, mix('#7a4426', p.c('deep'), .4), s, { tiles: 0 }); rug(p, 560, 1226, 460);
  const sx = X(-90, 560); p.fill(rect(sx, 800, 560, 300, 60), 'pop', { hi: .7, lo: .12, ang: 0 }); for (const x of [40, 285]) p.fill(rect(sx + x, 850, 236, 180, 40), 'pop', { hi: .84, lo: .2, ang: 1.4 }); p.fill(rect(sx + 14, 990, 532, 120, 34), 'pop', { hi: .92, lo: .2, ang: 0 }); for (const x of [-40, 510]) p.fill(rect(sx + x, 900, 100, 240, 44), 'pop', { hi: .88, lo: .12, ang: 1.5 });
}
function desk(p, s) { // a tabletop, close up: things are twice the size here
  const X = (x, w = 0) => (p.side > 0 ? x : W - x - w);
  wallpaint(p, 'base', .22); if (s.bare) { p.light(poly([[X(1300), -40], [X(760), -40], [X(-100), 1140], [X(1300), 1140]]), .7); } else slant(p, s, .82);
  s.wallShadow?.(p); if (!s.bare) windowFrame(p, X(60, 340), 110, 340, 430, s);
  const y = 1120; p.drag = .8; p.fill(rect(L, y, R - L, B - y), '#8a4d28', { l: .34, ang: .05 }); p.light(poly([[X(1320), y], [X(60), y], [X(-120), y + 110], [X(260), y + 170], [X(1320), y + 160]]), .8); for (let i = 0; i < 5; i++) p.fill(tube([[L, y + 30 + i * 34], [540, y + 22 + i * 36 + rnd(i) * 10], [R, y + 34 + i * 33]], 4, 8), '#3d1f0e', { l: .12, op: .45 }); p.drag = .1;
  p.fill(rect(L, y - 8, R - L, 14), '#8a4d28', { l: .7, ang: 0 }); quiet(p, y + 130);
}
function spot(p, s) { // almost nothing: one light from above on a table. For the thing that matters most
  p.drag = .85; p.fill(rect(L, T, R - L, B - T), 'deep', { l: .32, ang: 1.9 }); const a = Math.sin(s.t * .3) * 10; p.light(poly([[400, T], [680, T], [1130 + a, 1200], [-50 + a, 1200]]), .5); p.light(poly([[455, T], [625, T], [970 + a, 1200], [110 + a, 1200]]), .72);
  s.wallShadow?.(p); p.fill(rect(L, 1120, R - L, B), 'base', { l: .16, ang: 0 }); p.light(oval(540, 1206, 470, 92), .5); p.light(oval(540, 1206, 430, 70), .84); p.drag = .1; quiet(p, 1262);
}
const ridge = (p, y, amp, seed, c, o) => { const P = [[L, B]]; for (let i = 0; i <= 9; i++) P.push([L + (R - L) * i / 9, y - Math.sin(i * 1.3 + seed) * amp - rnd(seed + i) * amp * .5]); P.push([R, B]); const g = new Path2D(); g.moveTo(...P[1]); for (let i = 1; i < P.length - 2; i++) { const a = P[i], b = P[i + 1]; g.bezierCurveTo((a[0] + b[0]) / 2, a[1], (a[0] + b[0]) / 2, b[1], b[0], b[1]); } g.lineTo(R, B); g.lineTo(L, B); g.closePath(); p.fill({ p: g, b: [L, y - amp, R, y + 400] }, c, o); };
function open(p, s, low = .5) { // open sky
  const n = s.time === 'night', dusk = s.time === 'dusk'; p.drag = .8;
  p.fill(rect(L, T, R - L, B - T), n ? mix(p.c('base'), p.c('deep'), .5) : 'base', { l: n ? .24 : .44, ang: 2.9 });
  const mx = p.side > 0 ? 800 : 280; p.glow(mx, n ? 260 : dusk ? 760 : 330, n ? 420 : 760, n ? .4 : .75);
  if (n) for (let i = 0; i < 70; i++) { const a = .5 + .5 * Math.sin(s.t * 1.2 + i * 2.1), q = rnd(i + 5) ** 2 * 4 + 1.6; p.fill(oval(L + rnd(i * 3 + 1) * (R - L), T + rnd(i * 7 + 2) * 1100, q), 'cream', { raw: 1, op: .3 + .6 * a }); }
  if (n) moon(p, mx, 260, 74); else p.fill(oval(mx, dusk ? 760 : 330, 92), 'cream', { raw: 1 });
  if (!n) for (let i = 0; i < 4; i++) { const x = ((rnd(i + 2) * 1500 + s.t * 9) % 1500) - 200, y = 200 + i * 110; p.fill(blob([[x, y], [x + 60, y - 34], [x + 150, y - 40], [x + 240, y - 14], [x + 300, y + 6], [x + 150, y + 16]], 1), 'cream', { l: dusk ? .9 : .84, op: .8, ang: 0 }); }
  p.drag = .5; s.wallShadow?.(p);
}
function hills(p, s) {
  open(p, s); const g = '#3f7f45', n = s.time === 'night', k = (t) => mix(mix(g, p.c('base'), .3), p.c('deep'), t);
  ridge(p, 860, 60, 1, k(.6), { l: .3, ang: .2 }); ridge(p, 980, 70, 4, k(.35), { hi: n ? .4 : .7, lo: .24, ang: 2.9 }); p.drag = .6; ridge(p, 1120, 40, 7, k(.1), { l: n ? .4 : .62, ang: .15 }); p.light(blob([[p.side > 0 ? 500 : -200, 1130], [p.side > 0 ? 1300 : 600, 1110], [p.side > 0 ? 1300 : 640, 1210], [p.side > 0 ? 400 : -200, 1230]], .8), n ? .62 : .84); p.drag = .1; quiet(p, 1270);
}
function park(p, s) {
  open(p, s); ridge(p, 940, 50, 2, mix('#3f7f45', p.c('deep'), .5), { l: .34, ang: 0 }); for (let i = 0; i < 8; i++) p.fill(tuft(L + i * 200 + rnd(i) * 60, 930 - rnd(i + 3) * 60, 130, 110, 13, 22, i, true), mix('#3f7f45', p.c('deep'), .35), { l: 'ball', hi: .64, lo: .12, ang: .7 });
  p.drag = .7; ridge(p, 1090, 16, 5, '#5c9a4c', { l: .42, ang: .05 }); const X = (x) => (p.side > 0 ? x : W - x); p.light(poly([[X(1300), 1080], [X(420), 1086], [X(100), 1180], [X(300), 1250], [X(1300), 1240]]), .84); for (let i = 0; i < 40; i++) { const x = L + rnd(i) * (R - L), y = 1110 + rnd(i + 50) * 150; p.fill(tube([[x, y], [x + 3 + Math.sin(s.t + i) * 3, y - 26]], (t) => 6 * (1 - t) + 1, 3), '#7fb85c', { l: .3 + rnd(i) * .5 }); } p.drag = .1; quiet(p, 1262);
}
function street(p, s) {
  open(p, s); const c = ['#a63a28', '#c98a3a', '#6d4a8a', '#3f6f7f', '#a63a28'], n = s.time !== 'day';
  for (let i = 0; i < 5; i++) { const w = 270, x = -150 + i * 270, h = 600 + rnd(i + 4) * 190, y = 1110 - h; p.fill(rect(x, y, w - 6, h), mix(c[i], p.c('base'), .25), { hi: .66, lo: .2, ang: 1.5 }); p.fill(rect(x - 6, y - 26, w + 6, 34), 'deep', { l: .5, ang: 0 });
    for (let r = 0; r < 3; r++) for (const q of [44, 160]) { const on = n && (rnd(i * 7 + r * 3 + q) > .45), wy = y + 54 + r * 170; if (wy > 960) continue; p.fill(rect(x + q - 8, wy - 8, 76, 116), 'cream', { l: .34 }); p.fill(rect(x + q, wy, 60, 100), on ? 'key' : 'night', on ? { raw: 1 } : { l: .2 }); p.fill(rect(x + q, wy + 46, 60, 7), 'deep', { l: .3 }); if (on) p.glow(x + q + 30, wy + 50, 120, .2); }
    p.fill(rect(x + 100, 930, 76, 180, 4), i % 2 ? 'pop' : 'deep', { hi: .6, lo: .2, ang: 1.5 }); p.fill(rect(x + 84, 1090, 108, 24), 'cream', { l: .5 }); }
  p.drag = .7; p.fill(rect(L, 1106, R - L, B), mix(p.c('deep'), p.c('base'), .4), { l: .28, ang: 0 }); p.fill(rect(L, 1106, R - L, 40), mix(p.c('cream'), p.c('deep'), .5), { l: .42, ang: 0 }); p.drag = .1;
  const lx = p.side > 0 ? 900 : 180; p.fill(tube([[lx, 1150], [lx, 560], [lx, 540]], 17, 4), 'night', { hi: .6, lo: .1 }); if (n) { p.light(poly([[lx - 30, 560], [lx + 30, 560], [lx + 330, 1240], [lx - 330, 1240]]), .7); p.glow(lx, 510, 330, .7); } p.fill(poly([[lx - 34, 540], [lx + 34, 540], [lx + 46, 460], [lx - 46, 460]]), n ? 'key' : 'cream', { raw: n }); p.fill(poly([[lx - 58, 462], [lx + 58, 462], [lx, 410]]), 'night', { l: .3 });
  quiet(p, 1262);
}
export const SHELF = 600;
function split(p, s) { // two shelves, one above the other, to set one thing against another
  p.drag = .85; p.fill(rect(L, T, R - L, B - T), 'deep', { l: .34, ang: 1.9 }); p.drag = .5;
  for (const y of [FLOOR - SHELF, FLOOR]) { p.light(poly([[380, y - 560], [700, y - 560], [1040, y + 4], [40, y + 4]]), .68); p.fill(rect(L, y - 6, R - L, 46), '#8a4d28', { hi: .8, lo: .5, ang: 0 }); p.fill(rect(L, y + 40, R - L, 18), 'night', { l: .1 }); p.light(oval(540, y + 8, 520, 18), .84); }
  p.fill(rect(L, FLOOR + 58, R - L, B), 'deep', { l: .16, ang: 0 }); p.drag = .1; quiet(p, 1262);
}
function stage(p, s) {
  p.drag = .85; p.fill(rect(L, T, R - L, B - T), 'deep', { l: .36, ang: 1.6 });
  for (let i = 0; i < 5; i++) { const x = 140 + i * 200, a = Math.sin(s.t * .7 + i * 1.4) * 190; p.light(poly([[x - 14, 70], [x + 14, 70], [x + a + 130, 1150], [x + a - 130, 1150]]), i % 2 ? .62 : .78); } p.drag = .1;
  s.wallShadow?.(p); p.fill(rect(L, 34, R - L, 26), 'night', { l: .4 }); for (let i = 0; i < 5; i++) { const x = 140 + i * 200; p.fill(rect(x - 34, 40, 68, 60, 12), 'night', { hi: .6, lo: .1 }); p.fill(oval(x, 100, 30, 11), 'cream', { raw: 1 }); }
  for (const q of [0, 1]) for (let i = 0; i < 4; i++) { const x = q ? W - 20 - i * 44 : i * 44 - 40, w = Math.sin(s.t * .8 + i) * 5; p.fill(blob([[x, -100], [x + 66, -100], [x + 60 + w, 500], [x + 74 - i * 6 + w, 1150], [x - 8, 1150], [x + 6 + w, 500]], .5), 'pop', { l: 'tube', hi: .74, lo: .08, ang: 1.5 }); }
  p.drag = .7; p.fill(rect(L, 1110, R - L, B), '#8a4d28', { l: .4, ang: 0 }); p.light(oval(540, 1186, 520, 70), .84); p.drag = .1; quiet(p, 1262);
}
function crowd(p, s) { for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) { const x = -60 + i * 146 + r * 70, y = 1330 + r * 70 + Math.abs(Math.sin(s.t * 5 + i * 1.7 + r)) * -18; p.fill(oval(x, y, 58, 66), 'night', { l: .1 }); p.fill(blob([[x - 110, y + 260], [x - 80, y + 70], [x, y + 50], [x + 80, y + 70], [x + 110, y + 260]], .8), 'night', { l: .1 }); if (rnd(i + r * 9) > .6) p.fill(tube([[x + 60, y + 90], [x + 96, y - 40], [x + 84 + Math.sin(s.t * 6 + i) * 16, y - 130]], (t) => lerp(38, 24, t), 6), 'night', { l: .1 }); } }
function sea(p, s) {
  open(p, s); p.drag = .7; for (let r = 0; r < 5; r++) { const y = 960 + r * 62, P = []; for (let i = 0; i <= 14; i++) P.push([L + (R - L) * i / 14, y + Math.sin(i * 1.5 + s.t * (1 + r * .15) + r * 2) * (9 + r * 5)]); const g = new Path2D(); P.forEach((q, i) => (i ? g.quadraticCurveTo(P[i - 1][0] + 50, P[i - 1][1], ...q) : g.moveTo(...q))); g.lineTo(R, B); g.lineTo(L, B); g.closePath(); p.fill({ p: g, b: [L, y, R, y + 200] }, mix(p.c('base'), p.c('deep'), .12 + r * .15), { hi: .6 - r * .06, lo: .14, ang: .05 }); }
  const mx = p.side > 0 ? 800 : 280; for (let i = 0; i < 12; i++) { const y = 975 + i * 22, w = 30 + rnd(i + Math.floor(s.t * 4)) * 90; p.fill(oval(mx + Math.sin(s.t * 2 + i) * 14, y, w, 5), 'key', { raw: 1, op: .8 }); } p.drag = .1; quiet(p, 1240);
}
/** zoom: how big things are here. pool: how the place sounds. front: drawn over everything */
export const PLACES = {
  kitchen: { draw: kitchen, zoom: 1, air: 'room' }, bedroom: { draw: bedroom, zoom: 1, air: 'room' }, den: { draw: den, zoom: 1, air: 'room' },
  desk: { draw: desk, zoom: 2, air: 'room' }, table: { draw: (p, s) => desk(p, { ...s, bare: 1 }), zoom: 2, air: 'room' }, spot: { draw: spot, zoom: 2, air: '' },
  hills: { draw: hills, zoom: .8, air: 'out' }, park: { draw: park, zoom: 1, air: 'out' }, street: { draw: street, zoom: .8, air: 'out' },
  stage: { draw: stage, zoom: 1, air: '', front: crowd }, sea: { draw: sea, zoom: 1, air: 'sea' }, split: { draw: split, zoom: 1, air: '' },
};

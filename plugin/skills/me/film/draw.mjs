// Drawing tools. Everything takes the canvas context `c` first. Screen: 1080 by 1920, y down. Angles are in degrees.
//
// Numbers  clamp(x,a,b)  lerp(a,b,u)  lin(t,a,b)  ss(t,a,b)  out(t,a,b)  back(t,a,b,over)  each gives 0..1 as t goes from a to b
//          bob(t, size, speed, fade)  topple(t,a,b,max)  blink(t, [times])  random(seed) -> r(), r(a,b), r.pick(list)
// Colour   INK  mix(a,b,u)  alpha(hex,a)  darker(hex,u)  lighter(hex,u)  grad(c,x0,y0,x1,y1,stops)  radial(c,x,y,r,stops)
// Paths    poly(pts)  smooth(pts,{open,k})  oval(x,y,rx,ry)  rr(x0,y0,x1,y1,r)  arc(x,y,r,from,to)  fluff(x,y,rx,ry,{n,b})
//          star5(r)  sweep([[x,y,r],...])  moved(p,dx,dy,rot,s)  union(...p)  minus(a,b)  overlap(a,b)  blend(paths,r)
// Paint    shape(c,path,fill,shade,{off,w,ink})  fill(c,path,col,a)  line(c,pts,col,w,a)  inked(c,pts,col,w)  dash(c,pts,col,w,gaps)
//          soft(c,path,col,blur,a)  inner(c,path,{dx,dy,blur,col,a})  shadow(c,x,y,rx,ry,a)  glow(c,x,y,r,col,a)  clip(c,path,fn)
// Place    at(c,x,y,scale,fn,...args)  tip(c,deg,half,fn)  Cam({x,y,z})  put(c,cam,X,Y,Z,scale,fn,...args)  quad(c,cam,pts,col,w)
// Screen   stage(c,t,{a,b,line})  grade(c,{col,v,top})  flash(c,t,t0)  shake(t,t0,size)  tint(c,col,a)  grain(c,t,a)
// Extras   burst(c,x,y,t,t0)  puffs(c,x,y,t,t0)  confetti(c,x,y,t,t0)  spark(c,x,y,r)  rings(c,x,y,t)  beam(c,x0,y0,w0,x1,y1,w1)
//          pool(c,x,y,rx)  windowLight(c,x,y,w,h)
// Layers   layer(c,{blur,alpha,mode},g => ...)  once(key,w,h,g => ...) -> a canvas to drawImage
import { createCanvas, Path2D, PathOp } from './canvas.mjs';

export const W = 1080, H = 1920;
export const INK = '#2b1828';
const TAU = Math.PI * 2, RAD = Math.PI / 180;

// ---- numbers
export const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const lerp = (a, b, u) => a + (b - a) * u;
export const lin = (t, a = 0, b = 1) => clamp((t - a) / (b - a));
export const ss = (t, a = 0, b = 1) => { const u = lin(t, a, b); return u * u * (3 - 2 * u); }; // soft at both ends
export const out = (t, a = 0, b = 1) => 1 - (1 - lin(t, a, b)) ** 3; // quick, then settles
/** Overshoots, then settles at 1. A bigger `over` springs further. The one to use for things that pop in. */
export const back = (t, a = 0, b = 1, over = 1.7) => {
  const u = lin(t, a, b) - 1;
  return t > a ? 1 + u * u * ((over + 1) * u + over) : 0;
};
/** A wobble that dies away after t = 0, for landings: scale({ sx: 1 + bob(t - hit), sy: 1 - bob(t - hit) }). */
export const bob = (t, size = .12, speed = 20, fade = 7) => t > 0 ? size * Math.exp(-t * fade) * Math.cos(t * speed) : 0;
/** Degrees of something tipping over: creeps, hangs at the balance point, falls at b and bounces. */
export const topple = (t, a, b, max = 88) => {
  const u = lin(t, a, b), n = (t - b) * 9;
  if (u < .55) return 17 * ss(u, 0, .55);
  return u < 1 ? 17 + (max - 17) * ((u - .55) / .45) ** 2.3 : max - 7 * Math.abs(Math.sin(n)) * Math.exp(-n * .8);
};
/** 1 during a blink that starts at any of these times, else 0. */
export const blink = (t, times, d = .13) => times.some(b => t > b && t < b + d) ? 1 : 0;
/** The same "random" numbers on every frame. r() is 0..1, r(a, b) between two numbers, r.pick(list) one of a list. */
export function random(seed = 1) {
  let s = (seed * 2654435761 + 1013904223) >>> 0;
  const r = (a = 0, b = 1) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return a + (b - a) * (((x ^ (x >>> 14)) >>> 0) / 4294967296);
  };
  r.pick = list => list[Math.floor(r() * list.length)];
  return r;
}

// ---- colour: '#rrggbb' in, CSS out
const rgb = hex => {
  const h = hex.length < 7 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex;
  return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
};
export const mix = (a, b, u) => {
  const p = rgb(a), q = rgb(b), v = clamp(u);
  return '#' + p.map((x, i) => Math.round(lerp(x, q[i], v)).toString(16).padStart(2, '0')).join('');
};
export const alpha = (col, a = 1) => a >= 1 || typeof col !== 'string' || col[0] !== '#' ? col : `rgba(${rgb(col)},${clamp(a).toFixed(3)})`;
/** The shade side of a colour: deeper and richer, never grey. Whites turn cool. */
export const darker = (hex, u = .25) => {
  const p = rgb(hex), m = Math.max(...p, 1);
  if (m > 215 && m - Math.min(...p) < 34) return mix(hex, '#7880b0', u * .9);
  return '#' + p.map(x => Math.round(x * (1 - .7 * u) * (x / m) ** (1.35 * u)).toString(16).padStart(2, '0')).join('');
};
export const lighter = (hex, u = .25) => mix(hex, '#ffffff', u);
// stops: colours spread evenly, or [place, colour] pairs with place 0..1
const stopped = (g, stops) => {
  stops.forEach((s, i) => Array.isArray(s) ? g.addColorStop(s[0], s[1]) : g.addColorStop(i / (stops.length - 1), s));
  return g;
};
export const grad = (c, x0, y0, x1, y1, stops) => stopped(c.createLinearGradient(x0, y0, x1, y1), stops);
export const radial = (c, x, y, r, stops) => stopped(c.createRadialGradient(x, y, 0, x, y, r), stops);

// ---- paths. Points are [x, y]
export function poly(pts, open = false) {
  const p = new Path2D();
  pts.forEach(([x, y], i) => i ? p.lineTo(x, y) : p.moveTo(x, y));
  if (!open) p.closePath();
  return p;
}
/** A soft curve through every point. k: 0 is straight lines, .5 is round. */
export function smooth(pts, { open = false, k = .5 } = {}) {
  const p = new Path2D();
  p.moveTo(...pts[0]);
  through(p, pts, open, k);
  if (!open) p.closePath();
  return p;
}
function through(p, pts, open = true, k = .5) {
  const n = pts.length, f = k / 3, g = i => pts[open ? clamp(i, 0, n - 1) : (i + n) % n];
  for (let i = 0; i < (open ? n - 1 : n); i++) {
    const a = g(i - 1), b = g(i), d = g(i + 1), e = g(i + 2);
    p.bezierCurveTo(b[0] + (d[0] - a[0]) * f, b[1] + (d[1] - a[1]) * f, d[0] - (e[0] - b[0]) * f, d[1] - (e[1] - b[1]) * f, d[0], d[1]);
  }
}
export function oval(x, y, rx, ry = rx) {
  const p = new Path2D();
  p.ellipse(x, y, Math.max(0, rx), Math.max(0, ry), 0, 0, TAU);
  p.closePath();
  return p;
}
/** A round rectangle from corner to corner. */
export function rr(x0, y0, x1, y1, r = 0) {
  const p = new Path2D();
  if (r) p.roundRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0), r);
  else p.rect(x0, y0, x1 - x0, y1 - y0);
  return p;
}
/** Part of a circle, as a line. 0 is right, 90 is down, 180 to 360 is the top half. */
export function arc(x, y, r, from = 180, to = 360, ry = r) {
  const p = new Path2D();
  p.ellipse(x, y, r, ry, 0, from * RAD, to * RAD);
  return p;
}
/** A cloudy edge: fur, foam, bushes. n bumps, each about b high. */
export function fluff(x, y, rx, ry, { n = 9, b = rx * .15, turn = 0, seed = 1 } = {}) {
  const r = random(seed), p = new Path2D(), pts = [];
  for (let i = 0; i < n; i++) {
    const a = turn + TAU * i / n, k = r(.95, 1.05);
    pts.push([x + rx * k * Math.cos(a), y + ry * k * Math.sin(a)]);
  }
  p.moveTo(...pts[0]);
  for (let i = 0; i < n; i++) {
    const a = turn + TAU * (i + .6) / n;
    p.quadraticCurveTo(x + (rx + b * 2) * Math.cos(a), y + (ry + b * 2) * Math.sin(a), ...pts[(i + 1) % n]);
  }
  p.closePath();
  return p;
}
/** A star around 0,0. fat: how full it is. */
export const star5 = (r, { n = 5, fat = .52, k = .12, turn = 0 } = {}) => smooth(Array.from({ length: n * 2 }, (_, i) => {
  const a = (-90 + 180 / n * i + turn) * RAD, q = i % 2 ? r * fat : r;
  return [q * Math.cos(a), q * Math.sin(a)];
}), { k });
const curve = (pts, n) => { // Catmull-Rom through points with any number of values
  const o = [], m = pts.length;
  for (let i = 0; i < m - 1; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], d = pts[i + 1], e = pts[Math.min(m - 1, i + 2)];
    for (let j = 0; j < n; j++) {
      const u = j / n;
      o.push(b.map((v, z) => .5 * (2 * v + (d[z] - a[z]) * u + (2 * a[z] - 5 * v + 4 * d[z] - e[z]) * u * u + (3 * v - a[z] - 3 * d[z] + e[z]) * u ** 3)));
    }
  }
  return [...o, pts[m - 1]];
};
/** A ribbon that changes width along the way: a tail, an arm, a road. Points are [x, y, half width]. */
export function sweep(pts, { n = 5, round = true } = {}) {
  const s = curve(pts, n), l = [], r = [];
  s.forEach(([x, y, w], i) => {
    const a = s[Math.max(0, i - 1)], b = s[Math.min(s.length - 1, i + 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = (b[1] - a[1]) / d * w, ny = -(b[0] - a[0]) / d * w;
    l.push([x + nx, y + ny]); r.push([x - nx, y - ny]);
  });
  const p = new Path2D();
  r.reverse();
  p.moveTo(...l[0]); through(p, l);
  p.lineTo(...r[0]); through(p, r);
  p.closePath();
  return round ? union(p, oval(...s[0]), oval(...s.at(-1))) : p.simplify();
}
/** A copy, turned and scaled around 0,0 and then moved. */
export function moved(p, dx, dy, rot = 0, s = 1) {
  const q = new Path2D(), a = Math.cos(rot * RAD) * s, b = Math.sin(rot * RAD) * s;
  q.addPath(p, { a, b, c: -b, d: a, e: dx, f: dy });
  return q;
}
const join = (op, [first, ...rest]) => rest.reduce((a, b) => (a.op(b, op), a), new Path2D(first));
export const union = (...paths) => join(PathOp.Union, paths);
export const minus = (...paths) => join(PathOp.Difference, paths);
export const overlap = (...paths) => join(PathOp.Intersect, paths);
/** Joins paths into one body and fills the creases between them with a curve of radius r. */
export function blend(paths, r = 6) {
  const p = union(...paths), edge = q => new Path2D(q).stroke({ width: r * 2, join: 1, cap: 1 }); // 1 is round
  const big = union(p, edge(p));
  return minus(big, edge(big));
}

// ---- paint
// Anywhere a path is wanted, a list of points works too: a closed soft curve in shape and fill, an open one in line, inked and dash.
const closed = p => Array.isArray(p) ? smooth(p) : p;
const opened = p => Array.isArray(p) ? p.length < 3 ? poly(p, true) : smooth(p, { open: true }) : p;
/**
 * The look of the whole kit: a flat fill, a harder shade along one side, an ink outline.
 * shade: a colour, or true for a darker fill, or nothing. off: where the light side is, so [-3, -3] shades the lower right.
 */
export function shape(c, path, col, shade, { off = [-3, -3], w = 1.5, ink = INK } = {}) {
  const p = closed(path);
  c.fillStyle = col;
  c.fill(p);
  if (shade) {
    c.fillStyle = shade === true ? darker(col) : shade;
    c.fill(minus(p, moved(p, ...off)));
  }
  if (w) line(c, p, ink, w);
}
export function fill(c, path, col, a = 1) {
  c.fillStyle = alpha(col, a);
  c.fill(closed(path));
}
export function line(c, pts, col = INK, w = 1.5, a = 1) {
  c.lineCap = c.lineJoin = 'round';
  c.lineWidth = w;
  c.strokeStyle = alpha(col, a);
  c.stroke(opened(pts));
}
/** A coloured line with an ink edge: strings, arms, handles. */
export function inked(c, pts, col, w, edge = 1.5) {
  const p = opened(pts);
  line(c, p, INK, w + edge * 2);
  line(c, p, col, w);
}
export function dash(c, pts, col, w, gaps = [w * 2, w * 2.4], shift = 0, a = 1) {
  c.setLineDash(gaps);
  c.lineDashOffset = shift;
  line(c, pts, col, w, a);
  c.setLineDash([]);
}
export function clip(c, path, fn) {
  c.save();
  c.clip(closed(path));
  fn(c);
  c.restore();
}
/** A blurred fill: soft shadows, haze, light. blur is in the units being drawn in. Fast, unlike c.filter, which costs 25 ms a time. */
export function soft(c, path, col, blur = 8, a = 1, { dx = 0, dy = 0, mode, rule = 'nonzero' } = {}) {
  const FAR = 6000, p = closed(path), m = c.getTransform(), size = blur * Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  const E = m.e + dx * m.a + dy * m.c, F = m.f + dx * m.b + dy * m.d;
  const cast = (g, q, x, y) => { // the shape itself is drawn far off to the side, only its shadow lands in the picture
    g.shadowColor = alpha(col, a);
    g.shadowBlur = size * 2 / q;
    g.shadowOffsetX = FAR;
    g.setTransform(m.a / q, m.b / q, m.c / q, m.d / q, (E - x) / q - FAR, (F - y) / q);
    g.fillStyle = '#000';
    g.fill(p, rule);
  };
  c.save();
  if (mode) c.globalCompositeOperation = mode;
  if (size < 9) cast(c, 1, 0, 0);
  else { // a big blur has no detail to lose, so it is made small and stretched
    const q = size < 18 ? 2 : 4, [l, t, r, b] = moved(p, 0, 0).transform(m).getBounds(), pad = size * 3 + q,
      [ox, oy] = [dx * m.a + dy * m.c, dx * m.b + dy * m.d];
    const x0 = Math.max(-40, Math.floor(l + ox - pad)), y0 = Math.max(-40, Math.floor(t + oy - pad));
    const w = Math.ceil((Math.min(c.canvas.width + 40, r + ox + pad) - x0) / q), h = Math.ceil((Math.min(c.canvas.height + 40, b + oy + pad) - y0) / q);
    if (w > 0 && h > 0) {
      const [cv, g, done] = borrow(Math.ceil(w / 64) * 64, Math.ceil(h / 64) * 64);
      cast(g, q, x0, y0);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(cv, 0, 0, w, h, x0, y0, w * q, h * q);
      done();
    }
  }
  c.restore();
}
/** Airbrushed edge inside a path. dx, dy push it in from one side: [-8, -8] darkens the lower right, [8, 8] the upper left. */
export function inner(c, path, { dx = -8, dy = -8, blur = 8, col = INK, a = .4, mode } = {}) {
  const p = closed(path), all = new Path2D(), [x0, y0, x1, y1] = p.getBounds(), m = Math.abs(dx) + Math.abs(dy) + blur * 4;
  all.rect(x0 - m, y0 - m, x1 - x0 + m * 2, y1 - y0 + m * 2);
  all.addPath(p);
  clip(c, p, () => soft(c, all, col, blur, a, { dx, dy, mode, rule: 'evenodd' }));
}
/** The flat oval under things that stand on something. */
export const shadow = (c, x, y, rx, ry = rx * .2, a = .38) => fill(c, oval(x, y, rx, ry), '#050a24', a);
export function glow(c, x, y, r, col = '#ffe9a8', a = .5) {
  c.fillStyle = radial(c, x, y, r, [alpha(col, a), alpha(col, a * .45), alpha(col, 0)]);
  c.fill(oval(x, y, r));
}

// ---- place
/**
 * Draws a part with its foot at x, y. scale is a number, or { s, rot, sx, sy }: rot turns it, sx and sy squash and stretch,
 * sx: -1 turns it to face the other way.
 */
export function at(c, x, y, scale, fn, ...args) {
  const { s = 1, rot = 0, sx = 1, sy = 1 } = typeof scale === 'object' ? scale : { s: scale };
  c.save();
  c.translate(x, y);
  c.rotate(rot * RAD);
  c.scale(s * sx, s * sy);
  fn(c, ...args);
  c.restore();
}
/** Tips what fn draws over the corner of its foot. half: half the width of that foot. */
export function tip(c, deg, half, fn) {
  const x = deg > 0 ? half : -half;
  c.save();
  c.translate(x, 0);
  c.rotate(deg * RAD);
  c.translate(-x, 0);
  fn(c);
  c.restore();
}
/**
 * A camera for the rooms, in metres: x right, y up from the floor, z into the picture. The back wall is at z 2.3.
 * Things usually stand at Z 1 to 1.3. A z nearer 0 is a close-up, -1.6 is wide. down moves the picture down in pixels.
 */
export function Cam({ x = 0, y = .75, z = -1.2, f = 1500, shake = [0, 0], down = 0 } = {}) {
  const k = Z => f / Math.max(.05, Z - cam.z); // pixels per metre at depth Z
  const p = (X, Y, Z) => [540 + (X - cam.x) * k(Z) + shake[0], 960 - (Y - cam.y) * k(Z) + shake[1] + down];
  const cam = { x, y, z, k, p };
  return cam;
}
/** Draws a part at a spot in the room. Parts are drawn in centimetres here, so scale 1 is its size in units as cm. */
export function put(c, cam, X, Y, Z, scale, fn, ...args) {
  const o = typeof scale === 'object' ? scale : { s: scale };
  at(c, ...cam.p(X, Y, Z), { ...o, s: (o.s ?? 1) * cam.k(Z) / 100 }, fn, ...args);
}
/** A flat panel in the room from [X, Y, Z] corners. */
export function quad(c, cam, pts, col, w = 0) {
  const p = poly(pts.map(q => cam.p(...q)));
  fill(c, p, col);
  if (w) line(c, p, INK, w);
}

// ---- the whole screen
const cover = (c, col, h = H) => { c.fillStyle = col; c.fillRect(-60, -60, W + 120, h + 120); };
/** An empty backdrop with a slow grid, for ideas and close-ups. */
export function stage(c, t = 0, { a = '#2b4bb0', b = '#0a1647', line: l = '#6f8be0', y = 1120, move = 9 } = {}) {
  c.drawImage(once(`stage ${a} ${b} ${y}`, W + 120, H + 120, g => {
    g.fillStyle = radial(g, 600, y + 60, 1180, [a, b]);
    g.fillRect(0, 0, W + 120, H + 120);
  }), -60, -60);
  const o = (t * move) % 150, p = new Path2D();
  for (let i = -1; i < 15; i++) {
    p.moveTo(-60, i * 150 - o); p.lineTo(W + 60, i * 150 - o);
    p.moveTo(i * 150 - 60, -60); p.lineTo(i * 150 - 60, H + 60);
  }
  line(c, p, l, 2, .12);
}
/** Last thing over a scene: dark corners (v), and a dark top (top) so the words read well. */
export function grade(c, { col = '#050a2e', v = .6, top = .7, topH = 680 } = {}) {
  c.drawImage(once(`grade ${col} ${v} ${top} ${topH}`, W + 120, H + 120, g => {
    g.fillStyle = radial(g, 600, 1110, 1250, [[0, alpha(col, 0)], [.45, alpha(col, 0)], [1, alpha(mix(col, '#000000', .2), v)]]);
    g.fillRect(0, 0, W + 120, H + 120);
    g.fillStyle = grad(g, 0, 60, 0, topH + 60, [alpha(col, top), alpha(col, top * .62), alpha(col, 0)]);
    g.fillRect(0, 0, W + 120, topH + 60);
  }), -60, -60);
}
export function flash(c, t, t0 = 0, { d = .16, a = .9, col = '#fffdf2' } = {}) {
  if (t >= t0 && t < t0 + d) cover(c, alpha(col, a * (1 - (t - t0) / d)));
}
/** [x, y] to move the picture by after a hit at t0. For Cam({ shake }) or c.translate(...shake(t, 1.2)). */
export function shake(t, t0, size = 26) {
  const n = Math.round((t - t0) * 30), k = size * (1 - n / 10);
  return n < 0 || n > 9 ? [0, 0] : [n % 2 ? -k : k, (n >> 1) % 2 ? -k * .6 : k * .6];
}
export function tint(c, col, a = .35) {
  c.save();
  c.globalCompositeOperation = 'multiply';
  cover(c, alpha(col, a));
  c.restore();
}
/** Paper grain over everything, for a printed poster look. Try .2. */
export function grain(c, t = 0, a = .2) {
  const n = Math.floor(t * 10), tile = once(`grain ${n % 4}`, 512, 512, g => {
    const r = random(n % 4 + 1), d = g.createImageData(512, 512), v = Array.from({ length: 512 * 512 }, () => r() + r() - 1);
    for (let i = 0; i < v.length; i++) {
      const s = 128 + 34 * (v[i] + v[i ^ 1] * .6 + v[(i + 512) % v.length] * .6);
      d.data.set([s, s, s, 255], i * 4);
    }
    g.putImageData(d, 0, 0);
  });
  c.save();
  c.globalAlpha = a;
  c.globalCompositeOperation = 'overlay';
  for (let x = -((n * 173) % 512); x < W; x += 512) for (let y = -((n * 311) % 512); y < H; y += 512) c.drawImage(tile, x, y);
  c.restore();
}

// ---- extras. t0 is the moment it happens; before and after it nothing is drawn
/** Lines flying out from a hit. arc: [180, 360] for the top half only. */
export function burst(c, x, y, t, t0, { n = 12, r0 = 150, r1 = 330, col = '#ffd75e', w = 12, arc: [a0, a1] = [0, 360], d = .34 } = {}) {
  const u = (t - t0) / d, L = 80 * (1 - u), whole = a1 - a0 >= 360;
  if (u <= 0 || u >= 1) return;
  for (let i = 0; i < n; i++) {
    const a = (a0 + (a1 - a0) * i / (whole ? n : n - 1)) * RAD, r = lerp(r0, r1, 1 - (1 - u) ** 2);
    line(c, [[x + Math.cos(a) * r, y + Math.sin(a) * r], [x + Math.cos(a) * (r + L), y + Math.sin(a) * (r + L)]], col, w * (1 - u));
  }
}
/** Dust where something lands, spreading along the floor. */
export function puffs(c, x, y, t, t0, { n = 8, r = 260, col = '#fff3dc', d = .5 } = {}) {
  const u = (t - t0) / d;
  if (u < 0 || u >= 1) return;
  for (let i = 0; i < n; i++) {
    const a = (i - n / 2 + .5) / n * 2;
    fill(c, oval(x + a * r * (.55 + u), y - Math.abs(Math.sin(i * 2.1)) * .23 * r * u, r * (.09 + .16 * u)), col, .75 * (1 - u));
  }
}
export function confetti(c, x, y, t, t0, { n = 26, cols = ['#ff7d68', '#ffd75e', '#5cc9c0', '#fffaf0'], size = 20, speed = 1300 } = {}) {
  const u = t - t0, r = random(7);
  for (let i = 0; i < n; i++) {
    const a = r(-165, -15) * RAD, v = r(.8, 1.35) * speed, X = x + Math.cos(a) * v * u * .8, Y = y + Math.sin(a) * v * u + 900 * u * u;
    if (u <= 0 || Y > H + 50) continue;
    at(c, X, Y, { rot: i * 50 + u * 260 }, () => shape(c, rr(-size, -size * .55, size, size * .55), cols[i % cols.length], null, { w: 3 }));
  }
}
/** A four-pointed twinkle. */
export function spark(c, x, y, r, col = '#fffdf0', a = 1) {
  if (r <= 0) return;
  const p = new Path2D();
  p.moveTo(x, y - r);
  for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) p.quadraticCurveTo(x, y, x + dx * r, y + dy * r);
  fill(c, p, col, a);
}
/** Signal waves going out left and right. */
export function rings(c, x, y, t, { n = 3, r = 520, col = '#ffd75e', w = 12, speed = .9 } = {}) {
  for (let i = 0; i < n; i++) {
    const u = (t * speed + i / n) % 1;
    for (const q of [0, 180]) line(c, arc(x, y, r * u, q - 38, q + 38), col, w * (1 - u * .5), (1 - u) * .9);
  }
}
/** Light falling from a spot w0 wide to one w1 wide. Half widths, in pixels. */
export function beam(c, x0, y0, w0, x1, y1, w1, { col = '#bcd0ff', a = .16, blur = 24 } = {}) {
  soft(c, poly([[x0 - w0, y0], [x0 + w0, y0], [x1 + w1, y1], [x1 - w1, y1]]), col, blur, a, { mode: 'screen' });
}
/** A pool of lamplight on a floor or table. */
export function pool(c, x, y, rx, { ry = rx * .24, col = '#f0c27a', a = .6 } = {}) {
  c.save();
  c.globalCompositeOperation = 'screen';
  c.translate(x, y);
  c.scale(1, ry / rx);
  glow(c, 0, 0, rx, col, a);
  c.restore();
}
/** The shape of a window thrown on a wall by the moon or the sun. */
export function windowLight(c, x, y, w, h, { skew = .32, col = '#8da2b4', a = .4, blur = 5, nx = 2, ny = 3, gap = 16 } = {}) {
  const cw = (w - gap * (nx - 1)) / nx, ch = (h - gap * (ny - 1)) / ny;
  for (let i = 0; i < nx * ny; i++) {
    const X = x + (i % nx) * (cw + gap), Y = y + Math.floor(i / nx) * (ch + gap), q = (px, py) => [px, py + (px - x) * skew];
    soft(c, poly([q(X, Y), q(X + cw, Y), q(X + cw, Y + ch), q(X, Y + ch)]), col, blur, a * (1 - .5 * i / (nx * ny)));
  }
}

// ---- layers
const kept = new Map(), spare = new Map();
/** Draws something that never changes only once. c.drawImage(once('my wall', W, H, g => ...), 0, 0). */
export function once(key, w, h, fn) {
  let cv = kept.get(key);
  if (!cv) {
    cv = createCanvas(w, h);
    fn(cv.getContext('2d'));
    if (kept.size > 23) kept.delete(kept.keys().next().value);
  } else kept.delete(key);
  kept.set(key, cv); // newest last
  return cv;
}
const borrow = (w, h) => {
  const list = spare.get(`${w} ${h}`) ?? [], cv = list.pop() ?? createCanvas(w, h), g = cv.getContext('2d');
  spare.set(`${w} ${h}`, list);
  g.reset();
  return [cv, g, () => list.push(cv)];
};
/** Draws fn(g) as one picture, then lays it down blurred (pixels) or see-through. Use g inside, not c. */
export function layer(c, { blur = 0, alpha: a = 1, mode } = {}, fn) {
  if (a <= 0) return;
  if (!blur && a >= 1 && !mode) { c.save(); fn(c); c.restore(); return; }
  const q = blur >= 5 ? 4 : blur >= 2.5 ? 3 : blur >= 1.5 ? 2 : 1, pad = Math.ceil(blur * 3 / q) * q; // blurred layers are drawn small, which is much faster
  const w = Math.ceil((W + pad * 2) / q), h = Math.ceil((H + pad * 2) / q), m = c.getTransform();
  let [cv, g, done] = borrow(w, h);
  g.setTransform(m.a / q, m.b / q, m.c / q, m.d / q, (m.e + pad) / q, (m.f + pad) / q);
  fn(g);
  if (blur) {
    const [cv2, g2, done2] = borrow(w, h);
    g2.filter = `blur(${blur / q}px)`;
    g2.drawImage(cv, 0, 0);
    g2.filter = 'none';
    done(); cv = cv2; done = done2;
  }
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha *= a;
  if (mode) c.globalCompositeOperation = mode;
  c.drawImage(cv, -pad, -pad, w * q, h * q);
  c.restore();
  done();
}

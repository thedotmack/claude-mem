// Things to draw: animals, rooms, furniture, food, screens, streets.
//
// Every part is called the same way: part(c, t, { options }). t is seconds (parts breathe, blink and wag by it). t and options may be left out.
// Place one with at(c, x, y, scale, part, t, { ... }), or in a room with put(c, cam, X, Y, Z, scale, part, t, { ... }).
// A part stands on 0,0, the middle of its foot. The ones marked * hang or fly, so 0,0 is their middle. Sizes are in units, wide by tall;
// a picture-filling animal is at scale 9 to 13. A function given as show, holds, inside or rider gets c, already moved to the right spot.
//
// Faces     face*(25 wide)  options: mood, look [x, y] -1..1, lid 0..1, pup 0..1 (pupils), brow (1 angry, -1 worried), mouth, blinks, w (line, 1.6)
//           mood: calm happy joy smug sleepy asleep angry sad worried shocked sick    mouth: flat smile smug joy o worry frown chew cat none
//           Two of a kind blink together, so give the second one t + 1.3.
//           Animals take these straight in their options. Things take face: 'happy' or face: { mood, look, ... }, and are plain without it.
//           eyes(c, {...})  mouth(c, kind, { x, y, s })  for building your own
// Animals   cat 60x78  dog 60x75   pose: sit stand walk crouch leap reach sleep peek dive   coat (COATS name, or { ...COATS.grey, ... })
//             tilt  ears 0..1 (laid back)  wag  pace (walking speed)  up (peek: how far out 0..1; leap, reach: degrees)  wiggle  collar  bite(c)
//             coats: ginger lion orange grey black tuxedo white tan brown golden spotted, for either animal
//           squirrel 80x88 { arms: rest up hold hush tap, holds, puff, phones, feet }   acorn 13x18   paw { pts, coat, w }
// Rooms     { pal, blur, cam, time: [h, m], day: 0..1 }   pal: night kitchen teal amber plum late day dawn   mixPal(a, b, u)
//           kitchen { window, clock, counter, door }  room { window, picture, shelf, clock }  desk {}, in a room, with deskCam() and DESK
//           den { y, zoom, dx, window, clock }: the easy one, no camera    table { y }: a front edge    overhead { y }: from above
//           outside { time: day dusk night blue, y, sun, go, ground: grass street }    pane* 300x370    clock* 50 { time, face, r }    door 124x217
//           Finish with grade(c, PAL.night.grade)
// Screens   computer 112x118 { face, show, off, cursor, spit, lean, col }   laptop 83x65 { typing, written, done, show }   keyboard 62x13 { typing }
//           browser 92x100 { w, h, gap, gapFill, show }   pointer 13x20 (tip at 0,0)   phone 25x48 { face, show, buzz, old }
//           blockHead blockPic blockText hatch (c, x0, y0, x1, y1): pieces of a web page
// Paper     envelope* 30x20 { wings, legs, face }  sheet 24x30 { show: text sound picture }  newspaper* 32x11  calendar 70x62 { crossed }
//           polaroid 80x98 { show }  book 32x42 { open, turn, show }  bubble* { w, h, tail, show: lines sound }  thought* 70x44  soundBars*
// Food      cup 52x39 { food, spoon }  pudding 56x80 { face, tub, col, squash }  mug 40x34 { face, steam }  bowl 56x33 { food, bits }  plate 64x12
//           spoon 12x58  cookie 52 { open, face }  carton 26x58 { bad, face }  steam  waft
// House     can 40x70 { lid, full }  bin 50x77 { door, xray, inside }  towels { w }  paperBall 14  box 40x30 { open }  gift 40x44 { open }
//           bag 62x34 { outline }  mic 26x44 { tilt, ring, cable }  lamp 48x120 { on, lean, desk }  plant 46x62 { droop }  weight 18x21  disc 30x5
// Outdoors  car 116x52 { go, rider, lights, col }  house 108x112 { col, roof, lit }  tree 70x104 { season }  tower 52x166  trafficLight 32x90 { light }
// Signs     star* { r, face }  heart* 36 { broken, beat }  musicNote* 12x20  badge* 26 { ok }  cloud* 200  snooze (from 0,0 upwards)
//
// Without a room: a computer fills the picture at 7, two side by side at 4.3, a browser at 9 to 11. For a big close-up pass a thinner w.
// In a room one unit is one centimetre at scale 1. That is right for animals, can, bin, box, mic, bag, lamp and door. Drawn bigger than life, so use
// about: computer .5, laptop .45, keyboard .7, book .6, phone .4, plant .8, calendar .7, plate .4, cup mug bowl pudding cookie .3.
import {
  W, H, INK, clamp, lerp, random, mix, alpha, darker, lighter, grad, radial,
  poly, smooth, oval, rr, arc, fluff, star5, sweep, moved, union, minus, overlap,
  shape, fill, line, inked, dash, clip, soft, shadow, glow, at, tip, Cam, quad, layer, once,
} from './draw.mjs';
import { Path2D } from './canvas.mjs';

// Called as part(c, t, options), and also as part(c) or part(c, options).
const part = fn => (c, t = 0, o = {}) => typeof t === 'object' ? fn(c, 0, t) : fn(c, t, o);
const RAD = Math.PI / 180, SIDES = [-1, 1];
const { sin, cos, abs, min, max, PI } = Math;
const each = (n, fn) => { for (let i = 0; i < n; i++) fn(i); };

const PAPER = '#fffaf0', PAPERSH = '#d5d9ea', CREAM = '#fff6e2', GOLD = '#ffd75e', CORAL = '#ff7d68', TEAL = '#5cc9c0', AMBER = '#ffb03a';
const STEEL = '#3b4a55', STEELSH = '#26323b', CASE = '#efe2c4', CASESH = '#c8b18c', MOUTH = '#7b2f3a';

// ============================================================ faces
export const MOODS = {
  calm: {},
  happy: { mouth: 'smile', pup: .8 },
  joy: { mouth: 'joy', pup: .75 },
  smug: { mouth: 'smug', lid: .35 },
  sleepy: { mouth: 'flat', lid: .5 },
  asleep: { mouth: 'flat', lid: 1 },
  angry: { mouth: 'flat', brow: 1, lid: .12 },
  sad: { mouth: 'frown', brow: -1, lid: .15, look: [0, .4] },
  worried: { mouth: 'worry', brow: -.7, pup: .5 },
  shocked: { mouth: 'o', pup: .25 },
  sick: { mouth: 'frown', brow: -.8, lid: .45 },
};
const feel = o => typeof o === 'string' ? MOODS[o] : { ...MOODS[o.mood], ...o };
// a blink every few seconds, so nothing ever stares; blinks: false turns it off
const lidNow = (t, { lid = 0, blinks = true }) => blinks && (t + 1.3) % 3.7 < .13 && t > 0 ? 1 : lid;

/** Two eyes around x, y. slit: a cat's upright pupils. skin: the colour of the lids. */
export function eyes(c, {
  x = 0, y = 0, gap = 7.4, rx = 5, ry = 5.6, look: [lx, ly] = [0, 0], lid = 0, pup = .6, brow = 0,
  white = '#fffdf0', skin = CASESH, slit = false, big = 1, w = 1.5,
} = {}) {
  for (const q of SIDES) {
    const ex = x + q * gap, E = oval(ex, y, rx, ry), px = ex + lx * rx * .42, py = y + ly * ry * .4;
    fill(c, E, lid > .98 ? skin : white);
    if (lid > .98) line(c, [[ex - rx * .85, y + ry * .1], [ex, y + ry * .55], [ex + rx * .85, y + ry * .1]], INK, w * 1.3);
    else {
      clip(c, E, () => {
        if (slit) fill(c, oval(px, py, rx * (.24 + .61 * pup), ry * .83), '#1c1020');
        else {
          fill(c, oval(px, py, rx * (.3 + .45 * pup) * big, ry * (.35 + .45 * pup) * big), '#1c1020');
          fill(c, oval(px - rx * .2, py - ry * .25, rx * .18), '#ffffff', .92);
          if (big > 1.2) fill(c, oval(px + rx * .26, py + ry * .3, rx * .08), '#ffffff', .8);
        }
        if (lid > 0) {
          const yy = y - ry - 1 + (2 * ry + 2) * lid;
          fill(c, rr(ex - rx - 2, y - ry - 3, ex + rx + 2, yy), skin);
          line(c, [[ex - rx - 1, yy], [ex + rx + 1, yy]], INK, w);
        }
      });
      line(c, E, INK, w);
    }
    if (brow) line(c, [[ex - q * rx, y - ry - 1.8 + brow * 2.6], [ex + q * rx, y - ry - 2.8 - brow * 1.6]], INK, w * 1.35);
  }
}
/** A mouth centred on x, y, about 10 wide. kind: flat smile smug joy o worry frown chew cat none. */
export function mouth(c, kind = 'flat', { x = 0, y = 0, s = 1, w = 1.6, chew = 0 } = {}) {
  const L = (...pts) => line(c, pts, INK, w / s);
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  if (kind === 'flat') L([-3.8, 0], [3.8, 0]);
  if (kind === 'smile') L([-5.5, -1.2], [0, 2.2], [5.5, -1.2]);
  if (kind === 'smug') L([-5, -1], [-1, 1.4], [3.6, 1], [7, -1.8]);
  if (kind === 'frown') L([-5, 1.4], [0, -1.4], [5, 1.4]);
  if (kind === 'worry') L([-6, .6], [-3, -1], [0, .8], [3, -1], [6, .6]);
  if (kind === 'cat') L([-4.6, -.4], [-2.2, .8], [0, -1.2], [2.2, .8], [4.6, -.4]);
  if (kind === 'chew') L([-4.5, chew * .4], [0, chew - .8], [4.5, chew * .4]);
  if (kind === 'o') shape(c, oval(0, .8, 2.8, 3.5), MOUTH, null, { w: w / s });
  if (kind === 'joy') {
    const m = smooth([[-6.5, -1.6], [0, -.8], [6.5, -1.6], [4, 4.6], [-4, 4.6]], { k: .4 });
    fill(c, m, MOUTH);
    clip(c, m, () => fill(c, oval(0, 5.2, 3.6, 2.6), '#f08a80'));
    line(c, m, INK, w / s);
  }
  c.restore();
}
/** A face to put on anything, 25 wide, centred between the eyes. Takes a mood and/or look, lid, pup, brow, mouth. */
export const face = part((c, t, o) => {
  const { x = 0, y = 0, s = 1, mouth: m = 'flat', w, ...f } = feel(o);
  at(c, x, y, s, () => {
    eyes(c, { ...f, w, lid: lidNow(t, f) });
    mouth(c, m, { y: 10, w, chew: 1.5 * abs(sin(t * 11)) });
  });
});

// ============================================================ animals
export const COATS = {
  ginger: { fur: '#f0cd94', shade: '#cd9c62', light: '#fbeccb', dark: '#b98148', ear: '#e08a7c', nose: '#e08a7c', eye: '#ffe98f', ruff: '#e0b071' },
  lion: { fur: '#f0cd94', shade: '#cd9c62', light: '#fbeccb', dark: '#b98148', ear: '#e08a7c', nose: '#e08a7c', eye: '#ffe98f', ruff: '#e0b071', mane: true,
    tail: 'puff' },
  orange: { fur: '#eda04f', shade: '#c4732f', light: '#fdeccd', dark: '#a9592a', ear: '#f0a08c', nose: '#d9705f', eye: '#d8ec9a', ruff: '#f4b56e' },
  grey: { fur: '#a9b2c4', shade: '#7c859e', light: '#e6eaf2', dark: '#5e6681', ear: '#e0a3a3', nose: '#c97a7f', eye: '#ffe07a', ruff: '#c2cad8' },
  black: { fur: '#4d4660', shade: '#332c45', light: '#76708c', dark: '#332c45', ear: '#a86f80', nose: '#c08090', eye: '#d9f07a', ruff: '#5d5673',
    stripes: false },
  tuxedo: { fur: '#4d4660', shade: '#332c45', light: '#fbf7ee', dark: '#4d4660', ear: '#c98a92', nose: '#e39a9a', eye: '#d9f07a', ruff: '#5d5673',
    stripes: false },
  white: { fur: '#fbf5e8', shade: '#d5cfd8', light: '#ffffff', dark: '#e3dbdc', ear: '#f2b0a8', nose: '#e8938c', eye: '#a9dcf0', ruff: '#ffffff',
    stripes: false },
  tan: { fur: '#e3ac6b', shade: '#b97d44', light: '#fbe9cb', dark: '#8a5230' },
  brown: { fur: '#a56b45', shade: '#7a4a30', light: '#ecc9a0', dark: '#5f3826' },
  golden: { fur: '#f2c26a', shade: '#cf9440', light: '#fff0cc', dark: '#d79a45' },
  spotted: { fur: '#fbf6ea', shade: '#d3ccd6', light: '#ffffff', dark: '#54465c', patch: '#54465c' },
};
// what makes one animal look different from another
const KINDS = {
  cat: { coat: 'ginger', ears: 'point', snout: 0, tail: 'slim', slit: true, stripes: true, whiskers: true, wag: 1, leg: 6.4 },
  dog: { coat: 'tan', ears: 'flop', snout: 1, tail: 'flag', slit: false, stripes: false, whiskers: false, wag: 3.4, leg: 7.2, white: '#fffdf4' },
};
const limb = (c, k, pts, { w = k.leg, far = false, paw = true } = {}) => {
  inked(c, pts, far ? k.shade : k.fur, w);
  if (paw) shape(c, oval(...pts.at(-1), w * .72, w * .52), far ? mix(k.light, k.shade, .3) : k.light);
};
/** A bare arm and paw along some points, for reaching in from outside the picture. coat: as for cat. */
export const paw = part((c, t, { pts = [[-60, 6], [-28, 2], [-3, 0]], coat = 'ginger', w = 11 } = {}) => {
  const [x, y] = pts.at(-1);
  limb(c, { ...COATS.ginger, ...(COATS[coat] ?? coat) }, pts, { w });
  for (const i of SIDES) line(c, [[x + w * .3, y + i * w * .16], [x + w * .62, y + i * w * .16]], INK, 1);
});
function tail(c, k, pts, r = 9.5) {
  const [x, y] = pts.at(-1);
  if (k.tail === 'none') return;
  if (k.tail === 'puff') {
    inked(c, pts, k.fur, 5.2);
    shape(c, fluff(x, y, r * .8, r, { n: 11, b: r * .2, seed: 3 }), k.ruff ?? k.light, k.dark, { off: [-2, -3] });
  } else {
    const w = k.tail === 'flag' ? [4.6, 4.8, 3.6, 1.4] : [3.4, 3, 2.9, 2.7], n = pts.length - 1;
    const p = sweep(pts.map(([a, b], i) => { const u = i / n * 3, j = min(2, Math.floor(u)); return [a, b, lerp(w[j], w[j + 1], u - j)]; }));
    shape(c, p, k.fur, k.shade, { off: [-1.4, -1.6] });
    if (k.stripes || k.tail === 'flag') {
      clip(c, p, () => fill(c, oval(x, y, 7, 7), k.tail === 'flag' ? k.light : k.dark));
      line(c, p);
    }
  }
}
const FACE = {
  cat: ch => [[0, -15.5], [11, -13.5], [17, -4], [15.5, 6 + ch], [8, 13.5 + ch], [0, 15 + ch], [-8, 13.5 + ch], [-15.5, 6 + ch], [-17, -4], [-11, -13.5]],
  dog: ch => [[0, -17], [10, -15.5], [15.5, -7], [15, 3], [11.5, 11 + ch], [6, 16 + ch], [0, 17.5 + ch], [-6, 16 + ch], [-11.5, 11 + ch], [-15, 3],
    [-15.5, -7], [-10, -15.5]],
};
function head(c, k, t, x, y, o) {
  const { look = [0, 0], pup = .6, brow = 0, mouth: m = 'flat', tilt = 0, ears = 0, bite } = o, [lx, ly] = look;
  const ch = m === 'chew' ? 2.2 * abs(sin(t * 11)) : 0, dog = k.snout > 0, tongue = k.tongue ?? (dog && m === 'joy');
  at(c, x, y, { rot: tilt }, () => {
    if (k.ruff && k.mane) shape(c, fluff(0, 3, 21, 19, { n: 17, b: 3.2, seed: 5 }), k.ruff, k.dark, { off: [-3, -4] });
    const flop = q => { // hanging ears; ears > 0 lifts them
      const e = ears * 9, p = smooth([[q * 8, -15], [q * 16, -15 - e * .5], [q * 22.5, -6 - e], [q * 22, 6 - e], [q * 17.5, 9.5 - e], [q * 14.5, 3 - e * .6],
        [q * 13, -6]]);
      shape(c, p, k.dark, darker(k.dark, .3), { off: [-1.8, -2.2] });
    };
    if (k.ears === 'point') for (const q of SIDES) {
      const e = 8 * ears;
      shape(c, poly([[q * 5.5, -12], [q * (16 + e), -27 + e], [q * 18.3, -6]]), k.fur);
      fill(c, poly([[q * 9, -12.5], [q * (15 + e), -22 + e], [q * 16.3, -9]]), k.ear);
    }
    if (k.ears === 'round') for (const q of SIDES) {
      shape(c, oval(q * 13.5, -13.5, 6.4), k.fur, k.shade, { off: [-1.6, -1.6] });
      fill(c, oval(q * 13.5, -13.2, 3.4), k.ear);
    }
    if (!k.mane && !dog) for (const q of SIDES) shape(c, poly([[q * 13, 1], [q * 20.4, 5], [q * 16.6, 7], [q * 18.4, 11], [q * 9, 13]]), k.fur, k.shade,
      { off: [-.6, -2] }); // cheeks
    const f = smooth(FACE[dog ? 'dog' : 'cat'](ch));
    shape(c, f, k.fur, k.shade, { off: [-2, -2.5] });
    if (k.patch) clip(c, f, () => { fill(c, oval(8 + lx * 2, -4, 8.4, 9.6), k.patch); }), line(c, f);
    if (k.ears === 'flop') SIDES.forEach(flop);
    c.save();
    c.translate(lx * 2.4, ly * 1.6);
    if (k.stripes) for (const i of [-1, 0, 1]) line(c, [[i * 3.2, -14], [i * 2.6, -9.5]], k.dark, 1.7);
    if (dog) clip(c, moved(f, -lx * 2.4, -ly * 1.6), () => fill(c, [[0, -20], [2.6, -12], [3.4, -2], [-3.4, -2], [-2.6, -12]], k.light));
    else fill(c, oval(0, 7.4 + ch * .5, 8.2, 5.6), k.light);
    eyes(c, {
      y: dog ? -3.4 : -2.2, gap: 7.4, rx: dog ? 4.5 : 4.9, ry: 5.4, look, pup, brow, slit: k.slit, big: 1.12,
      lid: lidNow(t, o), white: k.white ?? k.eye, skin: dog || o.lid === 1 || lidNow(t, o) === 1 ? k.fur : k.shade,
    });
    const mk = { flat: 'cat', smile: 'cat', smug: 'cat' }[m] ?? m, wide = m === 'flat' ? 1 : 1.3;
    if (dog) {
      c.translate(lx * 1.6 * k.snout, ly);
      shape(c, smooth([[0, 1], [6, 2.4], [9.4, 7.4], [7, 12.6 + ch], [0, 14.6 + ch], [-7, 12.6 + ch], [-9.4, 7.4], [-6, 2.4]]), k.light,
        mix(k.light, k.shade, .5), { off: [-1.4, -1.6], w: 1.3 });
      if (tongue) shape(c, smooth([[-3, 10], [3, 10], [3.6, 16.5 + sin(t * 14)], [0, 19 + sin(t * 14)], [-3.6, 16.5 + sin(t * 14)]], { k: .4 }), '#f08a80',
        '#d3685f', { off: [-1, -1.2], w: 1.3 });
      if (m === 'o') mouth(c, 'o', { y: 11 });
      else { line(c, [[0, 6], [0, 8.8]], INK, 1.4); mouth(c, mk === 'joy' ? 'cat' : mk, { y: 9.6 + ch * .6, s: wide, w: 1.4, chew: ch }); }
      shape(c, smooth([[-4.4, 2.6], [0, 1.2], [4.4, 2.6], [2.6, 6], [0, 7], [-2.6, 6]]), '#3a2430', null, { w: 1.2 });
      fill(c, oval(-1.4, 3, 1.3, .8), '#ffffff', .55);
    } else {
      fill(c, smooth([[-2.4, 3.6], [2.4, 3.6], [0, 6.2]], { k: .8 }), k.nose);
      mouth(c, mk, { y: m === 'o' ? 10 : 9.4 + ch * .4, s: wide, w: 1.45, chew: ch });
    }
    if (k.whiskers) for (const q of SIDES) for (const i of SIDES) line(c, [[q * 9, 6.5 + i * 1.2], [q * 21, 6 + i * 4 + lx]], '#fff6e2', .9, .9);
    if (bite) at(c, 0, 10.6 + ch, 1, bite);
    c.restore();
  });
}
const collar = (c, k, x, y, rx, rot = 0) => k.collar && at(c, x, y, { rot }, () => {
  inked(c, [[-rx, -1.4], [0, 1.6], [rx, -1.4]], k.collar, 3.4, 1.4);
  shape(c, oval(0, 5, 2.6), GOLD, null, { w: 1.2 });
});
const POSES = {
  sit(c, k, t, o) {
    const a = sin(t * 2.6 * k.wag) * o.wag, br = sin(t * 3) * .5, dog = k.snout > 0;
    shadow(c, 0, 0, 27);
    tail(c, k, dog ? [[12, -5], [23, -7], [31, -16 - a * 2], [33 + a * 5, -28 - abs(a)]] : [[12, -6], [25, -5], [34, -12 - a * 2], [37 + a * 3, -24 - a * 3]]);
    shape(c, smooth([[0, -40], [10, -37 - br], [14, -24], [19, -10], [17, -1], [0, 1], [-17, -1], [-19, -10], [-14, -24], [-10, -37 - br]]), k.fur, k.shade,
      { off: [-4, -3] });
    fill(c, [[0, -36], [6, -28], [6, -12], [0, -6], [-6, -12], [-6, -28]], k.light);
    for (const q of SIDES) limb(c, k, [[q * 5.5, -26], [q * 6, -12], [q * 6.5, -2]], { w: k.leg + .6 });
    collar(c, k, 0, -33.6, 9.6);
    head(c, k, t, 0, -50 - br, o);
  },
  sleep(c, k, t, o) {
    const br = sin(t * 1.7) * .8, b = smooth([[-27, -4], [-29, -13], [-21, -23 - br], [-6, -28 - br], [10, -26 - br], [23, -19], [29, -9], [26, -1], [0, 1],
      [-22, 0]]);
    shadow(c, 0, 0, 33);
    shape(c, b, k.fur, k.shade, { off: [-4, -4] });
    if (k.stripes) for (const i of [-1, 0, 1]) line(c, [[-6 + i * 7, -26.6 - br + abs(i)], [-5 + i * 6.4, -20.5 - br]], k.dark, 2);
    if (k.patch) clip(c, b, () => fill(c, oval(-8, -26, 11, 9), k.patch)), line(c, b);
    head(c, k, t, 15, -15.5 - br * .4, { ...o, lid: 1, tilt: 8 + (o.tilt ?? 0) });
    tail(c, k, [[-25, -7], [-20, -1], [-6, -1.5], [6, -3]], 6);
  },
  side(c, k, t, o, { ang = 0, crouch = 0, air = false, hang = false }) {
    const w = t * 12 * o.pace, walking = o.pace > 0, dog = k.snout > 0, hx = o.wiggle * 2.2 * sin(t * 26), A = ang * RAD, sw = sin(t * 5 * k.wag) * 3 * o.wag;
    const hy = -19 + crouch * 7 - (walking ? abs(sin(w)) * 1.2 : 0);
    const R = (x, y) => [hx + x * cos(A) + y * sin(A), hy - x * sin(A) + y * cos(A)]; // along the tilted body
    if (!hang) shadow(c, 12, 0, 30);
    tail(c, k, dog ? [R(-8, -4), R(-15, -12), R(-20 + sw, -22), R(-17 + sw * 2, -32)] : [R(-8, -2), R(-19, -8), R(-25 + sw, -21), R(-22 + sw * 1.7, -33)]);
    const leg = (x, ph, hind, far) => {
      const top = R(x, 3), q = R(30, 4), e = far ? 4 : 0;
      if (air && hind) return limb(c, k, hang ? [top, R(x - 9, 8), R(x - 19, 11 + e)] : [top, [top[0] - 3, top[1] * .5], [top[0] - 1 + e * .75, -2]], { far });
      if (air) return limb(c, k, [q, [q[0] + 11, q[1] - 3 - e], [q[0] + 23, q[1] - 5 - e * 1.6]], { far });
      const s = walking ? sin(w + ph) : 0, up = walking ? max(0, cos(w + ph)) * 4 : 0;
      limb(c, k, [top, [top[0] + s * 3, top[1] * .5], [top[0] + s * 8, -2 - up]], { far });
    };
    if (!air) leg(26, PI, false, true);
    leg(-1, 0, true, true);
    const body = smooth([R(-9, -3), R(-4, -10), R(10, -9 + crouch * 2), R(26, -11), R(33, -3), R(28, 6 + k.snout * 1.5), R(12, 7), R(-4, 7)]);
    shape(c, body, k.fur, k.shade, { off: [-1, -5] });
    if (k.patch) clip(c, body, () => fill(c, oval(...R(4, -8), 9, 7), k.patch)), line(c, body);
    if (k.stripes) for (const i of [0, 1, 2]) line(c, [R(3 + i * 6, -8.6), R(3.4 + i * 6, -3.6)], k.dark, 1.8);
    if (!air) leg(24, 0, false, false);
    leg(-3, PI, true, false);
    const [x, y] = R(36, (dog ? -16 : -12) + crouch * 4);
    collar(c, k, x - 3, y + 15, 9, -12);
    head(c, k, t, x, y, o);
    if (air) { leg(26, 0, false, true); leg(24, 0, false, false); }
  },
  stand(c, k, t, o) { POSES.side(c, k, t, { ...o, pace: 0 }, {}); },
  walk(c, k, t, o) { POSES.side(c, k, t, o, {}); },
  crouch(c, k, t, o) { POSES.side(c, k, t, { ...o, pace: 0 }, { crouch: 1 }); },
  leap(c, k, t, o) { POSES.side(c, k, t, { ...o, pace: 0 }, { ang: o.up ?? 32, air: true, hang: true }); },
  reach(c, k, t, o) { POSES.side(c, k, t, { ...o, pace: 0 }, { ang: o.up ?? 48, air: true }); },
  peek(c, k, t, o) {
    const u = o.up ?? 1;
    clip(c, rr(-60, -90, 60, 0), () => head(c, k, t, 0, 26 - 41 * u, o));
    if (u > .5) for (const q of SIDES) {
      shape(c, oval(q * 13, -.5, 5.2, 4.2), k.light);
      for (const i of SIDES) line(c, [[q * 13 + i * 1.7, -.5], [q * 13 + i * 1.7, 2.4]], INK, 1);
    }
  },
  dive(c, k, t, o) {
    const a = sin(t * 3.1 * k.wag) * o.wag, w = sin(t * 6.2) * .8 * o.wag;
    shape(c, smooth([[w, -26], [12 + w, -23], [17, -10], [15, 3], [6, 6], [-6, 6], [-15, 3], [-17, -10], [-12 + w, -23]]), k.fur, k.shade, { off: [-4, -3] });
    fill(c, [[w, -25], [3, -12], [0, 0], [-3, -12]], mix(k.fur, k.shade, .5));
    for (const q of SIDES) {
      shape(c, smooth([[q * 9, -8], [q * 18, -5], [q * 20, 4], [q * 17, 13], [q * 11, 14], [q * 8, 5]]), k.fur, k.shade, { off: [-2, -3] });
      shape(c, oval(q * 14, 13, 5, 4.2), k.light);
      for (const i of SIDES) line(c, [[q * 14 + i * 1.6, 13], [q * 14 + i * 1.6, 16]], INK, 1);
    }
    if (k.snout) tail(c, k, [[w, -14], [a * 3, -24], [a * 7, -34], [a * 12, -42]]);
    else tail(c, k, [[w, -12], [a * 1, 2], [a * 3, 16], [a * 8, 30], [a * 12, 40]], 10.5);
  },
};
/**
 * An animal, about 60 wide and 78 tall. pose: sit stand walk crouch leap reach sleep, all standing on 0,0 and facing right,
 * or peek and dive: head up over an edge, or rump up out of one, with 0,0 on the middle of that edge (draw it after the thing it's in).
 */
const pet = kind => part((c, t, o) => {
  const { pose = 'sit', coat = KINDS[kind].coat, wag = 1, pace = 1, wiggle = 0, collar, ...f } = feel(o);
  const k = { ...KINDS[kind], ...COATS[KINDS[kind].coat], patch: null, ...(COATS[coat] ?? coat), collar };
  POSES[pose](c, k, t, { ...f, wag, pace, wiggle });
});
export const cat = pet('cat');
export const dog = pet('dog');
const SQ = { fur: '#dd7a3e', shade: '#ad5227', light: '#fbe6c4', dark: '#bb622e', plume: '#ea9450', leg: 5.4 };
export const acorn = part((c, t, { s = 1, tilt = 0 } = {}) => at(c, 0, 0, { s, rot: tilt }, () => {
  shape(c, smooth([[-5.4, -10], [5.4, -10], [4.6, -4.5], [0, .4], [-4.6, -4.5]], { k: .55 }), '#d8a04a', '#a97228', { off: [-1.6, -1], w: 1.3 });
  shape(c, smooth([[-6.6, -9], [-5.6, -13.6], [0, -15.6], [5.6, -13.6], [6.6, -9], [0, -7.6]], { k: .55 }), '#8a5a35', '#643c20', { off: [-1.6, -.6], w: 1.3 });
  line(c, [[0, -15.4], [1.2, -18.4]], INK, 2.2);
}));
/**
 * Sits facing us, 80 wide, 88 tall. arms: rest up hold hush tap. holds: a function that draws what is in its paws (an acorn unless told).
 * puff: 0..1 fluffs the tail up in fright. phones: headphones.
 */
export const squirrel = part((c, t, o) => {
  const { arms = 'rest', holds = g => acorn(g, 0, { s: .9 }), tap = 0, wag = 1, puff = 0, phones = false, coat, feet = true, ...f } = feel(o);
  const k = { ...SQ, ...coat }, { look = [0, 0], pup = .7, brow = 0, mouth: m = 'flat', tilt = 0, ears: e = 0 } = f, [lx, ly] = look;
  const br = sin(t * 3) * .5, sw = sin(t * 2.3) * wag, chewing = m === 'chew', ch = chewing ? abs(sin(t * 20)) * 1.4 : 0, side = chewing ? sin(t * 20) * 4 : 0;
  if (feet) shadow(c, 8, 0, 34);
  // the tail
  const spine = [[9, -5, 7], [20, -6, 9], [30, -15, 11.5], [34, -31, 13.5], [31, -48, 14.5], [28, -64, 14], [34, -78, 11.5], [45, -82, 8.5],
    [53, -75, 5.5]].map(([x, y, r], i) => {
    const u = min(1, i / 6);
    return [x + sw * u * u * 7, y, r * (1 + .28 * puff * u)];
  });
  const mid = spine.map(([x, y]) => [x, y]), { plume } = k;
  shape(c, union(...spine.map(([x, y, r], i) => fluff(x, y, r, r * 1.02, { n: 8, b: r * .2, turn: i * .55, seed: 20 + i }))), plume, k.dark, { off: [-4, -3] });
  line(c, mid.slice(1, -1), mix(plume, '#ffd9a8', .4), 7);
  line(c, mid.slice(2, 7), mix(plume, '#ffe3c0', .75), 2.4);
  for (const i of [3, 4, 5]) line(c, [[mid[i][0] - 3, mid[i][1] + 7], [mid[i][0] - 7, mid[i][1] + 2], [mid[i][0] - 9, mid[i][1] - 4]], k.dark, 1.5);
  // the body
  shape(c, smooth([[0, -42 - br], [9, -38 - br], [14.5, -24], [20, -10], [17, -1], [0, 1], [-17, -1], [-20, -10], [-14.5, -24], [-9, -38 - br]]), k.fur,
    k.shade, { off: [-3.5, -3] });
  fill(c, [[0, -38], [8, -28], [10.5, -13], [6, -3], [-6, -3], [-10.5, -13], [-8, -28]], k.light);
  if (feet) for (const q of SIDES) shape(c, smooth([[q * 5, -4], [q * 13, -6], [q * 22, -2.6], [q * 21, 1.6], [q * 6, 1.6]]), k.fur, k.shade,
    { off: [-1, -2] });
  // the head
  at(c, 0, -51 - br, { rot: tilt }, () => {
    for (const q of SIDES) {
      const x = q * (13 + 9 * e), y = -32 + 13 * e;
      shape(c, smooth([[q * 4, -12], [q * 8, -24 + 5 * e], [x, y], [q * (18.5 + 3 * e), -20 + 8 * e], [q * 17, -8]], { k: .32 }), k.fur, k.shade,
        { off: [-1.6, -1.6] });
      fill(c, smooth([[q * 9, -14], [q * 11.4, -22 + 5 * e], [q * (13 + 7 * e), -26 + 11 * e], [q * (16 + 2 * e), -18 + 7 * e], [q * 15, -11]], { k: .4 }),
        '#f6b48f');
      for (const j of [-1, 0, 1]) line(c, [[x - q * .4, y + 2], [x + j * 2.2 + q * 2 * e, y - 4.6]]);
    }
    const l = max(0, side), r = max(0, -side);
    const fc = smooth([[0, -17], [10.5, -15.5], [16.5, -7], [20 + r, 5], [15.5 + r * .7, 13.5 + ch], [6, 17 + ch], [0, 17.4 + ch], [-6, 17 + ch],
      [-15.5 - l * .7, 13.5 + ch], [-20 - l, 5], [-16.5, -7], [-10.5, -15.5]]);
    shape(c, fc, k.fur, k.shade, { off: [-2.2, -2.6] });
    clip(c, fc, () => {
      c.translate(lx * 2.2, ly * 1.6);
      for (const q of SIDES) fill(c, oval(q * 10.5, 10 + ch * .6, 9.5, 7.4), k.light);
      fill(c, oval(0, 11 + ch * .6, 9, 8), k.light);
      fill(c, [[0, -19], [2.6, -12], [0, -5], [-2.6, -12]], k.shade);
    });
    c.save();
    c.translate(lx * 2.2, ly * 1.6);
    for (const q of SIDES) fill(c, oval(q * 8.2, -2, 7, 7.7), k.light);
    eyes(c, { y: -2, gap: 8.2, rx: 5.5, ry: 6.3, look, pup, brow, big: 1.24, white: '#fffdf4', lid: lidNow(t, f), skin: mix(k.fur, k.light, .25) });
    shape(c, smooth([[-2.7, 5.2], [2.7, 5.2], [0, 8.2]], { k: .8 }), '#7a3440', null, { w: 1.1 });
    if (m === 'o') mouth(c, 'o', { y: 11.8 });
    else if (['frown', 'worry'].includes(m)) mouth(c, m, { y: 12 });
    else {
      for (const q of SIDES) shape(c, rr(0, 10.2 + ch * .5, q * 2.7, 15 + ch * .8, .9), '#fffdf4', null, { w: 1.15 });
      mouth(c, 'cat', { y: 10.4, s: m === 'flat' || chewing ? 1.15 : 1.45 });
    }
    for (const q of SIDES) for (const i of SIDES) line(c, [[q * 9, 9 + i * 1.2], [q * 22, 8 + i * 4 + lx]], '#fff6e2', .9, .9);
    c.restore();
    if (phones) {
      const col = phones === true ? CORAL : phones, b = new Path2D(), pad = new Path2D();
      b.moveTo(-19.5, -2); b.bezierCurveTo(-21, -31, 21, -31, 19.5, -2);
      pad.moveTo(-10, -20.5); pad.bezierCurveTo(-5, -24.4, 5, -24.4, 10, -20.5);
      inked(c, b, STEEL, 4.6, 1.4);
      line(c, pad, col, 4.6);
      for (const q of SIDES) {
        shape(c, rr(q * 16.5, -8.5, q * 23, 8.5, 3.2), STEEL, STEELSH, { off: [-1.4, -2] });
        shape(c, rr(q * 21, -6.5, q * 25.6, 6.5, 2.2), col, true, { off: [-1, -2], w: 1.4 });
      }
    }
  });
  // the arms
  const hand = (x, y, r = 4.4) => {
    shape(c, oval(x, y, r * 1.15, r * .85), k.light);
    for (const i of SIDES) line(c, [[x + i * r * .36, y + r * .05], [x + i * r * .36, y + r * .7]], INK, 1);
  };
  const arm = (q, pts) => limb(c, k, pts.map(([x, y]) => [q * x, y]), { paw: false });
  if (arms === 'hold') {
    for (const q of SIDES) arm(q, [[12.5, -29], [14, -23], [7.5, -26]]);
    at(c, 0, -21, 1, holds);
    for (const q of SIDES) hand(q * 6.6, -27);
  } else for (const q of SIDES) {
    if (arms === 'up') { arm(q, [[12, -31], [21, -36], [24, -49]]); shape(c, oval(q * 24.4, -51, 4, 4.8), k.light); }
    else if (arms === 'hush') { arm(q, [[12, -31], [15, -34], [8, -38]]); hand(q * 6.6, -39); }
    else if (arms === 'tap' && q < 0) { arm(q, [[12, -31], [19 + 2 * tap, -27 - tap], [22.5 + 4 * tap, -37]]);
      shape(c, oval(-23.5 - 4 * tap, -38.6, 4.8, 4), k.light); }
    else { arm(q, [[12, -31], [13.5, -23], [6.5, -18.5]]); hand(q * 5, -18); }
  }
});

// ============================================================ rooms
/** Colours for every room, table and street here. Any name works in any place. PAL.night.grade goes to grade(c, ...) as it is. */
export const PAL = {
  night: {
    wall: '#1f3a8a', wall2: '#16296b', stripe: '#27449a', tile: '#2b4a9e', grout: '#1a3079', trim: '#7f93cf', sky: '#0b1648', sky2: '#1a2f78',
    floor: '#3557ad', floor2: '#203c8c', wood: '#3b4f9e', wood2: '#22326f', front: '#27428f', side: '#182c6d', day: 0,
      grade: { col: '#050a2e', v: .62, top: .72 },
  },
  kitchen: { // warm yellow daylight
    wall: '#e2a94f', wall2: '#c07f2f', stripe: '#ecb862', tile: '#f3d9a4', grout: '#c99f5c', trim: '#f6e7c8', sky: '#7cc4ea', sky2: '#c9ecf4',
    floor: '#f6e3bd', floor2: '#cf8f5a', wood: '#b5683c', wood2: '#7d3f27', front: '#a9584a', side: '#7d3a37', day: 1,
      grade: { col: '#3a1608', v: .45, top: .45 },
  },
  teal: {
    wall: '#157a73', wall2: '#0a4a48', stripe: '#1b8a82', tile: '#1b8a82', grout: '#0f5f5a', trim: '#7fc9ba', sky: '#06292f', sky2: '#0c4350',
    floor: '#1d6d66', floor2: '#145650', wood: '#b96f4c', wood2: '#8a4c38', front: '#8a4c38', side: '#6d3a2f', day: 0,
      grade: { col: '#02201f', v: .6, top: .68 },
  },
  amber: {
    wall: '#f2b45c', wall2: '#dd9138', stripe: '#f7c274', tile: '#fbe0ae', grout: '#d9a45c', trim: '#fff0cf', sky: '#7fd0dd', sky2: '#c9efe6',
    floor: '#d98a52', floor2: '#c17443', wood: '#2f8f86', wood2: '#1f6f69', front: '#1f6f69', side: '#175551', day: 1,
      grade: { col: '#7a3a10', v: .4, top: .55 },
  },
  plum: {
    wall: '#7b2650', wall2: '#3a0f38', stripe: '#8d3059', tile: '#8d3059', grout: '#5a1a44', trim: '#d99a86', sky: '#141a52', sky2: '#2a2a70',
    floor: '#8a4656', floor2: '#6c2c42', wood: '#c06a45', wood2: '#9c4c38', front: '#6c2c33', side: '#4a1a2a', day: 0,
      grade: { col: '#1c0616', v: .55, top: .62 },
  },
  late: {
    wall: '#3b2358', wall2: '#150b30', stripe: '#46295f', tile: '#46295f', grout: '#2a1746', trim: '#8a7299', sky: '#2a3a86', sky2: '#3f4f9a',
    floor: '#54406e', floor2: '#3b2a55', wood: '#6d425c', wood2: '#54304e', front: '#35203c', side: '#251430', day: 0,
      grade: { col: '#100620', v: .6, top: .6 },
  },
  day: {
    wall: '#f3b458', wall2: '#e08a3a', stripe: '#f8c878', tile: '#fbdca4', grout: '#d9a052', trim: '#fff0cf', sky: '#8fd0ee', sky2: '#c9ecf6',
    floor: '#e8a868', floor2: '#cf8450', wood: '#c86a48', wood2: '#a34d3b', front: '#7a3336', side: '#5a2430', day: 1,
      grade: { col: '#7a2f1c', v: .4, top: .6 },
  },
  dawn: {
    wall: '#c9687f', wall2: '#5b3d86', stripe: '#d67a8c', tile: '#e6a3a0', grout: '#b56a7e', trim: '#f3c9c0', sky: '#8a5a9e', sky2: '#f2a07c',
    floor: '#e8b0a8', floor2: '#a85a78', wood: '#8a4a62', wood2: '#5a2c4a', front: '#7a4060', side: '#54284a', day: .5,
      grade: { col: '#2a1040', v: .5, top: .6 },
  },
};
/** A palette part of the way from one to another, for a night that turns into morning. */
export const mixPal = (a, b, u) => {
  const p = PAL[a] ?? a, q = PAL[b] ?? b;
  return Object.fromEntries(Object.keys(p).map(k =>
    [k, k === 'grade' ? { col: mix(p.grade.col, q.grade.col, u), v: lerp(p.grade.v, q.grade.v, u), top: lerp(p.grade.top, q.grade.top, u) }
    : k === 'day' ? lerp(p.day, q.day, u) : mix(p[k], q[k], u)]));
};
const pal = p => PAL[p] ?? p ?? PAL.night;
const moon = (c, x, y, r) => {
  fill(c, oval(x, y, r * 1.55), '#ffe9a8', .14);
  fill(c, oval(x, y, r), '#ffefc0');
  fill(c, oval(x - r * .32, y - r * .2, r * .19), '#ecd394');
  fill(c, oval(x + r * .32, y + r * .32, r * .26), '#ecd394');
};
/** A window in a wall, centred. day: 0 moon and stars, 1 sun, anything between is sunrise. Needs its size: w and h are half widths. */
export const pane = part((c, t, { w = 150, h = 185, pal: P, day } = {}) => {
  const p = pal(P), d = day ?? p.day, r = rr(-w, -h, w, h), R = random(4), b = w * .1;
  fill(c, r, grad(c, 0, -h, 0, h, [p.sky, p.sky2]));
  clip(c, r, () => {
    if (d < 1) {
      each(20, i => { const x = R(-1, 1) * w, y = R(-1, 1) * h;
        fill(c, oval(x, y, R(.008, .024) * w), '#fff6d8', (.4 + .6 * abs(sin(t * 1.3 + i))) * (1 - d)); });
      moon(c, w * .28, -h * .28 + d * h * 2.6, w * .33);
    }
    if (d > 0) {
      const y = h * 1.7 - d * h * 1.55;
      fill(c, oval(w * .27, y, w * .5), '#ffe58a', .4);
      fill(c, oval(w * .27, y, w * .33), '#fff0a8');
      for (const [i, x, yy, s] of [[0, -.45, .55, 1], [1, .5, -.4, .7]]) fill(c,
        fluff((x + .06 * sin(t * .5 + i)) * w, yy * h, w * .55 * s, w * .2 * s, { n: 8, b: w * .08 * s, seed: i }), '#fffdf5', d);
    }
  });
  for (const l of [[[0, -h], [0, h]], [[-w, 0], [w, 0]]]) { line(c, l, INK, b * 1.25); line(c, l, p.trim, b * .8); }
  line(c, r, INK, b * 2.2);
  line(c, r, p.trim, b * 1.7);
  const sill = rr(-w * 1.17, h, w * 1.17, h + b * 1.7);
  fill(c, sill, p.trim);
  line(c, sill, INK, max(3, b * .28));
});
/** A round wall clock, 50 across, centred. time: [hours, minutes]. */
export const clock = part((c, t, { time: [h, m] = [10, 10], col = CORAL, face: f, r = 25 } = {}) => {
  const hand = (a, len, w) => line(c, [[0, 0], [sin(a) * r * len, -cos(a) * r * len]], INK, r * w);
  fill(c, oval(r * .05, r * .1, r * 1.1), '#050a24', .35);
  fill(c, oval(0, 0, r), '#fff6de');
  line(c, oval(0, 0, r), INK, r * .16);
  line(c, oval(0, 0, r * .97), col, r * .1);
  each(12, i => { const a = i * PI / 6, s = sin(a) * r, k = -cos(a) * r; line(c, [[s * .72, k * .72], [s * .82, k * .82]], INK, r * (i % 3 ? .055 : .09)); });
  hand((h % 12 + m / 60) * PI / 6, .42, .11);
  hand(m * PI / 30, .64, .075);
  fill(c, oval(0, 0, r * .08), col);
  if (f) face(c, t, { s: r / 27, y: -r * .16, ...feel(f) });
});
const floorTo = (c, cam, fn) => { const y = cam.p(0, 0, BACK)[1]; clip(c, rr(-400, y, W + 400, H + 500), () => fn(y)); };
const BACK = 2.3;
const skirting = (c, cam, p) => {
  const y = cam.p(0, 0, BACK)[1], h = cam.k(BACK) * .1;
  fill(c, rr(-400, y - h, W + 400, y), p.trim);
  line(c, [[-400, y], [W + 400, y]], INK, 3);
  line(c, [[-400, y - h], [W + 400, y - h]], INK, 3);
};
const onWall = (cam, fn, c, spot, size, ...args) => at(c, ...cam.p(spot[0], spot[1], BACK), cam.k(BACK) * size, fn, ...args);
/**
 * A kitchen: tiled wall, checked floor, counter on the right. blur: pixels, 6 to 9 behind a close-up.
 * window, clock: [x, y] in metres on the back wall, or null. time: for the clock. door: true for a front door in the middle.
 */
export const kitchen = part((c, t, { cam = Cam(), pal: P, blur = 0, window: win = [-.62, 1.98], clock: ck = [.66, 2.12], time, counter = true,
  door: dr = false, day } = {}) => {
  const p = pal(P);
  layer(c, { blur }, g => {
    const y1 = cam.p(0, 0, BACK)[1], k = cam.k(BACK), ty = cam.p(0, .95, BACK)[1], gw = max(1.5, .008 * k), grid = new Path2D();
    fill(g, rr(-400, -400, W + 400, y1), grad(g, 0, -100, 0, y1, [p.wall2, p.wall]));
    fill(g, rr(-400, ty, W + 400, y1), p.tile);
    for (let i = -30; i < 31; i++) { const x = cam.p(i * .19, 0, BACK)[0]; grid.moveTo(x, ty); grid.lineTo(x, y1); }
    for (let j = 0; j < 6; j++) { const y = cam.p(0, j * .19, BACK)[1]; grid.moveTo(-400, y); grid.lineTo(W + 400, y); }
    line(g, grid, p.grout, gw);
    fill(g, rr(-400, ty - .045 * k, W + 400, ty), p.trim);
    for (const y of [ty, ty - .045 * k]) line(g, [[-400, y], [W + 400, y]], INK, 3);
    if (win) onWall(cam, pane, g, win, 1 / 150 * .42, t, { pal: p, day, h: 180 });
    if (ck) onWall(cam, clock, g, ck, .008, t, { time: time ?? [12, 40] });
    floorTo(g, cam, y => {
      const n = .36, z0 = cam.z + .35, squares = new Path2D();
      fill(g, rr(-400, y, W + 400, H + 500), p.floor2);
      for (let j = Math.floor(z0 / n) - 1; j < BACK / n + 1; j++) {
        const a = max(z0, j * n), b = min(BACK, (j + 1) * n);
        if (b > a) for (let i = -9; i < 10; i++) if (!((i + j) & 1)) squares.addPath(poly([[i, a], [i + 1, a], [i + 1, b], [i, b]].map(([x, z]) =>
          cam.p(x * n, 0, z))));
      }
      fill(g, squares, p.floor);
      fill(g, rr(-400, y, W + 400, y + 26), '#050a24', .25);
    });
    skirting(g, cam, p);
    if (dr) onWall(cam, door, g, [0, 0], .01, t, { trim: p.trim });
    if (counter) {
      const a = 1.02, b = 2.6, h = .98, f = 1.62, panel = mix(p.front, p.trim, .16);
      const knob = (X, Y) => { const [x, y] = cam.p(X, Y, f), o = oval(x, y, .022 * cam.k(f)); fill(g, o, GOLD); line(g, o, INK, 3); };
      quad(g, cam, [[a, 0, f], [a, h, f], [a, h, BACK], [a, 0, BACK]], p.side, 3.5);
      quad(g, cam, [[a, 0, f], [b, 0, f], [b, h, f], [a, h, f]], p.front, 3.5);
      for (const u of [a + .06, a + .68]) {
        for (const [y0, yy] of [[.12, .7], [.75, .93]]) quad(g, cam, [[u, y0, f], [u + .54, y0, f], [u + .54, yy, f], [u, yy, f]], panel, 3);
        knob(u + .27, .84); knob(u + .47, .6);
      }
      quad(g, cam, [[a - .04, h, f - .05], [b, h, f - .05], [b, h + .06, f - .05], [a - .04, h + .06, f - .05]], p.trim, 3.5);
      quad(g, cam, [[a - .04, h + .06, f - .05], [b, h + .06, f - .05], [b, h + .06, BACK], [a - .04, h + .06, BACK]], lighter(p.trim), 3.5);
    }
  });
});
/** A sitting room or study: striped wall, plank floor, window, a picture and a shelf of books. Put desk() in it, or anything else. */
export const room = part((c, t, { cam = deskCam(), pal: P = 'teal', blur = 0, window: win = [-.62, 1.32], picture = [.62, 1.42], shelf = true, clock: ck,
  time, day } = {}) => {
  const p = pal(P);
  layer(c, { blur }, g => {
    const y1 = cam.p(0, 0, BACK)[1], k = cam.k(BACK), bars = new Path2D();
    fill(g, rr(-400, -400, W + 400, y1), grad(g, 0, 0, 0, y1, [p.wall2, p.wall]));
    for (let i = -16; i < 17; i++) bars.addPath(rr(cam.p(i * .2, 0, BACK)[0], -400, cam.p(i * .2 + .09, 0, BACK)[0], y1));
    fill(g, bars, grad(g, 0, 250, 0, y1, [alpha(p.stripe, 0), alpha(p.stripe, .9)]));
    if (win) onWall(cam, pane, g, win, .3 / 150, t, { pal: p, day, h: 180 });
    if (picture) onWall(cam, g2 => {
      shape(g2, rr(-19, -23, 19, 23), p.trim, null, { w: 1.4 });
      fill(g2, rr(-15, -19, 15, 19), mix(p.wall2, '#101020', .4));
      typeof picture[2] === 'function' ? picture[2](g2) : at(g2, -1, 0, 1.5, musicNote);
    }, g, picture, .01);
    if (ck) onWall(cam, clock, g, ck, .0075, t, { time });
    if (shelf) {
      const [x0, y0] = cam.p(.34, .98, BACK), x1 = cam.p(.98, .98, BACK)[0], r = random(9), board = rr(x0, y0, x1, y0 + .04 * k);
      for (let x = x0 + .03 * k; x < x1 - .07 * k;) {
        const w = r(.03, .055) * k, b = rr(x, y0 - r(.13, .2) * k, x + w, y0);
        fill(g, b, r.pick([CORAL, GOLD, p.trim, '#3f9c94', '#c9543f', '#2b5b66']));
        line(g, b, INK, 3);
        x += w;
      }
      fill(g, board, p.trim);
      line(g, board, INK, 3.2);
    }
    floorTo(g, cam, y => {
      const planks = new Path2D();
      fill(g, rr(-400, y, W + 400, H + 500), p.floor2);
      for (let i = -22; i < 23; i++) { planks.moveTo(...cam.p(i * .22, 0, BACK)); planks.lineTo(...cam.p(i * .22, 0, cam.z + .4)); }
      line(g, planks, mix(p.floor2, INK, .35), 3);
    });
    skirting(g, cam, p);
  });
});
/** Height of desk() in metres. Stand things on it with put(c, cam, x, DESK, 1.2, ...). Draw who sits behind it first, at Z 1.6. */
export const DESK = .72;
export const deskCam = (o = {}) => Cam({ y: 1.02, z: -.1, down: 200, ...o });
export const desk = part((c, t, { cam = deskCam(), pal: P = 'teal', x0 = -1.3, x1 = 1.3 } = {}) => {
  const p = pal(P), y = DESK, f = 1, b = 1.55;
  quad(c, cam, [[x0, y, f], [x1, y, f], [x1, -.6, f], [x0, -.6, f]], p.front, 4);
  for (const [a, d] of [[-.52, -.03], [.03, .52]]) {
    quad(c, cam, [[a, y - .1, f], [d, y - .1, f], [d, y - .32, f], [a, y - .32, f]], mix(p.front, p.wood, .45), 3.5);
    const [X, Y] = cam.p((a + d) / 2, y - .2, f), o = oval(X, Y, .022 * cam.k(f));
    fill(c, o, GOLD); line(c, o, INK, 3.5);
  }
  quad(c, cam, [[x0, y, f], [x1, y, f], [x1, y, b], [x0, y, b]], p.wood, 4);
  for (const i of [1, 2, 3]) { const z = f + (b - f) * i / 4; line(c, [cam.p(x0, y, z), cam.p(x1, y, z)], p.wood2, 2.5, .55); }
  quad(c, cam, [[x0, y, f], [x1, y, f], [x1, y - .045, f], [x0, y - .045, f]], lighter(p.wood, .22), 4);
});
/**
 * The easy room: an evening wall and a chest of drawers seen straight on, no camera. y is the line things stand on.
 * zoom around the desk with zoom, slide with dx. window: [x, y, scale] and clock: [x, y, scale] in pixels, or null.
 */
export const den = part((c, t, { pal: P = 'plum', y = 1500, zoom = 1, dx = 0, blur = 0, window: win = [850, 860, .85], clock: ck, time, day } = {}) => {
  const p = pal(P);
  layer(c, { blur }, g => {
    const L = -400, R = 1480, y0 = y - 86, stripes = new Path2D();
    g.translate(540 + dx, y); g.scale(zoom, zoom); g.translate(-540, -y);
    fill(g, rr(L, -500, R, y), grad(g, 0, 0, 0, y, [p.wall2, p.wall]));
    for (let i = -3; i < 12; i++) stripes.rect(i * 130, -500, 58, y + 500);
    fill(g, stripes, p.stripe, .28);
    if (win) at(g, win[0], win[1], win[2] ?? 1, pane, t, { pal: p, day });
    if (ck) at(g, ck[0], ck[1], (ck[2] ?? 1) * 5.4, clock, t, { time });
    fill(g, rr(L, y0 - 16, R, y0), '#1a0414', .22);
    fill(g, rr(L, y0, R, y + 70), p.wood);
    for (const [a, b, v] of [[-100, 380, .25], [500, 1200, .45], [120, 700, .7], [800, 1400, .85], [-300, 60, .55]]) line(g,
      [[a, y0 + v * 156], [b, y0 + v * 156]], p.wood2, 5, .6);
    line(g, [[L, y0], [R, y0]], INK, 6);
    shape(g, rr(L, y + 70, R, y + 112), mix(p.wood, '#ffe2b0', .25), null, { w: 6 });
    fill(g, rr(L, y + 112, R, 2700), p.front);
    fill(g, rr(L, y + 112, R, y + 140), '#1a0414', .3);
    for (let i = -1; i < 4; i++) {
      shape(g, rr(-60 + i * 420, y + 170, 320 + i * 420, y + 360, 10), mix(p.front, p.wood, .35), null, { w: 6 });
      shape(g, oval(130 + i * 420, y + 265, 17), GOLD, null, { w: 6 });
    }
  });
});
/** A plain table top across the bottom of the picture, for close-ups in front of any room. y is its back edge; stand things about 100 lower. */
export const table = part((c, t, { y = 1430, pal: P } = {}) => {
  const p = pal(P);
  fill(c, rr(-400, y, W + 400, H + 400), p.wood);
  [70, 170, 300, 440].forEach((d, i) => line(c, [[-400, y + d], [W + 400, y + d]], p.wood2, 5 + i, .55));
  each(9, i => { const r = random(i + 1), x = r(0, W), v = y + r.pick([35, 118, 235, 370]); line(c, [[x, v], [x + r(60, 190), v]], p.wood2, 5, .35); });
  line(c, [[-400, y + 6], [W + 400, y + 6]], '#ffffff', 9, .25);
  line(c, [[-400, y], [W + 400, y]], INK, 7);
});
/** Looking straight down on a wooden table under one lamp, brightest around y. */
export const overhead = part((c, t, { y = 1060, light = .62 } = {}) => {
  c.drawImage(once('overhead', W + 200, H + 200, g => each(9, i => {
    const v = i * 270 - 40, r = random(i + 1);
    fill(g, rr(0, v, W + 200, v + 270), ['#6a3a19', '#613416', '#6f3f1d'][i % 3]);
    line(g, [[0, v], [W + 200, v]], '#371a08', 8);
    each(5, () => { const x = r(0, 1100), z = v + r(40, 220); line(g, [[x, z], [x + r(90, 260), z]], '#4a270c', 5, .6); });
  })), -100, -100);
  const lamp = once(`overhead lamp ${light}`, W + 300, H * 2, g => {
    const x = W / 2 + 150;
    fill(g, oval(x, H, 560), radial(g, x, H, 560, [[0, alpha('#ffe2a0', light)], [.72, alpha('#ffd088', light * .65)], [1, alpha('#ffd088', 0)]]));
    fill(g, rr(0, 0, W + 300, H * 2), radial(g, x, H, 1150, [[0, alpha('#1a0b05', 0)], [.42, alpha('#1a0b05', .12)], [1, alpha('#140804', .92)]]));
  });
  c.drawImage(lamp, -150 + 30 * sin(t * 1.7), y - H);
});
const SKIES = {
  day: { sky: ['#2f79c9', '#a9ddf2'], hills: ['#7cc487', '#5fae6a'], ground: '#8fcf8a', sun: 1 },
  dusk: { sky: [[0, '#0c5a5c'], [.42, '#3a8c89'], [.62, '#9fa585'], [.8, '#eeb07a'], [1, '#ffd592']], hills: ['#4fae95', '#38907f'], ground: '#7cc08a',
    sun: 1, stars: .4, starry: .32 },
  night: { sky: ['#06292f', '#0c4a55', '#15737a'], hills: ['#0f5a5a', '#0a4448'], ground: '#0c4c4a', sun: 0, stars: 1 },
  blue: { sky: ['#0a1240', '#16296b', '#3557ad'], hills: ['#1b3480', '#14286a'], ground: '#1d3a86', sun: 0, stars: 1 },
};
/**
 * Outdoors: sky, sun or moon, clouds, hills, and a street. time: day dusk night blue. y: where the ground starts.
 * sun: [x, y] of the sun or moon. go: how far we have travelled in pixels, hills move slower. ground: grass street or a colour.
 */
export const outside = part((c, t, { time = 'day', y = 1500, sun = [250, 760], go = 0, clouds = time === 'day', ground = 'grass' } = {}) => {
  const s = SKIES[time], [x, sy] = sun, R = random(3), L = -100, E = W + 100;
  fill(c, rr(L, -100, E, H + 100), grad(c, 0, 0, 0, y, s.sky));
  if (s.stars) each(60, i => fill(c, oval(R(0, W), R(20, y * (s.starry ?? .7)), R(1.3, 3.4)), '#fff1d0',
    (.35 + .5 * abs(sin(t * 1.2 + i))) * s.stars * R(.3, 1)));
  if (s.sun) { fill(c, oval(x, sy, 220), '#fff3c4', .22); fill(c, oval(x, sy, 125), '#fff0b0'); } else moon(c, x, sy, 118);
  if (clouds) for (const [i, a, b, k] of [[0, 190, 560, 1], [1, 860, 700, .8], [2, 560, 900, .6]]) at(c, ((a + t * 12 - go * .05) % 1400 + 1400) % 1400 - 160,
    b, k, cloud, t + i);
  s.hills.forEach((h, i) => {
    const b = y - 190 + i * 110, o = (go * (.1 + i * .12)) % 640,
      pts = Array.from({ length: 11 }, (_, j) => [j * 320 - 700 - o, b + (j % 2 ? 62 : -48) * (1 - i * .3)]);
    shape(c, smooth([...pts, [3000, y + 200], [-1000, y + 200]], { k: .5 }), h, null, { w: 5 });
  });
  shape(c, rr(L, y - 14, E, H + 100), ground[0] === '#' ? ground : s.ground, null, { w: 5 });
  if (ground !== 'street') return;
  const dim = v => s.sun ? v : mix(v, '#102040', .5);
  shape(c, rr(L, y + 38, E, y + 170), dim('#efe0bd'), null, { w: 4 });
  shape(c, rr(L, y + 170, E, H + 100), dim('#3c5a63'), null, { w: 5 });
  for (let i = -1; i < 8; i++) {
    const a = i * 180 - go % 180, b = i * 330 - go % 330;
    line(c, [[a, y + 40], [a - 30, y + 168]], dim('#c9b387'), 3);
    fill(c, rr(b, y + 262, b + 150, y + 280, 8), dim('#f3e6b0'));
  }
});
/** A cloud, 200 wide, centred. */
export const cloud = part((c, t, { col = '#ffffff', a = .88 } = {}) => {
  fill(c, union(oval(-62, 12, 48), oval(4, -14, 66), oval(74, 14, 44), rr(-70, 20, 80, 58, 20)), col, a);
});
/** A front door with its frame, 124 wide, 217 tall. open: 0..1. Light comes through it when open. */
export const door = part((c, t, { col = '#b5523f', trim = '#f6e7c8', open = 0, light = '#ffe9b0' } = {}) => {
  shape(c, rr(-62, -217, 62, 0), trim, null, { w: 1.6 });
  shape(c, rr(-50, -205, 50, 0), light, null, { w: 1.6 });
  at(c, -50, 0, { sx: 1 - open * .8 }, () => {
    shape(c, rr(0, -205, 100, 0), col, null, { w: 1.6 });
    fill(c, rr(91, -204, 99.3, 0), darker(col));
    for (const [x, y] of [[14, -185], [53, -185], [14, -95], [53, -95]]) shape(c, rr(x, y, x + 31, y + 70), lighter(col, .16), null, { w: 1.3 });
    shape(c, oval(92, -102, 4.5), GOLD, null, { w: 1.6 });
  });
});

// ============================================================ screens and paper
const screenOf = (c, r, col, draw, off) => { // a glass screen; what draw() paints is clipped to it
  fill(c, r, off ? '#241426' : col);
  clip(c, r, () => draw());
  line(c, r, INK, 2);
};
/**
 * A chunky old computer, 112 wide, 118 tall. face: on its screen, a mood or { look, lid, pup, brow, mouth }. show: draw your own screen
 * instead, in a box from -44,-64 to 44,0. off: dark screen, cursor: true for a lone blinking one. spit: 0..1 opens the disk slot. lean: degrees.
 */
export const computer = part((c, t, { col = AMBER, face: f = 'happy', show, off = false, cursor = false, spit = 0, lean = 0, floor = true } = {}) => {
  if (floor) shadow(c, 0, 0, 66, 7, .45);
  shape(c, rr(-56, -24, 56, 0, 3.5), CASE, CASESH, { off: [-5, -4] });
  shape(c, rr(-46, -16 - spit * 2.5, -4, -10 + spit * 2.5, 2), '#3a2430', null, { w: 1.4 });
  each(4, i => line(c, [[14 + i * 5, -17], [14 + i * 5, -8]], CASESH, 1.8));
  shape(c, oval(44, -12.5, 3), off ? '#7d6a5a' : '#74d68a', null, { w: 1.3 });
  at(c, 0, -24, { rot: lean }, () => {
    shape(c, poly([[-20, 1], [-15, -8], [15, -8], [20, 1]]), CASESH);
    shape(c, rr(-54, -94, 54, -7, 9), CASE, CASESH, { off: [-6, -5], w: 1.7 });
    screenOf(c, rr(-44, -84, 44, -20, 8), col, () => {
      if (off) {
        fill(c, poly([[-44, -50], [-44, -84], [4, -84]]), '#4a3558', .55);
        if (cursor && (t * 1.6) % 1 < .55) { glow(c, -30, -68, 26, col, .4); fill(c, rr(-34, -74, -27, -62), col); }
        return;
      }
      if (show) at(c, 0, -20, 1, show);
      else fill(c, rr(-44, -84, 44, -77), mix(col, '#5a1a30', .22));
      fill(c, poly([[-44, -46], [-44, -84], [-6, -84]]), '#ffffff', show ? .1 : .17);
      if (!show && f) {
        const { mouth: m = 'flat', ...e } = feel(f);
        eyes(c, { gap: 15, rx: 8.6, ry: 10.5, w: 1.7, skin: mix(col, '#5a1a30', .35), ...e, y: -55, lid: lidNow(t, e) });
        mouth(c, m, { y: -35, s: 1.5, w: 2 });
      }
    }, off);
  });
});
/**
 * A laptop, open towards us, 83 wide, 65 tall. show: draws the screen, in a box from -30,-40 to 30,0. Unless told, it shows a page of writing; written:
 * 0..1.
 */
export const laptop = part((c, t, { show, written = 1, typing = false, done = false, col = '#5a6078' } = {}) => {
  shadow(c, 0, 0, 50, 5);
  at(c, 0, -20, 1, () => {
    shape(c, rr(-33, -45, 33, 1, 3), col, true, { off: [-2, -2], w: 1.6 });
    screenOf(c, rr(-30, -42, 30, -2.5, 1.4), '#eef4ff', () => {
      if (show) return at(c, 0, -2.5, 1, show);
      fill(c, rr(-30, -42, 30, -36), '#7fa2ea');
      [CORAL, GOLD, '#a5ecc9'].forEach((q, i) => fill(c, oval(-27 + i * 3.2, -39, 1), q));
      if (done) { fill(c, oval(0, -19, 9), '#a5ecc9'); line(c, poly([[-4, -19], [-1, -15.5], [5, -23]], true), INK, 2); return; }
      let left = written * 211;
      [44, 50, 38, 49, 30].forEach((w, i) => { const u = clamp(left, 0, w); left -= w;
        if (u > 1) line(c, [[-25, -30 + i * 5], [-25 + u, -30 + i * 5]], '#5a6b9e', 2.1); });
      shape(c, rr(12, -9.5, 27, -4.5, 1.6), GOLD, null, { w: 1.1 });
    });
    shape(c, poly([[-33, 1], [33, 1], [41, 17], [-41, 17]]), '#8d94ad', '#6b718c', { off: [-2, -1.5], w: 1.6 });
    shape(c, rr(-41.5, 16.5, 41.5, 20, 1.4), '#6b718c', null, { w: 1.6 });
    keys(c, t, typing, 4, 11, (i, j) => { const s = 1 + .055 * (j + .6); return [(i - 5) * 5.3 * s, 2.2 + j * 3, 2.2 * s, 2.2]; });
  });
});
const keys = (c, t, typing, rows, cols, where) => {
  const r = random(Math.floor(t * 15) + 1), hit = typing ? [0, 1, 2].map(() => Math.floor(r(0, rows * cols))) : [], up = new Path2D(), low = new Path2D();
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const [x, y, w, h] = where(i, j), d = hit.includes(j * cols + i);
    (d ? low : up).addPath(rr(x - w, y + (d ? .7 : 0), x + w, y + h + (d ? .7 : 0), .6));
  }
  shape(c, up, '#f4f3ec', null, { w: .7 });
  shape(c, low, GOLD, null, { w: .7 });
};
/** A keyboard, 62 wide, 13 tall. */
export const keyboard = part((c, t, { typing = false, col = '#f0e7d0' } = {}) => {
  shape(c, poly([[-27, -13], [27, -13], [31, -.6], [-31, -.6]]), col, darker(col, .2), { off: [-1, -2], w: 1.7 });
  keys(c, t, typing, 3, 10, (i, j) => { const w = 25 + j * 1.3; return [(i - 4.5) * w * .2, -11.4 + j * 2.9, w * .1 - .4, 2.2]; });
  shape(c, rr(-12, -2.8, 12, -1.1, .6), '#f4f3ec', null, { w: .8 });
});
/** Web page pieces, drawn from corner to corner: a red header, a picture with hills, lines of text, a striped gap. */
export const blockHead = (c, x0, y0, x1, y1, { col = '#e8604c', w = .7 } = {}) => {
  const h = y1 - y0, m = (y0 + y1) / 2, L = x1 - x0;
  shape(c, rr(x0, y0, x1, y1, h * .08), col, true, { off: [-w, -w * 1.4], w });
  fill(c, oval(x0 + h * .5, m, h * .2), CREAM);
  each(3, i => line(c, [[x0 + L * (.42 + .18 * i), m], [x0 + L * (.52 + .18 * i), m]], CREAM, h * .13));
};
export const blockPic = (c, x0, y0, x1, y1, { w = .7 } = {}) => {
  const L = x1 - x0, h = y1 - y0, r = rr(x0, y0, x1, y1, Math.min(L, h) * .03);
  fill(c, r, '#8fc6ee');
  clip(c, r, () => {
    fill(c, oval(x0 + L * .76, y0 + h * .3, h * .13), '#fff2b8');
    shape(c, poly([[x0 - L * .02, y1 + h * .1], [x0 + L * .3, y0 + h * .35], [x0 + L * .62, y1 + h * .1]]), '#4d8fd6', null, { w: w * .8 });
    shape(c, poly([[x0 + L * .36, y1 + h * .1], [x0 + L * .7, y0 + h * .52], [x1 + L * .02, y1 + h * .1]]), '#3a6fb3', null, { w: w * .8 });
  });
  line(c, r, INK, w);
};
export const blockText = (c, x0, y0, x1, n = 3, { gap = 4, w = 1.35, col = '#b8a184' } = {}) =>
  each(n, i => line(c, [[x0 + 1, y0 + i * gap], [x0 + (x1 - x0) * [.96, .88, .62][i % 3], y0 + i * gap]], col, w));
export const hatch = (c, x0, y0, x1, y1, { a = '#ffd48a', b = '#f3a83c', move = 0 } = {}) => {
  if (y1 - y0 < .1) return;
  const h = y1 - y0, p = new Path2D();
  for (let x = x0 - h + move % 3.4 - 3.4; x < x1; x += 3.4) { p.moveTo(x, y1); p.lineTo(x + h, y0); }
  clip(c, rr(x0, y0, x1, y1), () => { fill(c, rr(x0, y0, x1, y1), a); line(c, p, b, .9); });
};
/**
 * A browser window, 92 wide, 100 tall unless told. gap: height of a striped space that pushes the picture down. gapFill: 'dark' for a black hole.
 * show: draw your own page instead, given (c, w, h) with 0,0 at the page's top middle.
 */
export const browser = part((c, t, { w = 92, h = 100, bar = '#5b7fc0', gap = 0, gapFill, show, line: lw = .7 } = {}) => {
  const x = w / 2, r = rr(-x, -h, x, 0, 1.4), top = -h + 6;
  fill(c, moved(r, 1, 1.6), '#12020c', .4);
  fill(c, r, '#f6ead0');
  clip(c, r, () => {
    fill(c, rr(-x, -h, x, top), bar);
    fill(c, rr(-x, -h, x, -h + 1.4), lighter(bar));
    if (show) return at(c, 0, top, 1, show, w, h - 6);
    const m = w * .055, L = -x + m, R = x - m, hh = min(13, w * .16), h1 = top + 3 + hh, p0 = h1 + 1.8 + gap, ph = (R - L) * .42;
    blockHead(c, L, top + 3, R, h1, { w: lw });
    if (gap > .1) gapFill === 'dark' ? fill(c, rr(L, h1 + 1.2, R, p0 - .8), '#3a1420') : hatch(c, L, h1 + 1.2, R, p0 - .8, { move: t * 6 });
    blockPic(c, L, p0, R, p0 + ph, { w: lw });
    blockText(c, L, p0 + ph + 6, R, 12);
  });
  line(c, [[-x, top], [x, top]], INK, lw);
  line(c, r, INK, lw);
  each(2, i => shape(c, rr(x - 5.4 - i * 5, -h + 1.5, x - 2 - i * 5, -h + 4.7, .6), CREAM, null, { w: lw * .6 }));
});
/** An arrow pointer, 13 wide, 20 tall. Its tip is at 0,0. */
export const pointer = part((c, t, { col = CREAM } = {}) => {
  const p = poly([[0, 0], [0, 16.6], [4, 12.9], [6.9, 19.4], [10, 18], [7.1, 11.7], [12.6, 11.4]]);
  fill(c, moved(p, 1.4, 2.3), '#12020c', .4);
  shape(c, p, col, null, { w: 1.6 });
});
/** A letter, 30 wide, 20 tall, centred. wings: flaps. legs: runs. face: a mood. seal: the colour of the dot. */
export const envelope = part((c, t, { seal = CORAL, wings = false, legs = false, face: f, col = PAPER } = {}) => {
  if (wings) for (const q of SIDES) at(c, q * 12, -2, { rot: q * 34 * sin(t * 34) }, () =>
    shape(c, smooth([[0, -3], [q * 10, -10], [q * 19, -8], [q * 17, -2], [q * 12, 1], [q * 4, 4]]), PAPER, '#c9d2ec', { off: [-1, -2], w: 1.4 }));
  if (legs) for (const q of SIDES) {
    const a = sin(t * 30 + q * 1.57) * 9, x = q * 5 + a, y = 17 - abs(a) * .25;
    line(c, poly([[q * 5, 8], [x, y], [x + 4, y]], true), INK, 2.4);
  }
  shape(c, rr(-15, -10, 15, 10, 1.5), col, darker(col, .16), { off: [-1.6, -1.8], w: 1.6 });
  line(c, poly([[-14.5, -9.2], [0, f ? -1 : 2], [14.5, -9.2]], true), INK, 1.4);
  if (f) face(c, t, { y: 1, s: .72, skin: PAPERSH, ...feel(f) });
  else shape(c, oval(0, 2, 2.7), seal, null, { w: 1.2 });
});
const WAVE = [.3, .55, .9, .5, .75, 1, .6, .35, .8, .55, .95, .45, .7, .3];
/** Bars of sound, w wide and h tall, centred. live: 0..1, they jump about. */
export const soundBars = part((c, t, { w = 40, h = 14, n = 14, col = CORAL, thick = w / n * .55, live = 0 } = {}) => each(n, i => {
  const v = WAVE[i % 14] * (live ? (.35 + .65 * abs(sin(t * 9 + i * 1.7))) * live + .06 : 1), x = w * ((i + .5) / n - .5);
  line(c, [[x, -h / 2 * v], [x, h / 2 * v]], col, thick);
}));
/** A sheet of paper, 24 wide, 30 tall. show: 'text' 'sound' 'picture' or a function drawing in a box from -10,-26 to 10,-3. */
export const sheet = part((c, t, { show = 'text', col = PAPER } = {}) => {
  shape(c, poly([[-12, -30], [6, -30], [12, -24], [12, 0], [-12, 0]]), col, darker(col, .16), { off: [-2, -2] });
  shape(c, poly([[6, -30], [6, -24], [12, -24]]), darker(col, .2), null, { w: 1.3 });
  const L = (y, x) => line(c, [[-8, y], [x, y]], '#9fb3ae', 1.2);
  if (typeof show === 'function') show(c);
  if (show === 'text') [[-24, 2], [-19.5, 8], [-15, 7], [-10.5, 8], [-6, 3]].forEach(q => L(...q));
  if (show === 'sound') { L(-24.6, 2); at(c, 0, -15, 1, soundBars, t, { w: 19, h: 13, thick: 1.2 }); L(-5, 8); }
  if (show === 'picture') { blockPic(c, -8.6, -22, 8.6, -9.5, { w: .9 }); L(-5, 6); }
});
/** A rolled up newspaper, 32 wide, 11 tall, centred so it can spin through the air. */
export const newspaper = part((c, t, { band = CORAL } = {}) => {
  shape(c, rr(-15, -4.8, 15, 4.8, 3), PAPER, PAPERSH, { off: [-1, -3] });
  for (const [a, b, y] of [[-12, -6, -1.6], [-12, -5.4, 1.2], [5.5, 11, -1.6], [5.5, 11, 1.2]]) line(c, [[a, y], [b, y]], '#9fb3ae', 1);
  shape(c, rr(-3.4, -5.2, 3.4, 5.2, 1), band, true, { off: [-1, -2], w: 1.4 });
  shape(c, oval(15, 0, 2.6, 4.8), PAPER, null, { w: 1.4 });
  line(c, [[15, -2.4], [16.4, 0], [15, 2], [14.2, .4]], '#9fb3ae', .9);
});
/**
 * A speech bubble w by h, centred, for a drawing or a few words of yours inside. tail: [x, y] where it points, from the middle.
 * show: 'lines' 'sound', a function that draws inside, or null. The paper is returned by bubblePath(w, h, tail) if only the shape is wanted.
 */
export const bubblePath = (w, h, [x, y] = [w * .3, h * .5 + 9], r = min(h * .42, 14)) => {
  const a = clamp(x * .55, -w / 2 + r + 5, w / 2 - r - 5), v = y > 0 ? 1 : -1;
  return union(rr(-w / 2, -h / 2, w / 2, h / 2, r), poly([[a - 5, v * h * .3], [a + 6, v * h * .3], [x, y]]));
};
export const bubble = part((c, t, { w = 54, h = 28, col = PAPER, tail: tl, show = 'lines' } = {}) => {
  shape(c, bubblePath(w, h, tl), col, darker(col, .18), { off: [-2, -2.4], w: 1.8 });
  if (show === 'lines') for (const [y, x] of [[-h * .16, w * .34], [h * .14, w * .1]]) line(c, [[-w * .34, y], [x, y]], INK, h * .09);
  if (show === 'sound') soundBars(c, t, { w: w * .8, h: h * .56, col: INK, live: 1 });
  if (typeof show === 'function') show(c);
});
/** A thought cloud, 70 wide, 44 tall, centred, with its little trail to the lower left. */
export const thought = part((c, t, { col = PAPER, show } = {}) => {
  shape(c, fluff(0, 0, 31, 18, { n: 10, b: 4, seed: 2 }), col, darker(col, .16), { off: [-2, -2.4], w: 1.8 });
  shape(c, oval(-24, 27, 4.4, 3.6), col, null, { w: 1.6 });
  shape(c, oval(-31, 34, 2.6, 2.2), col, null, { w: 1.5 });
  if (show) show(c);
});
/** An instant photo, 80 wide, 98 tall. show: what is in it, a function drawing in a box from -35.5,-93 to 35.5,-12, or an image. */
export const polaroid = part((c, t, { show, back: bg = '#c9d8e6' } = {}) => {
  const r = rr(-35.5, -93, 35.5, -14);
  soft(c, rr(-39, -96, 41.5, 3), '#040824', 2.6, .5);
  fill(c, rr(-40, -98, 40, 0), PAPER);
  fill(c, r, bg);
  clip(c, r, () => {
    if (typeof show === 'function') show(c);
    else if (show) { const k = max(71 / show.width, 79 / show.height);
      c.drawImage(show, -show.width * k / 2, -53.5 - show.height * k / 2, show.width * k, show.height * k); }
  });
  line(c, r, INK, .5, .6);
});
/** A wall calendar, 70 wide, 62 tall. crossed: how many days are crossed out, part days draw the cross. Days in the last week are lit. */
export const calendar = part((c, t, { crossed = 0, col = CORAL, rows = 4, show } = {}) => {
  soft(c, rr(-32, -57, 37, 3), '#02101f', 3, .4);
  shape(c, rr(-35, -59, 35, 0, 1.6), PAPER, PAPERSH, { off: [-1.6, -1.6], w: 1.3 });
  shape(c, rr(-35, -59, 35, -49, 1.6), col, true, { off: [0, -1.4], w: 1.3 });
  for (let j = -3; j < 4; j++) inked(c, [[j * 9.4, -61.6], [j * 9.4, -56]], '#cfd8d4', 1.1, .65);
  if (show) return at(c, 0, 0, 1, show);
  each(rows * 7, i => {
    const x = -32.4 + (i % 7) * 9.3, h = 44.8 / rows, y = -46 + Math.floor(i / 7) * h, u = clamp(crossed - i),
      now = Math.floor((Math.ceil(crossed) - 1) / 7) === Math.floor(i / 7);
    const b = rr(x, y, x + 8.2, y + h - 1.6, .9), q = now ? CORAL : '#d99b8c';
    fill(c, b, now && crossed ? '#ffe3a0' : '#eef0e4');
    line(c, b, '#8fa5a5', .6);
    if (u > 0) line(c, [[x + 1.5, y + 1.9], [x + 1.5 + 5.2 * min(1, u * 2), y + 1.9 + (h - 5.2) * min(1, u * 2)]], q, 1.7);
    if (u > .5) line(c, [[x + 6.7, y + 1.9], [x + 6.7 - 5.2 * (u * 2 - 1), y + 1.9 + (h - 5.2) * (u * 2 - 1)]], q, 1.7);
  });
});

// ============================================================ food and drink
const BROWN = '#96522f', BROWNSH = '#6b3320';
/** A paper cup or small tub, 52 wide, 39 tall. food: colour of what is left inside, or null. band: the stripe. */
export const cup = part((c, t, { food = BROWN, band = AMBER, col = CREAM, spoon: sp = false } = {}) => {
  if (sp) at(c, 9, -30, { rot: 24 }, spoon, 0, { stuck: true });
  shape(c, oval(0, -34, 26, 5), '#5a3a3a', null, { w: 1.6 });
  if (sp) clip(c, rr(-30, -60, 40, -31), () => at(c, 9, -30, { rot: 24 }, spoon, 0, { stuck: true }));
  if (food) clip(c, oval(0, -34, 25, 4.4), () => fill(c, [[-24, -31], [-12, -34], [-2, -31], [9, -33.5], [24, -31], [20, -26], [-20, -26]], food));
  tub(c, col, band);
  if (food) {
    fill(c, [[-15, -31], [-14, -25], [-11, -24], [-10, -30.4]], food);
    fill(c, [[6, -30.4], [7, -27], [9, -27], [10, -30.6]], food);
  }
});
const tub = (c, col, band) => {
  const p = new Path2D();
  p.moveTo(-26, -34); p.quadraticCurveTo(0, -27, 26, -34); p.lineTo(19, -2.5); p.quadraticCurveTo(0, 3, -19, -2.5); p.closePath();
  banded(c, p, col, [-7, -1], () => band && line(c, [[-27, -20], [0, -14.5], [27, -20]], band, 6.5));
};
const banded = (c, p, col, off, stripe) => { // the shade lies over the stripe too
  fill(c, p, col);
  clip(c, p, stripe);
  fill(c, minus(p, moved(p, ...off)), '#5a3050', .22);
  line(c, p, INK, 1.6);
};
/** A spoon, 12 wide, 58 tall, bowl down at 0,0. */
export const spoon = part((c, t, { col = '#cfd3e6', stuck = false } = {}) => {
  shape(c, smooth([[-1.7, 2], [-1.7, -14], [-2.4, -30], [-3.8, -42], [-3, -49], [0, -51], [3, -49], [3.8, -42], [2.4, -30], [1.7, -14], [1.7, 2]]), col,
    darker(col), { off: [-1.2, 0], w: 1.4 });
  if (!stuck) shape(c, oval(0, 0, 6, 8), col, darker(col), { off: [-2, -1], w: 1.4 });
});
/** A pudding in its cup with cream on top, 56 wide, 80 tall, and a face. It wobbles by itself. tub: false for the pudding alone. */
export const pudding = part((c, t, { col = BROWN, face: f = 'smug', tub: inTub = true, band = AMBER, cream = true, wobble = 1, squash = 0 } = {}) => {
  const sh = darker(col, .42), k = sin(t * 7) * .05 * wobble;
  shadow(c, 0, 0, 34, 5, .42);
  c.save();
  c.translate(0, inTub ? -31 : -3);
  c.transform(1 + squash, 0, -k, 1 - squash, 0, 0);
  shape(c, smooth([[0, 4], [-22, 3], [-27.5, -4], [-26, -15], [-20, -26], [-10, -32], [0, -33], [10, -32], [20, -26], [26, -15], [27.5, -4], [22, 3]]), col,
    sh, { off: [-4, -3], w: 1.6 });
  line(c, [[-21.5, -13], [-18.5, -20], [-13.5, -25]], lighter(col, .32), 3);
  fill(c, oval(-21.8, -7.4, 1.6), lighter(col, .32));
  if (cream) {
    shape(c, smooth([[-15, -29.5], [-17, -33.5], [-12, -37.5], [-9, -41.5], [-2, -44], [2, -49], [4.5, -43.5], [10, -41], [12.5, -37], [17, -33.5],
      [15, -29.5], [8, -27], [3, -29], [-3, -26.6], [-8, -29]], { k: .55 }), PAPER, '#dcc9c4', { off: [-2.4, -2] });
    line(c, [[-8, -36], [-1, -34.6], [7, -36.5]], '#dcc9c4');
  }
  if (f) { const { mouth: m = 'flat', ...e } = feel(f); eyes(c, { gap: 7.8, rx: 5.4, ry: 6.2, skin: sh, ...e, y: -13.5, lid: lidNow(t, e) });
    mouth(c, m, { y: -4, w: 1.7 }); }
  c.restore();
  if (inTub) tub(c, CREAM, band);
});
/** A mug, 40 wide, 34 tall. steam: true. face: a mood, on its side. */
export const mug = part((c, t, { col = TEAL, drink = '#6b3a26', steam: st = true, face: f } = {}) => {
  shadow(c, 0, 0, 24, 3.6);
  if (st) steam(c, t, { y: -38 });
  inked(c, arc(17, -17, 8.5, -80, 80), darker(col, .12), 4);
  const p = new Path2D();
  p.moveTo(-18, -32); p.quadraticCurveTo(0, -26, 18, -32); p.lineTo(16.5, -5); p.quadraticCurveTo(16, 0, 11, .6); p.quadraticCurveTo(0, 2.4, -11, .6);
  p.quadraticCurveTo(-16, 0, -16.5, -5); p.closePath();
  shape(c, oval(0, -32, 18, 4), drink, null, { w: 1.6 });
  shape(c, p, col, darker(col), { off: [-5, -2], w: 1.6 });
  line(c, [[-13, -24], [-12.4, -10]], '#ffffff', 2.2, .4);
  if (f) face(c, t, { y: -18, s: .9, skin: darker(col), ...feel(f) });
});
/** A bowl, 56 wide, 27 tall. food: colour of what is in it, or null for empty. bits: a second colour on top. */
export const bowl = part((c, t, { col = '#e8604c', food = '#f3c877', bits = '#c4732f', steam: st = false, band = CREAM } = {}) => {
  shadow(c, 0, 0, 30, 4);
  if (st) steam(c, t, { y: -36 });
  shape(c, oval(0, -24, 28, 5.4), darker(col, .4), null, { w: 1.6 });
  if (food) {
    shape(c, smooth([[-24, -22.5], [-20, -29], [-10, -32.5], [2, -33.6], [13, -31.6], [21, -28.4], [24, -22.5], [0, -19.6]]), food, darker(food, .2),
      { off: [-2.4, -2.4] });
    if (bits) for (const [x, y] of [[-13, -28], [-5, -30], [4, -28.4], [12, -28.6], [-8, -25.4], [8, -24.8], [17, -25.2], [-18, -24.6]]) fill(c,
      oval(x, y, 1.9, 1.5), bits);
  }
  const p = new Path2D();
  p.moveTo(-28, -24); p.quadraticCurveTo(0, -15.6, 28, -24); p.bezierCurveTo(27, -8, 18, -2.6, 11, -2.4); p.lineTo(-11, -2.4);
  p.bezierCurveTo(-18, -2.6, -27, -8, -28, -24); p.closePath();
  shape(c, rr(-11, -4.4, 11, .4, 1.4), darker(col, .2), null, { w: 1.6 });
  banded(c, p, col, [-5, -3], () => band && line(c, [[-28, -17.4], [0, -9.6], [28, -17.4]], band, 2.4));
});
/** A plate seen a little from above, 64 wide, 12 deep. Draw food after it, standing at 0,-6. */
export const plate = part((c, t, { col = PAPER, rim = '#8fb8d8' } = {}) => {
  shadow(c, 1, 0, 35, 6);
  shape(c, oval(0, -5, 32, 7), darker(col, .2), null, { w: 1.6 });
  shape(c, oval(0, -6.4, 32, 6.8), col, null, { w: 1.6 });
  line(c, oval(0, -6.4, 28.6, 5.6), rim, 1.3);
  shape(c, oval(0, -6.2, 20, 3.7), darker(col, .08), null, { w: .9 });
});
const DISC = r => { const R = random(2); return smooth(Array.from({ length: 18 }, (_, i) =>
  [r * R(.978, 1.022) * cos(i * PI / 9), r * R(.978, 1.022) * sin(i * PI / 9)])); };
const COOKIE = DISC(26), TOP = overlap(COOKIE, rr(-60, -60, 60, 0)), LOW = overlap(COOKIE, rr(-60, 0, 60, 60));
/** A cookie, 52 across, standing on its edge. open: 0 folded in half on 0,0, 1 whole. face: a mood. chip: colour of the bits. */
export const cookie = part((c, t, { open = 1, face: f, col = '#d6954f', chip = '#4a2a22' } = {}) => {
  const sh = darker(col, .34), v = cos(PI * open), R = random(5);
  const crumbs = (y0, y1) => each(16, i => { const x = R(-20, 20), y = R(y0, y1);
    if (Math.hypot(x, y) < 22) fill(c, oval(x, y, R(.5, .95)), i % 3 ? sh : lighter(col, .3), .9); });
  const chips = list => list.forEach(([x, y, r], i) =>
    shape(c, fluff(x, y, r, r * .85, { n: 6, b: r * .1, seed: i + 3 }), chip, lighter(chip, .16), { off: [1.1, 1.2], w: 1.2 }));
  const up = [[-19, -10.5, 3.3], [-7, -20.5, 2.8], [5, -21, 3.2], [19, -10, 3.6]], low = [[-15, 10, 3.8], [1, 19, 3.4], [15, 11, 3.2], [20, 1.5, 2.4]];
  c.save();
  c.translate(0, 26 * min(0, v));
  if (open >= 1) { shape(c, COOKIE, col, sh, { off: [-2.4, -2.6], w: 1.8 }); crumbs(-20, 20); crumbs(-20, 20);
    chips([...up, ...low, [-2, -1, 2.6]].slice(0, f ? 8 : 9)); }
  else {
    at(c, 1.1 * (1 - open), -1.5 * (1 - open), 1, () => shape(c, TOP, col, sh, { off: [-2.4, -2.4], w: 1.7 }));
    if (open > .05) { chips(up); crumbs(-20, -2); }
    if (v > 0) at(c, 0, 0, { sy: max(.02, v) }, () => { shape(c, TOP, mix(col, sh, .1), sh, { off: [-2.6, -2.8], w: 1.8 }); crumbs(-22, -3); });
    else {
      at(c, 0, 0, { sy: max(.02, -v) }, () => { shape(c, LOW, col, sh, { off: [-2.4, -2.6], w: 1.8 }); crumbs(2, 20); chips(low); });
      if (open > .9) line(c, [[-23, 0], [23, 0]], col, 2.4);
    }
  }
  if (f && (v > .3 || open >= 1)) face(c, t, { y: open >= 1 ? -7.5 : -14, skin: sh, ...feel(f) });
  c.restore();
});
/** A milk carton, 26 wide, 58 tall. bad: green fumes and it looks unwell. face: a mood, or null. */
export const carton = part((c, t, { col = '#7fa2ea', face: f, bad = false } = {}) => {
  const b = '#f7f4ea', q = bad ? 1.4 : 0;
  if (bad) each(3, i => waft(c, t + i * .6, { x: -9 + i * 9, y: -58, h: 11 }));
  shape(c, smooth([[-13, -41], [-13 - q, -20], [-13, 0], [13, 0], [13 + q, -20], [13, -41]], { k: .18 }), b, '#cfd3df', { off: [-4, 0], w: 1.7 });
  shape(c, poly([[-13, -41], [13, -41], [9, -52], [-9, -52]]), col, true, { off: [-3, 0], w: 1.7 });
  shape(c, rr(-10, -58, 10, -51, 1), b, '#cfd3df', { off: [-2, -1], w: 1.7 });
  shape(c, smooth([[-13, -13], [-6, -15], [1, -12], [7, -14.5], [13, -12.5], [13, 0], [-13, 0]], { k: .3 }), col, null, { w: 1.4 });
  fill(c, [[0, -11], [3, -5.6], [0, -2.4], [-3, -5.6]], PAPER);
  const g = f ?? (bad ? 'sick' : null);
  if (g) face(c, t, { y: -31, s: .86, white: bad ? '#f3f6d8' : '#fffdf0', skin: bad ? '#c3cf9a' : '#cfd3df', ...feel(g) });
});
/** Green smell lines rising from x, y. h: how tall. */
export const waft = part((c, t, { x = 0, y = 0, h = 26, col = '#b7d957', w = 2.6 } = {}) => {
  const u = (t * .55) % 1, a = sin(PI * u) * .95,
    p = Array.from({ length: 7 }, (_, i) => [x + sin(i * 1.25 + t * 3) * 3.2, y - u * min(14, h * .6) - h * i / 6]);
  line(c, p, INK, w + 2.2, a);
  line(c, p, col, w, a);
});
/** Pale steam over something hot, about 24 wide. */
export const steam = part((c, t, { x = 0, y = 0, h = 20, col = '#ffffff', a = .6 } = {}) => each(3, i => {
  const u = (t * .45 + i * .37) % 1;
  line(c, Array.from({ length: 6 }, (_, j) => [x + (i - 1) * 8 + sin(j * 1.2 + t * 2.4 + i) * 2.2, y - u * 10 - h * j / 5]), col, 2.2, sin(PI * u) * a);
}));

// ============================================================ around the house
/** A round metal trash can, 40 wide, 70 tall. lid: 0 on, 1 thrown back, null for none. To knock it over: tip(c, topple(t, 1, 2), 16.5, g => can(g)). */
export const can = part((c, t, { lid = 0, col = '#4f79b8', full = false } = {}) => {
  const sh = darker(col, .34), hi = lighter(col, .18), p = new Path2D();
  p.moveTo(-19, -58); p.lineTo(-16, -3); p.quadraticCurveTo(0, 3.5, 16, -3); p.lineTo(19, -58); p.closePath();
  shape(c, p, col, sh, { off: [-7, 0], w: 1.8 });
  clip(c, p, () => { for (const [y, x] of [[-44, 19.5], [-18, 18.2]]) line(c, [[-x, y], [0, y + 4.6], [x, y]], sh, 2.4); });
  line(c, p, INK, 1.8);
  shape(c, oval(0, -58, 20, 4.4), '#20335f', null, { w: 1.8 });
  if (full) { for (const [x, y, i] of [[-9, -61, 1], [8, -62, 2], [0, -66, 3]]) at(c, x, y + 7, 1.1, paperBall, 0, { seed: i }); }
  if (lid !== null) at(c, 0, -59 - lid * 16, { rot: -lid * 38 }, () => {
    const dome = new Path2D(); dome.ellipse(0, -1.5, 20.5, 8.5, 0, PI, 0); dome.closePath();
    shape(c, dome, hi, col, { off: [-4, -1], w: 1.8 });
    shape(c, oval(0, -1, 20.5, 4.4), hi, col, { off: [-4, -1], w: 1.8 });
    shape(c, oval(0, -9.5, 4.5, 2.6), hi, null, { w: 1.6 });
  });
});
/**
 * A white kitchen bin with a swing lid, 50 wide, 77 tall. door: 0..1 swings in. xray: draws only its outline, with inside(c) showing through;
 * weights stand in it at 0,-2.
 */
export const bin = part((c, t, { door: d = 0, xray = false, inside, col = '#f4f1e6' } = {}) => {
  const sh = mix(col, '#9aa3bd', .42), p = new Path2D();
  p.moveTo(-22, -54); p.lineTo(-17.5, -2.5); p.quadraticCurveTo(0, 3.2, 17.5, -2.5); p.lineTo(22, -54); p.closePath();
  if (xray) {
    fill(c, p, '#0a1647', .6);
    if (inside) inside(c);
    for (const q of [p, smooth([[-24, -55], [-20, -71], [0, -76], [20, -71], [24, -55]], { open: true }), oval(0, -55, 24, 4.6)]) line(c, q, col, 2.2);
    return;
  }
  shape(c, p, col, sh, { off: [-8, 0], w: 1.8 });
  shape(c, smooth([[-23, -56], [-22, -66], [-15, -75], [0, -77], [15, -75], [22, -66], [23, -56], [0, -52]], { k: .55 }), col, sh, { off: [-5, -1], w: 1.8 });
  shape(c, rr(-17, -72, 17, -58, 6), '#3a3546', null, { w: 1.6 });
  if (d < .98) at(c, 0, -72, { sy: 1 - d * .92 }, () => shape(c, rr(-16.4, .3, 16.4, 13.4, 5), lighter(col, .4), sh, { off: [-3, -1], w: 1.4 }));
  shape(c, rr(-25, -58, 25, -51.5, 3.2), col, sh, { off: [-5, -1.6], w: 1.8 });
});
/** A heavy iron weight with a ring, 18 wide, 21 tall. */
export const weight = part((c, t, { col = '#4a4c5e' } = {}) => {
  inked(c, arc(0, -14.5, 4, 170, 370, 5), lighter(col, .4), 2, 1.3);
  shape(c, poly([[-9, 0], [9, 0], [6.5, -14], [-6.5, -14]]), col, true, { off: [-2, -1.4], w: 1.7 });
});
/** A gym plate lying flat, 30 wide, 5 tall. Stack them 5.2 apart. */
export const disc = part((c, t, { col = '#4a4c5e', w = 30 } = {}) => {
  shape(c, rr(-w / 2, -4.6, w / 2, 0, 1.8), col, true, { off: [-4, -1.2] });
  line(c, [[-w / 2 + 3, -3.2], [w / 2 - 6, -3.2]], lighter(col, .4), .9);
});
/** Paper towels rolled out along the floor to the right, w long, the roll at the far end. */
export const towels = part((c, t, { w = 60, seed = 1 } = {}) => {
  if (w < 2) return;
  const n = max(3, Math.floor(w / 6)), up = [], low = [];
  each(n + 1, i => { const x = w * i / n, y = sin(i * 1.25 + seed) * 2.4 - 4; up.push([x, y - 5]); low.push([x + 2, y + 5]); });
  shape(c, smooth([...up, ...low.toReversed()], { k: .35 }), PAPER, PAPERSH, { off: [-1, -3] });
  for (let i = 1; i < n; i += 2) dash(c, [[up[i][0], up[i][1] + 1.5], [low[i][0], low[i][1] - 1.5]], '#a9b3d6', .8, [1.6, 1.6]);
  shape(c, oval(w + 3, -6.5, 6.5, 7), PAPER, PAPERSH, { off: [-2, -2] });
  shape(c, oval(w + 3, -6.5, 2.2, 2.6), '#c79a66', null, { w: 1.2 });
});
/** A crumpled ball of paper, 14 across. */
export const paperBall = part((c, t, { seed = 1, col = PAPER } = {}) => {
  shape(c, fluff(0, -6, 6, 5.2, { n: 8, b: .8, seed }), col, darker(col, .16), { off: [-1.6, -1.8], w: 1.4 });
  line(c, [[-2.4, -6], [0, -7.8], [1.8, -4.8]], '#a9b3d6', 1);
});
/** A desk microphone, 26 wide, 44 tall. tilt: degrees. ring: the coloured band. cable: runs off to the right. */
export const mic = part((c, t, { tilt = 0, ring = CORAL, cable = false, squash = 0 } = {}) => {
  const ST = '#8fa5a5', cradle = [[-9.4, -14], [-8.6, -4], [0, 1.4], [8.6, -4], [9.4, -14]];
  if (cable) inked(c, [[6, -1], [16, 1.4], [24, -1.5], [34, 1.5], [50, .5]], STEEL, 1.4, .8);
  shadow(c, 2, 0, 14, 2.6);
  shape(c, rr(-10.5, -3.6, 10.5, .6, 2), STEEL, STEELSH, { off: [-2, -1.2] });
  inked(c, [[0, -3.6], [0, -15]], ST, 2.4, 1.3);
  at(c, 0, -14, { rot: tilt, sx: 1 + squash, sy: 1 - squash }, () => {
    inked(c, cradle, ST, 2, 1.3);
    const b = rr(-7, -30, 7, -1.6, 7), mesh = new Path2D();
    shape(c, b, '#e9efe9', '#b3c2bf', { off: [-3, 0], w: 1.6 });
    clip(c, b, () => {
      fill(c, rr(-9, -32, 9, -14.4), '#8ea5a4');
      fill(c, rr(3.4, -32, 9, -14.4), '#6f8887');
      for (let i = -8; i < 9; i++) for (const q of SIDES) { mesh.moveTo(i * 2.3 - q * 9, -32); mesh.lineTo(i * 2.3 + q * 9, -14); }
      line(c, mesh, '#dfe9e6', .6);
      fill(c, rr(-9, -15.4, 9, -11), ring);
      fill(c, rr(4, -15.4, 9, -11), darker(ring));
      for (const y of [-15.4, -11]) line(c, [[-9, y], [9, y]], INK, 1.3);
    });
    line(c, b, INK, 1.6);
    fill(c, oval(0, -6.4, 1.5), INK);
    for (const q of SIDES) shape(c, oval(q * 9.4, -14, 1.9), ST, null, { w: 1.3 });
  });
});
/** A cardboard box, 40 wide, 30 tall. open: 0..1 folds the flaps out. To have something rise from it, clip it above y -24 and draw it first. */
export const box = part((c, t, { open: o = 0, col = '#d6a066', tape = '#f0d9a8' } = {}) => {
  const top = lighter(col, .22);
  shadow(c, 0, 0, 26, 4);
  if (o > 0) shape(c, poly([[-20, -26], [20, -26], [17, -30], [-17, -30]]), '#6b4220');
  shape(c, rr(-20, -26, 20, 0, .8), col, true, { off: [-6, 0], w: 1.7 });
  fill(c, rr(-3.4, -26, 3.4, -17), tape);
  line(c, [[-3.4, -17], [3.4, -17]], darker(tape), 1);
  if (o <= 0) {
    shape(c, poly([[-20, -26], [20, -26], [17, -30], [-17, -30]]), top, null, { w: 1.6 });
    fill(c, poly([[-3.4, -26.8], [3.4, -26.8], [2.9, -29.2], [-2.9, -29.2]]), tape);
  } else for (const q of SIDES) {
    const w = lerp(-14, 13, o), h = lerp(-3, -6 + 11 * o * o, o) - 6 * sin(o * PI);
    shape(c, poly([[q * 20, -26], [q * (20 + w), -26 + h], [q * (18 + w), -30 + h], [q * 17, -30]]), top, true, { off: [-1, -1], w: 1.6 });
  }
  line(c, [[-20, -26], [20, -26]], INK, 1.6);
});
/** A present, 40 wide, 44 tall. open: 0..1 lifts the lid off. */
export const gift = part((c, t, { open: o = 0, col = CORAL, ribbon = GOLD } = {}) => {
  shadow(c, 0, 0, 25, 4);
  if (o > 0) glow(c, 0, -27, 26 * min(1, o), '#fff0a8', .8);
  shape(c, rr(-18, -26, 18, 0, 1), col, true, { off: [-5, -1], w: 1.7 });
  shape(c, rr(-3.6, -26, 3.6, 0), ribbon, null, { w: 1.4 });
  at(c, 0, -25 - o * 20, { rot: o * 16 }, () => {
    shape(c, rr(-20.5, -8, 20.5, 1, 1.4), lighter(col, .1), darker(col), { off: [-4, -1.4], w: 1.7 });
    shape(c, rr(-3.8, -8, 3.8, 1), ribbon, null, { w: 1.4 });
    for (const q of SIDES) shape(c, smooth([[0, -8], [q * 6, -16.5], [q * 13.5, -16], [q * 13, -10.6], [q * 6, -8]]), ribbon, true, { off: [-1.2, -1.4] });
    shape(c, oval(0, -9.4, 3.4, 3), ribbon);
  });
});
const BAG = [[-28, -34], [28, -34], [31, -30], [30, -4], [26, 0], [-26, 0], [-30, -4], [-31, -30]];
/** A leather satchel, 62 wide, 34 tall, with its strap on the left. outline: true for a dashed ghost of it, for something missing. */
export const bag = part((c, t, { col = '#a56b45', outline = false } = {}) => {
  const b = smooth(BAG, { k: .35 }), sh = darker(col, .35), strap = [[-29, -28], [-40, -14], [-43, -2], [-34, 1], [-22, -1]];
  if (outline) { fill(c, b, '#2a1020', .5); dash(c, b, PAPER, 2.2, [3.2, 3.6], t * 8); return; }
  shadow(c, -2, 0, 40, 5);
  inked(c, strap, darker(col, .15), 3.4, 1.3);
  shape(c, b, col, sh, { w: 1.7 });
  shape(c, smooth([[-30, -34], [30, -34], [32, -28], [29, -13], [24, -10], [-24, -10], [-29, -13], [-32, -28]], { k: .35 }), lighter(col, .1), sh,
    { off: [-2, -3], w: 1.7 });
  dash(c, [[-27, -29], [-25, -15], [-20, -13.5], [20, -13.5], [25, -15], [27, -29]], '#ecc59a', .9, [2, 1.8]);
  for (const q of SIDES) { shape(c, rr(q * 15 - 3, -19, q * 15 + 3, -4, 1), sh, null, { w: 1.4 });
    shape(c, rr(q * 15 - 2.8, -12, q * 15 + 2.8, -7, 1), GOLD, null, { w: 1.4 }); }
});
/** A book. Standing shut it is 32 wide, 42 tall; open: true lies open to us, 68 wide, 34 tall. turn: 0..1 a page going over. show(c): draw on the cover. */
export const book = part((c, t, { open: o = false, col = '#c9543f', turn = 0, show } = {}) => {
  shadow(c, 0, 0, o ? 38 : 20, 3.4);
  if (!o) {
    shape(c, rr(-13, -40, 16, 0, 1.4), PAPER, PAPERSH, { off: [-2, 0], w: 1.6 });
    for (const y of [-31, -22, -13]) line(c, [[14, y - 5], [14, y + 3]], '#b9bfd6', .8);
    shape(c, rr(-16, -42, 13, -1, 2), col, true, { off: [-3, -2], w: 1.7 });
    fill(c, rr(-15.2, -41, -11.4, -2), darker(col));
    line(c, [[-11.2, -41.6], [-11.2, -1.4]], INK, 1.2);
    if (show) return at(c, 1, 0, 1, show);
    shape(c, rr(-6, -34, 9, -25, 1), CREAM, null, { w: 1.2 });
    line(c, [[-3, -31], [6, -31]], '#b8a184', 1.2); line(c, [[-1, -28], [4, -28]], '#b8a184', 1.2);
    return;
  }
  shape(c, poly([[-34, -30], [0, -27], [34, -30], [36, 0], [0, 3], [-36, 0]]), col, true, { off: [-2, -2], w: 1.7 });
  for (const q of SIDES) {
    shape(c, smooth([[0, -29], [q * 10, -33.4], [q * 24, -33.4], [q * 31.4, -31.6], [q * 33, -3], [q * 24, -4.6], [q * 10, -4], [0, .6]], { k: .3 }), PAPER,
      q > 0 ? PAPERSH : null, { off: [-2.2, -1.6] });
    each(5, i => line(c, [[q * 5, -25 + i * 4.6], [q * 14, -27.6 + i * 4.6], [q * [27, 25, 27, 24, 17][i], -27.2 + i * 4.7]], '#b8c0c8', 1.1));
  }
  line(c, [[0, -29], [0, .4]], INK, 1.3);
  if (turn > 0 && turn < 1) { const x = 31 * cos(PI * turn), y = -9 * sin(PI * turn);
    shape(c, smooth([[0, -29], [x * .4, -33 + y], [x, -32 + y], [x, -4 + y], [x * .4, -4 + y], [0, .4]], { k: .3 }), PAPER, true, { off: [-1, -1] }); }
});
/**
 * A phone, 25 wide, 48 tall. show(c): the screen, in a box from -10,-40 to 10,-4, or face: a mood. buzz: true shakes it. old: true for a desk phone with a
 * dial, 50 wide, 34 tall.
 */
export const phone = part((c, t, { old = false, buzz = false, show, face: f, col = old ? '#e8604c' : '#3b4a55', glow: lit = '#8fd8ee' } = {}) => {
  const j = buzz ? sin(t * 70) : 0;
  shadow(c, 0, 0, old ? 29 : 15, old ? 4 : 2.6);
  if (old) {
    shape(c, smooth([[-17, -25], [17, -25], [22, -12], [25, -2], [22, 0], [-22, 0], [-25, -2], [-22, -12]], { k: .3 }), col, true, { off: [-3, -2], w: 1.7 });
    shape(c, oval(0, -11.6, 9.6, 9), CREAM, '#dcc7a2', { off: [-1.4, -1.4] });
    each(9, i => { const a = (i * 34 - 230) * RAD; fill(c, oval(6.4 * cos(a), -11.6 + 6 * sin(a), 1.25), INK); });
    shape(c, oval(0, -11.6, 2.8), col, null, { w: 1.2 });
    for (const q of SIDES) shape(c, rr(q * 9, -29, q * 14, -23, 1), darker(col), null, { w: 1.4 });
    at(c, 0, -28 - abs(j) * 1.4, { rot: j * 3 }, () => {
      const h = smooth([[-26, -3], [-19, -8], [0, -9.4], [19, -8], [26, -3], [24, 3.4], [15, 3.4], [12, -2], [0, -3], [-12, -2], [-15, 3.4], [-24, 3.4]],
        { k: .42 });
      shape(c, h, col, true, { off: [-1.6, -2.2], w: 1.7 });
      line(c, [[-17, -5.4], [-6, -7]], '#ffffff', 1.6, .4);
    });
    return;
  }
  at(c, j * .7, 0, { rot: j * 1.6 }, () => {
    shape(c, rr(-12.5, -48, 12.5, 0, 4), col, true, { off: [-2, -1.6], w: 1.7 });
    screenOf(c, rr(-10.4, -44, 10.4, -4, 2.2), lit, () => {
      if (show) return at(c, 0, 0, 1, show);
      if (f) return face(c, t, { y: -26, s: .72, skin: darker(lit), ...feel(f) });
      fill(c, poly([[-11, -20], [-11, -45], [6, -45]]), '#ffffff', .25);
      each(6, i => shape(c, rr(-7.6 + i % 3 * 5.6, -36 + Math.floor(i / 3) * 6, -3.4 + i % 3 * 5.6, -31.8 + Math.floor(i / 3) * 6, 1),
        [CORAL, GOLD, PAPER, TEAL, PAPER, AMBER][i], null, { w: .7 }));
    });
    fill(c, rr(-3, -46.6, 3, -45.6, .5), '#151a22');
  });
});
/** A lamp. Standing on the floor it is 48 wide, 120 tall; desk: true is a small bent one, 40 wide, 46 tall, that shines down to the right. on: 0..1. */
export const lamp = part((c, t, { on = 1, desk: small = false, col = small ? CORAL : '#f3cf7a', lean = 0 } = {}) => {
  if (small) {
    shadow(c, 0, 0, 17, 3);
    if (on) soft(c, poly([[9, -36], [21, -29], [44, 0], [0, 0]]), '#ffe9a8', 3, .5 * on, { mode: 'screen' });
    inked(c, poly([[-4, -3], [-13, -23], [5, -41]], true), STEEL, 2.4, 1.3);
    shape(c, oval(-13, -23, 2.6), '#8fa5a5');
    shape(c, smooth([[-14, 0], [-13, -3.6], [-4, -5.6], [5, -3.6], [6, 0]], { k: .4 }), col, true, { off: [-1.6, -1.4] });
    return at(c, 9, -38, { rot: -38 }, () => {
      shape(c, oval(0, 11.6, 11, 3), on ? '#fff3c4' : '#8a7a6a');
      const h = smooth([[-3.6, -6], [3.6, -6], [6, 0], [11, 11], [0, 13.4], [-11, 11], [-6, 0]], { k: .34 });
      shape(c, h, col, true, { off: [-2, -1], w: 1.6 });
    });
  }
  shadow(c, 0, 0, 22, 4);
  tip(c, lean, 15, () => {
    if (on) {
      glow(c, 0, -104, 70, '#ffd98a', .5 * on);
      soft(c, poly([[-20, -90], [20, -90], [44, 2], [-44, 2]]), '#ffe2a0', 3, .22 * on, { mode: 'screen' });
    }
    inked(c, [[0, -92], [0, -5]], '#d9a441', 2.2, 1.4);
    shape(c, smooth([[-15, 0], [-14, -3.4], [-4, -6.6], [4, -6.6], [14, -3.4], [15, 0]], { k: .4 }), '#d9a441', true, { off: [-3, -1.4], w: 1.6 });
    line(c, [[14, -91], [14, -78]], INK, 1.1); fill(c, oval(14, -76.4, 1.7), INK);
    const s = poly([[-11, -120], [11, -120], [23, -90], [-23, -90]]);
    shape(c, s, on ? mix('#8a7560', col, .3 + .7 * on) : '#8a7560', true, { off: [-4, 0], w: 1.8 });
    if (on) clip(c, s, () => glow(c, 0, -98, 20, '#fffbe6', .8 * on));
  });
});
/** A plant in a pot, 46 wide, 62 tall. col: leaves. droop: 0..1 when nobody waters it. */
export const plant = part((c, t, { col = '#5fae6a', pot = '#c9693f', droop: d = 0 } = {}) => {
  shadow(c, 0, 0, 17, 3);
  const w = sin(t * 1.6) * 1.2, g = mix(col, '#b59a4a', d * .7);
  for (const [x, y, s] of [[-17, -40, 1], [17, -43, 1], [-10, -55, .95], [11, -57, .95], [0, -62, 1.05]]) {
    const X = x * (1 + .5 * d) + w, Y = lerp(y, -24 + abs(x) * .2, d * .7), a = Math.atan2(Y + 24, X) / RAD;
    line(c, [[0, -20], [X * .35, lerp(-30, Y, .5)], [X * .8, Y * .92]], darker(g, .4), 2);
    at(c, X * .3, lerp(-24, Y, .3), { rot: a, s }, () => {
      shape(c, smooth([[0, 0], [9, -6.4], [20, -5.4], [28, 1], [18, 5.6], [8, 4.6]]), g, true, { off: [-1, -2] });
      line(c, [[4, 0], [21, .4]], darker(g, .3), 1);
    });
  }
  shape(c, poly([[-13, -18], [13, -18], [10, 0], [-10, 0]]), pot, true, { off: [-3.6, 0], w: 1.7 });
  shape(c, rr(-15, -23, 15, -16.6, 1.4), lighter(pot, .1), darker(pot), { off: [-3, -1.4], w: 1.7 });
});

// ============================================================ outdoors
/**
 * A small car from the side, facing right, 116 wide, 52 tall. The wheels turn while it moves: go is how far it has gone, in its own units.
 * rider(c): drawn in the window behind the glass, foot at 0,0. lights: true at night.
 */
export const car = part((c, t, { col = '#e8604c', go = 0, rider, lights = false, bounce = go ? 1 : 0 } = {}) => {
  shadow(c, 0, 0, 60, 5, .42);
  if (lights) soft(c, poly([[52, -26], [54, -20], [150, 2], [150, -40]]), '#fff0b8', 5, .4, { mode: 'screen' });
  at(c, 0, -abs(sin(t * 16)) * bounce, 1, () => {
    const glass = '#a9dcee';
    shape(c, rr(-60, -15, -50, -9, 2), '#cfd3e6', null, { w: 1.6 });
    shape(c, rr(50, -15, 60, -9, 2), '#cfd3e6', null, { w: 1.6 });
    const body = smooth([[-56, -12], [-57, -24], [-50, -31], [-36, -34], [-27, -47], [-16, -52], [8, -52], [19, -46], [29, -33], [46, -30], [55, -24],
      [56, -12], [48, -8], [-48, -8]], { k: .38 });
    shape(c, body, col, true, { off: [-1, -7], w: 1.9 });
    const back = smooth([[-31, -33], [-23, -44.6], [-15, -47.6], [-7, -47.6], [-7, -33]], { k: .24 }),
      front = smooth([[-3, -33], [-3, -47.6], [7, -47.6], [15, -43.4], [22.6, -33]], { k: .24 });
    for (const w of [back, front]) fill(c, w, glass);
    if (rider) clip(c, union(back, front), () => at(c, 6, -30, 1, rider));
    for (const [w, x] of [[back, -19], [front, 5]]) {
      clip(c, w, () => line(c, [[x - 4, -30], [x + 6, -50]], '#ffffff', 3.4, .45));
      line(c, w, INK, 1.7);
    }
    line(c, [[-5, -33], [-5, -10]], INK, 1.3); line(c, [[24, -32], [21, -10]], INK, 1.3, .8);
    line(c, [[-2, -27], [4, -27]], INK, 2);
    line(c, [[-46, -28.6], [-34, -30.4]], '#ffffff', 2.2, .4);
    shape(c, oval(51, -23.4, 3.6, 4.2), lights ? '#fffbe0' : '#ffe9a8', null, { w: 1.5 });
    shape(c, rr(-57, -26, -53.4, -19.6, 1.2), '#a8322c', null, { w: 1.3 });
  });
  for (const x of [-33, 34]) at(c, x, -11, { rot: go / 11 / RAD }, () => {
    shape(c, oval(0, 0, 11), '#3a3546', null, { w: 1.9 });
    shape(c, oval(0, 0, 5.8), '#e8ebf7', null, { w: 1.3 });
    each(5, i => line(c, [[0, 0], [4 * cos(i * PI * .4), 4 * sin(i * PI * .4)]], '#8b8fa8', 1.2));
    fill(c, oval(0, 0, 1.5), INK);
  });
});
/** A little house, 108 wide, 112 tall. lit: 0..1 window light. */
export const house = part((c, t, { col = '#8fd3c4', roof = '#24605f', lit = 0 } = {}) => {
  const light = mix('#2c6f74', '#ffe07a', lit), panel = lighter(roof, .18), W1 = rr(8, -52, 36, -26);
  shape(c, rr(-44, -70, 44, 0), col, true, { off: [-9, 0], w: 2 });
  shape(c, poly([[-54, -66], [0, -112], [54, -66], [47, -61], [0, -101], [-47, -61]]), roof, true, { off: [-2, -4], w: 2 });
  fill(c, poly([[-43, -64], [0, -99.6], [43, -64]]), col);
  shape(c, oval(0, -79, 7), light, null, { w: 1.8 });
  shape(c, rr(-30, -46, -4, 0, 2), panel, true, { off: [-4, -2], w: 1.9 });
  shape(c, oval(-9, -21, 1.7), GOLD, null, { w: 1.2 });
  shape(c, rr(-24, -41, -10, -30, 1.5), lighter(roof, .5), null, { w: 1.4 });
  if (lit) soft(c, rr(3, -57, 41, -21), GOLD, 5, .35 * lit);
  fill(c, W1, light);
  line(c, W1, INK, 4.6); line(c, W1, PAPER, 2.4);
  clip(c, W1, () => inked(c, [[22, -60], [22, -20]], PAPER, 1.4, .8));
  shape(c, rr(5, -26, 39, -22.6), PAPER, null, { w: 1.6 });
  shape(c, rr(-35, -4, 1, 2, 1), '#e8dcc0', true, { off: [-1, -2], w: 1.6 });
});
/** A tree, 70 wide, 104 tall. season: summer autumn spring winter. */
export const tree = part((c, t, { season = 'summer', seed = 1 } = {}) => {
  const col = { summer: '#5fae6a', autumn: '#e8903c', spring: '#f0a9b8', winter: '#eaf1f8' }[season], w = sin(t * 1.3 + seed) * .8;
  shadow(c, 0, 0, 28, 5);
  shape(c, smooth([[-6, 0], [-4, -24], [-5, -46], [5, -46], [4, -24], [7, 0]], { k: .3 }), '#8a5a3c', true, { off: [-2.6, 0], w: 1.8 });
  line(c, [[1, -34], [10, -48]], INK, 4); line(c, [[1, -34], [10, -48]], '#8a5a3c', 1.6);
  const crown = union(fluff(-14 + w, -58, 20, 19, { n: 8, b: 3.4, seed }), fluff(15 + w, -60, 19, 19, { n: 8, b: 3.4, seed: seed + 1 }),
    fluff(w, -80, 21, 20, { n: 8, b: 3.4, seed: seed + 2 }));
  shape(c, crown, col, true, { off: [-5, -6], w: 1.8 });
  for (const [x, y] of [[-12, -84], [6, -90], [-20, -62], [10, -66]]) line(c, [[x + w - 4, y + 2], [x + w, y - 1.4], [x + w + 4, y + 1]], lighter(col, .35), 2);
});
/** A radio mast, 52 wide, 166 tall. on: its light blinks. */
export const tower = part((c, t, { on = true, col = CORAL } = {}) => {
  const e = y => 26 * (1 - y / 150) + 3, b = on ? .5 + .5 * sin(t * 7) : 0;
  for (const [w, q0] of [[5.4, INK], [2.6, '#e9efe9']]) {
    each(6, i => {
      const a = i * 23.4, d = a + 23.4, k = w < 3 && i % 2 ? col : q0;
      for (const q of SIDES) { line(c, [[q * e(a), -a], [q * e(d), -d]], k, w); line(c, [[q * e(a), -a], [-q * e(d), -d]], k, w * .62); }
      line(c, [[-e(d), -d], [e(d), -d]], k, w * .8);
    });
    line(c, [[0, -141], [0, -160]], q0, w);
  }
  if (on) glow(c, 0, -162, 16, col, .7 * b);
  shape(c, oval(0, -162, 4.4), mix('#a83e33', '#ffb3a4', b), null, { w: 1.8 });
});
/** A traffic light on its pole, 32 wide, 90 tall. light: red amber green. */
export const trafficLight = part((c, t, { light = 'red' } = {}) => {
  shape(c, rr(-2.4, -48, 2.4, 0, .8), '#4a4c5e', true, { off: [-1, 0], w: 1.5 });
  shape(c, rr(-16, -90, 16, -12, 5), '#2f3042', true, { off: [-2, -2], w: 1.8 });
  ['red', 'amber', 'green'].forEach((n, i) => {
    const y = -77 + i * 26, on = n === light, col = [CORAL, GOLD, '#a5ecc9'][i];
    if (on) glow(c, 0, y, 21, col, .7);
    shape(c, oval(0, y, 9.4), on ? col : '#4a4c5e', null, { w: 1.4 });
  });
});

// ============================================================ little signs, all centred
/** A gold star, 2 r across. face: a mood. */
export const star = part((c, t, { r = 19, col = GOLD, face: f } = {}) => {
  shape(c, star5(r), col, true, { off: [-r * .1, -r * .1], w: max(1.4, r * .07) });
  if (f) face(c, t, { y: -r * .08, s: r / 24, skin: darker(col), ...feel(f) });
});
/** A heart, 36 across. broken: 0..1 pulls it apart. beat: true. */
export const heart = part((c, t, { col = '#e8604c', broken = 0, beat = false } = {}) => {
  const p = new Path2D(), s = beat ? 1 + .09 * max(0, sin(t * 7)) ** 3 : 1;
  p.moveTo(0, 16); p.bezierCurveTo(-8, 9, -18, 2, -18, -6); p.bezierCurveTo(-18, -16, -5, -19, 0, -9); p.bezierCurveTo(5, -19, 18, -16, 18, -6);
  p.bezierCurveTo(18, 2, 8, 9, 0, 16); p.closePath();
  if (!broken) return at(c, 0, 0, s, () => { shape(c, p, col, true, { off: [-2, -2], w: 1.6 });
    line(c, [[-13, -6], [-10.6, -10.4], [-7, -11.6]], '#ffffff', 2.2, .6); });
  const zig = [[0, -30], [0, -9], [-4.4, -4], [3.4, 1], [-3, 6], [0, 16], [0, 30]];
  for (const q of SIDES) at(c, q * 4 * broken, 0, { rot: q * 9 * broken }, () =>
    shape(c, overlap(p, poly([...zig, [q * 40, 30], [q * 40, -30]])), col, true, { off: [-2, -2], w: 1.6 }));
});
/** A music note, 12 wide, 20 tall. */
export const musicNote = part((c, t, { col = CORAL } = {}) => {
  const p = union(moved(oval(0, 0, 3.6, 2.7), -3, 6, -16), poly([[-.9, 6], [-.9, -8], [8, -10], [8, -5.8], [1.1, -4.2], [1.1, 6]]));
  shape(c, p, col, null, { w: 1.7 });
});
/** Letters Z drifting up from a sleeper, about 30 wide and 40 tall, starting at 0,0. */
export const snooze = part((c, t, { col = '#dfe9ff' } = {}) => each(3, i => {
  const u = (t * .35 + i / 3) % 1, s = 2 + 4 * u;
  c.save();
  c.globalAlpha *= sin(PI * u);
  at(c, 6 + u * 20 + 3 * sin(u * 7), -u * 38, s, () => inked(c, poly([[-1, -1], [1, -1], [-1, 1], [1, 1]], true), col, .5, .3));
  c.restore();
}));
/** A tick or a cross in a round badge, 26 across. ok: false for the cross. */
export const badge = part((c, t, { ok = true, col = ok ? '#7fd8a8' : CORAL } = {}) => {
  shape(c, oval(0, 0, 13), col, true, { off: [-1.6, -1.8], w: 1.6 });
  if (ok) line(c, poly([[-5.6, .4], [-1.6, 4.6], [6, -4.6]], true), INK, 2.8);
  else for (const q of SIDES) line(c, [[-4.6, -4.6 * q], [4.6, 4.6 * q]], INK, 2.8);
});

// The words on a film, in Geist, the typeface Claude-Mem uses everywhere.
//
// caption(c, t, words, from, to, { y, size, hot, accent })   the narrator: cream, each word fading up in reading order
// paper(c, t, words, from, to, { y, size, tail, tilt, type })   what someone really wrote, on a card. tail -1 or 1 points down at the speaker.
//                                type: seconds a letter, like .05, to have it typed out
// label(c, t, words, from, to, { y, size, accent })   small and typewritten: who is speaking, or when
// number(c, text, x, y, size, col)   plain letters to put on a thing you drew, centred on x
//
// '|' starts a new line. *word* takes the accent color. y is the first baseline. Long lines shrink to fit.
import { fileURLToPath } from 'node:url';
import { GlobalFonts } from './canvas.mjs';
import { W, H, alpha, clamp, layer } from './draw.mjs';

const at = path => fileURLToPath(new URL(path, import.meta.url)), GEIST = '../../../ui/assets/fonts/';
for (const [file, name] of [['geist-latin', 'Geist'], ['geist-latin-ext', 'Geist Ext'], ['geist-cyrillic', 'Geist Cyr'], ['geist-mono-latin', 'Geist Mono'], ['geist-mono-latin-ext', 'Geist Mono Ext']]) GlobalFonts.registerFromPath(at(`${GEIST}${file}-wght-normal.woff2`), name);
GlobalFonts.registerFromPath(at('../../../ui/personal-ai/fonts/caveat-latin-wght-normal.woff2'), 'Caveat');
const FALL = '"PingFang SC","Hiragino Sans","Apple SD Gothic Neo","Microsoft YaHei","Yu Gothic","Malgun Gothic","Noto Sans CJK SC","Segoe UI",sans-serif';
export const BODY = `Geist,"Geist Ext","Geist Cyr",${FALL}`, MONO = `"Geist Mono","Geist Mono Ext",${FALL}`, HAND = `Caveat,"Geist Ext",${FALL}`;
export const CREAM = '#fbf6ea', NIGHT = '#0a0a14', GOLD = '#ffd75e';

/** 0 to 1 between a and b, quick at first and then settling. */
export const settle = (t, a, b) => 1 - (1 - clamp((t - a) / (b - a))) ** 3;
export function type(c, size, family = BODY, weight = 600) { c.font = `${weight} ${size}px ${family}`; c.letterSpacing = `${size * (family === MONO ? -.02 : family === HAND ? 0 : -.028)}px`; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; }
const wide = (c, s) => c.measureText(s).width;

/** '*one* sock|a week.' as lines of { s, hot }. A star may sit outside the full stop. */
export const lines = words => words.split('|').map(line => { let on = false; return line.trim().split(/\s+/).map(w => { const from = on || /^[“"'(]*\*/.test(w); if ((w.match(/\*/g) || []).length % 2) on = !on; return { s: w.replace(/\*/g, ''), hot: from }; }); });
export const plainWords = words => words.replace(/\*/g, '').replace(/\s*\|\s*/g, ' ');
/** Every word with its place, and the size it had to shrink to. */
function lay(c, words, size, limit) {
  const rows = lines(words), measure = z => { type(c, z); return rows.map(r => r.reduce((x, w, i) => x + (i ? z * .235 : 0) + (w.w = wide(c, w.s)), 0)); };
  let sums = measure(size); const most = Math.max(...sums);
  if (most > limit) sums = measure(size *= limit / most);
  return { rows, sums, size };
}
/** No outline: two soft shadows hold the letters off a busy picture. */
function lit(c, s, x, y, size, col, a) {
  c.save(); c.globalAlpha *= a; c.fillStyle = col;
  c.shadowColor = alpha(NIGHT, .6); c.shadowBlur = size * .5; c.shadowOffsetY = 6; c.fillText(s, x, y);
  c.shadowBlur = 12; c.shadowOffsetY = 3; c.fillText(s, x, y); c.restore();
}

export function caption(c, t, words, from, to, { y = 330, size = 90, hot, accent = GOLD, gap = .085, lead = 1.1, limit = 930 } = {}) {
  if (t < from || t >= to) return;
  c.save(); const L = lay(c, words, size, limit), gone = 1 - settle(t, to - .12, to); let n = 0;
  L.rows.forEach((row, i) => { let x = W / 2 - L.sums[i] / 2; for (const w of row) { const k = settle(t, from + n * gap, from + n * gap + .3); if (t > from + n * gap) lit(c, w.s, x, y + i * L.size * lead + 16 * (1 - k), L.size, w.hot || hot?.includes(w.s) ? accent : CREAM, k * gone); x += w.w + L.size * .235; n++; } });
  c.restore();
}
export function paper(c, t, words, from, to, { y = 420, size = 80, tail = 0, tilt = 0, type: typed = 0, ink = '#1d1a26', accent = '#b8432f', card = CREAM } = {}) {
  if (t < from || t >= to) return;
  c.save(); const L = lay(c, words, size, 850), lead = 1.18, w = Math.max(...L.sums) + 104, h = L.rows.length * L.size * lead + 66, k = settle(t, from, from + .28), a = k * (1 - settle(t, to - .12, to)); let n = 0;
  c.globalAlpha *= a; c.translate(W / 2, y - L.size * .88 - 33 + h / 2 + 22 * (1 - k)); c.rotate(tilt * Math.PI / 180);
  c.beginPath(); c.roundRect(-w / 2, -h / 2, w, h, 24);
  if (tail) { const x = tail * (w / 2 - 120); c.moveTo(x - 34, h / 2 - 2); c.lineTo(x + 34, h / 2 - 2); c.lineTo(x + 44 * tail, h / 2 + 58); c.closePath(); }
  c.fillStyle = card; c.shadowColor = alpha(NIGHT, .42); c.shadowBlur = 44; c.shadowOffsetY = 16; c.fill(); c.shadowColor = 'transparent';
  L.rows.forEach((row, i) => { let x = -L.sums[i] / 2; for (const o of row) { const letters = [...o.s], s = typed ? letters.slice(0, Math.max(0, Math.floor((t - from - .1) / typed) - n)).join('') : o.s; c.fillStyle = o.hot ? accent : ink; c.fillText(s, x, -h / 2 + 33 + L.size * (.88 + i * lead)); x += o.w + L.size * .235; n += letters.length + 1; } });
  c.restore();
}
export function label(c, t, words, from, to, { y = 240, size = 46, accent = GOLD } = {}) {
  if (t < from || t >= to) return;
  c.save(); type(c, size, MONO, 500); const w = wide(c, words); if (w > 940) type(c, size *= 940 / w, MONO, 500);
  lit(c, words, W / 2 - Math.min(w, 940) / 2, y, size, accent, settle(t, from, from + .3) * (1 - settle(t, to - .12, to))); c.restore();
}
export function number(c, text, x, y, size, col = '#1d1a26', { family = BODY, weight = 700 } = {}) { c.save(); type(c, size, family, weight); c.fillStyle = col; c.fillText(text, x - wide(c, text) / 2, y); c.restore(); }

/* ---------- the ending ---------- */
export const ENDING = 3.3;
/** t runs 0 to ENDING. `last` is the film's last full picture, `page` the owner's address, like my-space.ai/name. */
export function ending(c, t, last, logo, page, { shade = NIGHT, accent = GOLD } = {}) {
  const q = settle(t, 0, .55), z = 1 + .03 * t / ENDING, about = (y, f) => { c.save(); c.translate(W / 2, y); c.scale(z, z); c.translate(-W / 2, -y); f(); c.restore(); };
  about(H / 2, () => layer(c, { blur: 42 * q }, g => { if (q) g.drawImage(last, -W * .1, -H * .1, W * 1.2, H * 1.2); g.drawImage(last, 0, 0); })) /* the bigger one keeps the blur from fading at the edges */;
  c.fillStyle = alpha(shade, .8 * q); c.fillRect(0, 0, W, H);
  about(940, () => {
    const k = settle(t, .25, .8), u = settle(t, .65, 1.15), w = 860, h = w * logo.height / logo.width;
    if (t > .25) { c.save(); c.globalAlpha = k; c.imageSmoothingQuality = 'high'; c.drawImage(logo, W / 2 - w / 2, 860 - h / 2 + 26 * (1 - k), w, h); c.restore(); }
    if (t > .65) {
      const cut = page.indexOf('/') + 1, a = cut ? page.slice(0, cut) : page, b = cut ? page.slice(cut) : ''; let size = 68; c.save(); type(c, size, MONO, 500);
      const full = wide(c, page); if (full > 920) type(c, size *= 920 / full, MONO, 500); const wa = wide(c, a), x = W / 2 - (wa + (b ? wide(c, b) : 0)) / 2, y = 1096 + 16 * (1 - u);
      c.globalAlpha = .86 * u; c.fillStyle = CREAM; c.fillText(a, x, y); c.globalAlpha = u; c.fillStyle = accent; if (b) c.fillText(b, x + wa, y); c.restore();
    }
  });
  const out = settle(t, ENDING - .35, ENDING - .02); if (out) { c.fillStyle = alpha(shade, out); c.fillRect(0, 0, W, H); }
}

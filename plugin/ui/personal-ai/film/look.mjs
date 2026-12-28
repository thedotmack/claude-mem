// The look: one set of colors per story. Every part is drawn once in plain
// colors, then the light decides what you see.
//   night  darkest, under the words      deep   shadow color
//   base   walls, sky, big things        key    the light, one strong color
//   cream  paper, eyes, words            pop    one small accent
export const COLORS = {
  midnight: { night: '#060c2c', deep: '#13265f', base: '#3355b4', key: '#ffcb45', cream: '#fff1cf', pop: '#ff7d68' },
  plum:     { night: '#1c0512', deep: '#430f2a', base: '#8d2c62', key: '#ffac33', cream: '#ffeed2', pop: '#ee3f7c' },
  reef:     { night: '#021a1a', deep: '#06403f', base: '#1f8a83', key: '#ff7a63', cream: '#ffe6cf', pop: '#ffc15a' },
  forest:   { night: '#041507', deep: '#0d3a1d', base: '#33803f', key: '#ffc93f', cream: '#fff2cc', pop: '#ff8a3c' },
  disco:    { night: '#1d0526', deep: '#430f5c', base: '#9430ab', key: '#ffb42c', cream: '#ffeed6', pop: '#f0419f' },
  ember:    { night: '#03141b', deep: '#0d3340', base: '#b2331f', key: '#ffad3f', cream: '#fff0d2', pop: '#2fa7a0' },
  meadow:   { night: '#0a1f0f', deep: '#1d4a2b', base: '#86ad78', key: '#fff0b0', cream: '#fff8e4', pop: '#e0402f' },
  cocoa:    { night: '#1e0b04', deep: '#55290f', base: '#8bb897', key: '#ffe0a0', cream: '#fff3dc', pop: '#e5863a' },
};
const N = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const X = (a) => '#' + a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
export const mix = (a, b, t) => { const p = N(a), q = N(b); return X(p.map((v, i) => v + (q[i] - v) * t)); };
export const rgb = (h) => N(h).map((v) => v / 255);
/** Colors from a name, or from a story's own `deep` and `pop`. */
export function palette(name, deep, pop) {
  if (deep && pop) return { night: mix(deep, '#000000', .55), deep, base: mix(deep, pop, .3), key: pop, cream: mix(pop, '#fffaf0', .85), pop: mix(pop, '#ff5a3c', .4) };
  return COLORS[name] || COLORS.midnight;
}

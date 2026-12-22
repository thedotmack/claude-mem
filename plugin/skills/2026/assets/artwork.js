// Original Claude-Mem 2026 foil and orbital card designs, adapted for this skill.
// These functions receive a fixed aggregate projection, never the account,
// database rows, private moments or the rendered page.
const tau = Math.PI * 2;
const nfmt = (v) => v.toLocaleString('en-US');
const mon = (key, short = false) =>
  new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: short ? 'short' : 'long' });
const date = (key, short = false) => mon(key, short) + ' ' + Number(key.slice(-2));
const spanDates = (a, b) =>
  a === b
    ? date(a, true)
    : date(a, true) + '–' + (a.slice(0, 7) === b.slice(0, 7) ? Number(b.slice(-2)) : date(b, true));
const titleLines = (label) => {
  const split = label.lastIndexOf(' ');
  return [label.slice(0, split), label.slice(split + 1)];
};
const kinds = {
  decision: ['A decision', 'Decisions'],
  discovery: ['A discovery', 'Discoveries'],
  feature: ['A feature', 'Features'],
  change: ['A change', 'Changes'],
  refactor: ['A refactor', 'Refactors'],
  bugfix: ['A bug fix', 'Bug fixes'],
};
const presets = [
  ['#ff9d82', '#ff8ad8', '#ab88ff', '#7fdaff', '#73ffd1', '#fff0ad', '#ffaaa0'],
  ['#aefff4', '#83dafa', '#c2a7ff', '#f7b1ef', '#ffebb8', '#c5ffa9', '#aefff4'],
  ['#ffcd89', '#ff9888', '#ff9cca', '#9ea5ff', '#80f7ff', '#c0ffb0', '#ffcd89'],
];
function newCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
function fillStops(gradient, colors) {
  colors.forEach((v, i) => gradient.addColorStop(i / (colors.length - 1), v));
  return gradient;
}
function radial(ctx, x, y, r, colors) {
  return fillStops(ctx.createRadialGradient(x, y, 0, x, y, r), colors);
}
function linear(ctx, x, y, x2, y2, colors) {
  return fillStops(ctx.createLinearGradient(x, y, x2, y2), colors);
}
function disk(ctx, x, y, r, fill) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, tau);
  ctx.fillStyle = fill;
  ctx.fill();
}
function glyph(ctx, image, x, y, w, color) {
  const c = newCanvas(Math.ceil(w));
  const g = c.getContext('2d');
  g.drawImage(image, 0, 0.022 * w, w, 0.956 * w);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, w, w);
  ctx.drawImage(c, x - w / 2, y - w / 2);
}
function identity(s) {
  // Category breadth and days vary the shape. Month volume drives each ridge.
  const n = Object.values(s.counts).filter(Boolean).length;
  const leaves = 3 + n + Math.min(6, Math.floor(Math.sqrt(s.active) / 2)) + (s.streak.length % 3);
  const twist = 0.44 + (s.counts[s.kind] / s.total) * 0.92 + (s.kind === 'feature' ? 0.42 : 0);
  const angle = (s.months.indexOf(Math.max(...s.months)) * tau) / 12;
  const palette = presets[{ discovery: 1, feature: 2 }[s.kind] || 0];
  return { leaves, twist, angle, palette };
}
function foil(s, image) {
  const { leaves: N, twist, angle, palette: pal } = identity(s);
  const c = newCanvas(1080),
    g = c.getContext('2d');
  const high = Math.max(...s.months),
    mix = s.months.map((x) => Math.sqrt(x / high));
  const energy = (i) => {
    const u = 0.5 - 0.5 * Math.cos(Math.PI * ((i * 12) % 1)),
      k = Math.floor(12 * i);
    return mix[(k + 12) % 12] * (1 - u) + mix[(k + 13) % 12] * u;
  };
  g.translate(540, 540);
  const ring = g.createConicGradient
    ? fillStops(g.createConicGradient(angle, 0, 0), pal)
    : linear(g, -350, -350, 350, 350, pal);
  const light = linear(g, -320, -420, 320, 420, ['#fffeea', '#a1e6ff', '#fdb7dd', '#fffbb4', '#b4efff', '#c4adff']);
  const points = (a, t, offset = 0) => {
    const ang = (t / N) * tau + a * twist - Math.PI / 2;
    const volume = energy(t / N),
      ratio = moist(a, s);
    const r =
      99 +
      a ** 0.86 * (304 + 95 * volume) * (1 - (ratio * (1 - Math.cos(t * tau + 0.3 * Math.cos(2 * ang)))) / 2) +
      offset;
    return [r * Math.cos(ang), r * Math.sin(ang)];
  };
  function moist(a, story) {
    return 0.22 + 0.1 * (1 - story.active / 365) + 0.078 * Math.sin(4 * a);
  }
  function contour(a, shift) {
    g.beginPath();
    for (let k = 0; k <= N * 62; k++) {
      const [x, y] = points(a, k / 62, shift);
      if (!k) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
  }
  g.save();
  contour(1, 0);
  g.shadowColor = '#9b94f75c';
  g.shadowBlur = 38;
  g.fillStyle = '#232136';
  g.fill();
  g.restore();
  g.lineJoin = 'round';
  for (let a = 158; a >= 0; a--) {
    const p = a / 158,
      band = Math.pow(Math.cos(p * Math.PI * 2.72 + 0.05), 4);
    contour(p, 0);
    g.fillStyle = ring;
    g.fill();
    g.fillStyle = 'rgba(15,12,58,' + (0.015 + 0.78 * band) + ')';
    g.fill();
    g.strokeStyle = a % 7 === 1 ? '#fffdf6a9' : '#18123a33';
    g.lineWidth = a % 7 === 1 ? 2.4 : 1.08;
    g.stroke();
  }
  g.save();
  contour(1, 0);
  g.clip();
  g.globalCompositeOperation = 'screen';
  if (g.createConicGradient) {
    g.fillStyle = fillStops(g.createConicGradient(0.44 + angle, 0, 0), [
      '#d5c4ff14',
      '#fffde280',
      '#dbc5ff1c',
      '#f2cdff1c',
      '#fbe4cf73',
      '#deeeff1b',
      '#d5c4ff14',
    ]);
    g.fillRect(-508, -508, 1016, 1016);
  }
  g.restore();
  disk(g, 0, 0, 128, radial(g, 0, 0, 128, ['#110e25', '#130f23cc', '#14112b00']));
  disk(g, 0, 0, 102, light);
  disk(g, 0, 0, 97, '#111124');
  glyph(g, image, 0, 0, 137, '#f8f7ff');
  return c;
}
function paintType(g, text, x, y, size, weight, fill, options = {}) {
  const { max = 970, align = 'left', mono = false, gap = mono ? 0.05 : -0.036 } = options;
  g.fillStyle = fill;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.font = weight + ' ' + size + 'px ' + (mono ? 'Mono, monospace' : 'Geist, sans-serif');
  if ('letterSpacing' in g) g.letterSpacing = size * gap + 'px';
  g.fillText(text, x, y, max);
}
function layoutCard(s, mode, print, logo, word, vertical = false) {
  if (mode === 'identity') return shareCard(s, logo, word, print, vertical);
  const c = newCanvas(1080, vertical ? 1920 : 1350),
    g = c.getContext('2d'),
    h = c.height;
  const ink = '#101025',
    light = '#fffcff';
  const year = mode === 'year',
    run = mode === 'run';
  const fg = year ? ink : light,
    detail = year ? '#26203e' : '#ffbd9f';
  const bg = year ? ['#bdffe5', '#c0dcff', '#c4b1ff', '#ffcce5', '#fff4bd'] : ['#291422', '#15101c', '#0c0b16'];
  g.fillStyle = linear(g, 0, 0, 1080, h, bg);
  g.fillRect(0, 0, c.width, c.height);
  function inner(x, y, w, h, r, col) {
    g.fillStyle = col;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  }
  function paintGlow(x, y, r, color) {
    g.fillStyle = radial(g, x, y, r, [color, color.slice(0, 7) + '00']);
    g.fillRect(0, 0, 1080, h);
  }
  function trim(colors, sz, r = 49) {
    g.lineWidth = sz;
    g.strokeStyle = linear(g, 0, 180, 1080, 1170, colors);
    g.beginPath();
    g.roundRect(18, 18, 1044, h - 36, r);
    g.stroke();
  }
  if (year) {
    paintGlow(990, 45, 930, '#ffa9dbe6');
    paintGlow(840, h - 224, 780, '#82e5ffc9');
    for (let x = -1450; x < 1300; x += 10) {
      g.lineWidth = 1.6;
      g.strokeStyle = '#ffffff55';
      g.beginPath();
      g.moveTo(x, h + 17);
      g.lineTo(x + 950, -20);
      g.stroke();
    }
    trim(['#ffffffba', '#ffffff57', '#ffffffd9', '#ffffff75'], 8);
  } else {
    g.globalAlpha = 0.031;
    glyph(g, logo, 840, 514, 1490, light);
    g.globalAlpha = 1;
    paintGlow(540, h / 2, 655, '#f8713b4c');
    trim(['#ff946e', '#ffedd4', '#ff7d69', '#fdbcf2', '#ffb794'], 23);
  }
  // Keep the artwork and copy in the safe center of a 9:16 story.
  g.translate(0, (h - 1350) / 2);
  glyph(g, logo, 116, 121, 75, year ? ink : '#ef704a');
  if (year) {
    const band = newCanvas(510, 75),
      q = band.getContext('2d');
    q.drawImage(word, 0, 3, 510, 69);
    q.globalCompositeOperation = 'source-in';
    q.fillStyle = ink;
    q.fillRect(0, 0, 510, 75);
    g.drawImage(band, 169, 94, 370, 55);
  } else g.drawImage(word, 169, 97, 370, 50);
  paintType(g, '/2026', 1000, 116, 52, 670, fg, { align: 'right', mono: true });
  paintType(g, s.scope, 1000, 163, 32, 575, detail, { align: 'right', mono: true });
  const rule = (y) => inner(80, y, 920, 3, 2, year ? '#12132b73' : '#dce1ff4a');
  rule(203);
  if (run) {
    const streak = s.streak.length > 1;
    const count = streak ? s.streak.length : s.peak.count;
    const dots = Math.min(365, count);
    g.save();
    g.translate(540, 619);
    g.beginPath();
    g.arc(0, 0, 342, 0, tau);
    g.strokeStyle = '#fbadaa99';
    g.lineWidth = 3;
    g.stroke();
    for (let i = 0; i < dots; i++) {
      const angle = (i * tau) / dots,
        x = 342 * Math.sin(angle),
        y = -342 * Math.cos(angle),
        size = Math.min(64, 832 / dots);
      const bright = i === 0;
      if (bright) {
        g.shadowColor = '#fff5a5';
        g.shadowBlur = 39;
      }
      const grad = g.createRadialGradient(
        x - size * 0.42,
        y - size * 0.66,
        size * 0.06,
        x - size * 0.29,
        y - size * 0.24,
        size * 1.34,
      );
      fillStops(
        grad,
        bright
          ? ['#ffffff', '#fff9d1', '#ffe691', '#ffbe69', '#e89740']
          : ['#ffffff', '#ffdec5', '#ffa16d', '#aa3536', '#ff9f80'],
      );
      disk(g, x, y, size, grad);
      g.shadowBlur = 0;
    }
    g.restore();
    const numberSize = Math.min(382, 805 / nfmt(count).length);
    paintType(g, nfmt(count), 531, 619 + 0.33 * numberSize, numberSize, 840, fg, {
      align: 'center',
      gap: -0.048,
      max: 530,
    });
    paintType(
      g,
      streak ? 'days in a row' : count === 1 ? 'memory saved' : 'memories in a day',
      540,
      1134,
      106,
      775,
      fg,
      { align: 'center', max: 928 },
    );
    const caption = streak
      ? spanDates(s.streak.from, s.streak.to) + '   /   ' + nfmt(s.streak.total) + ' SAVED'
      : date(s.peak.date) + '   /   ' + (s.active === 1 ? 'DAY ONE' : 'PEAK DAY');
    paintType(g, caption.toUpperCase(), 540, 1243, 47, 625, detail, { align: 'center', mono: true, max: 892 });
  } else {
    g.save();
    g.translate(958, 842);
    g.rotate(0.39);
    g.drawImage(print, -398, -398, 796, 796);
    g.restore();
    paintType(g, nfmt(s.total), 65, 457, 257, 831, fg, { max: 928, gap: -0.058 });
    paintType(g, s.total === 1 ? 'memory' : 'memories', 84, 579, 96, 690, fg, { max: 494 });
    paintType(g, nfmt(s.active), 79, 820, 137, 835, fg, { gap: -0.057 });
    paintType(g, s.active === 1 ? 'active day' : 'active days', 85, 892, 60, 570, fg, { gap: -0.04 });
    paintType(g, nfmt(s.sessions), 78, 1061, 139, 835, fg, { max: 480 });
    paintType(g, s.sessions === 1 ? 'session' : 'sessions', 85, 1132, 60, 570, fg, { gap: -0.04 });
    rule(1195);
    paintType(g, spanDates(s.first, s.last).toUpperCase(), 82, 1275, 45, 640, ink, { mono: true });
    paintType(g, 'cmem.ai', 995, 1275, 45, 640, ink, { align: 'right', mono: true });
  }
  return c;
}

// Draw both columns from the same baseline and scale. Day labels show which
// dates contribute to each total. Only the three-week comparison goes here.
function weekendCard(g, hero, vertical) {
  const { weekdays, weekends, from, to } = hero.weekend;
  const [first, last] = titleLines(hero.label);
  const ink = '#0b0d1c';
  g.save();
  g.translate(0, vertical ? 275 : 0);
  paintType(g, first, 80, 323, 132, 770, '#fff', { max: 906, gap: -0.055 });
  paintType(g, last + '.', 80, 458, 132, 770, '#fff', { max: 906, gap: -0.055 });
  paintType(g, hero.line, 84, 551, 49, 570, '#dce6ff', { max: 910 });
  paintType(g, hero.proof, 84, 609, 49, 570, '#dce6ff', { max: 910 });
  const steel = ['#f1f5ff', '#a2b0cb', '#e0e6f2', '#929db6'];
  const foil = ['#faa7d3', '#aaecff', '#bdaeff', '#fff3ba', '#affcdc', '#ffbddd'];
  function column(x, count, days, colors) {
    const h = (390 * count) / Math.max(weekdays, weekends);
    const w = 398;
    g.save();
    g.translate(x, 1122 - h);
    const face = linear(g, 0, 0, w, h, colors);
    g.fillStyle = face;
    g.fillRect(0, 0, w, h);
    g.transform(1, -0.75, 0, 1, w, 0);
    g.fillRect(0, 0, 30, h);
    g.fillStyle = '#181a3b80';
    g.fillRect(0, 0, 30, h);
    g.restore();
    g.save();
    g.translate(x, 1122 - h);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(30, -22.5);
    g.lineTo(w + 30, -22.5);
    g.lineTo(w, 0);
    g.closePath();
    g.fillStyle = face;
    g.fill();
    g.fillStyle = '#ffffff6b';
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#ffffffaa';
    g.stroke();
    const label = days.length === 2 ? 'SAT – SUN' : 'MON – FRI';
    paintType(g, label, 28, 66, 26, 635, ink, { mono: true });
    paintType(g, nfmt(count), 23, 176, 96, 760, ink, { max: 352, gap: -0.052 });
    paintType(g, 'memories', 30, 222, 35, 545, ink);
    for (const [i, day] of days.entries()) {
      const dx = 30 + i * 67;
      g.beginPath();
      g.roundRect(dx, h - 76, 57, 46, 8);
      g.fillStyle = '#11132618';
      g.fill();
      g.strokeStyle = '#11132655';
      g.stroke();
      paintType(g, day, dx + 28.5, h - 45, 23, 660, ink, { mono: true, align: 'center' });
    }
    g.restore();
  }
  column(85, weekdays, ['MO', 'TU', 'WE', 'TH', 'FR'], steel);
  column(549, weekends, ['SA', 'SU'], foil);
  g.fillStyle = '#dfe6ff34';
  g.fillRect(76, 1195, 928, 2);
  const range = spanDates(from, to).toUpperCase() + ', 2026';
  paintType(g, range, 82, 1270, 34, 575, '#c1ceee', { max: 655, mono: true });
  paintType(g, '/2026', 993, 1270, 38, 640, '#f6eeff', { align: 'right', mono: true });
  g.restore();
}

function shareCard(story, logo, word, print, vertical) {
  const c = newCanvas(1080, vertical ? 1920 : 1350),
    g = c.getContext('2d'),
    h = c.height;
  const milk = '#fffefe',
    ink = '#0a0a16',
    muted = '#c1ceee',
    spectrum = ['#ffa990', '#ffb2e4', '#bcb3ff', '#a4edff', '#a7ffd6', '#fff2bb', '#ffb89d'];
  const [firstLine, secondLine] = titleLines(story.hero.label);
  const wrap = firstLine.includes(' ');
  const x = 540,
    cy = (vertical ? 815 : 543) - (wrap ? 48 : 0),
    scale = (vertical ? 1.17 : 1) * (wrap ? 0.86 : 1);
  const type = (
    s,
    xx,
    y,
    size,
    weight = 700,
    color = milk,
    limit = 956,
    align = 'center',
    mono = false,
    gap = mono ? 0.055 : -0.038,
  ) => paintType(g, s, xx, y, size, weight, color, { align, max: limit, gap, mono });
  const ring = (inset, stroke, weight) => {
    g.beginPath();
    g.roundRect(inset, inset, 1080 - 2 * inset, h - inset * 2, 55 - inset * 0.46);
    g.lineWidth = weight;
    g.strokeStyle = stroke;
    g.stroke();
  };
  g.fillStyle = ink;
  g.fillRect(0, 0, 1080, h);
  function glow(xx, yy, r, str) {
    disk(g, xx, yy, r, radial(g, xx, yy, r, [str, str.slice(0, 7) + '00']));
  }
  glow(800, h - 64, 597, '#4926346e');
  glow(114, 325, 692, '#252a66a9');
  glow(647, cy - 110, 820, '#39325bae');
  g.save();
  g.globalAlpha = 0.036;
  glyph(g, logo, 930, cy + 10, 1450, milk);
  g.restore();
  const rail = linear(g, -110, 0, 1060, h, spectrum);
  ring(19, rail, 25);
  ring(35, '#d8c8ff7b', 1.8);
  ring(7, '#fffafaa3', 2.4);
  const top = vertical ? 216 : 103;
  g.drawImage(logo, 72, top - 32, 68, 65);
  g.drawImage(word, 153, top - 23, 350, 47);
  type(story.scope + (story.hero.weekend ? '  ·  2026' : '  /2026'), 1000, top + 16, 42, 655, muted, 450, 'right', true, 0.027);
  const yTop = top + 61;
  g.fillStyle = '#dfe6ff34';
  g.fillRect(76, yTop, 928, 2);
  if (story.hero.weekend) {
    weekendCard(g, story.hero, vertical);
    return c;
  }
  let st = 15005;
  const rnd = () => (st = (Math.imul(1664525, st) + 1013904223) >>> 0) / 4294967296;
  g.save();
  g.translate(x, cy);
  g.scale(scale, scale);
  for (let k = 0; k < 168; k++) {
    const angle = rnd() * tau,
      r = 195 + 295 * rnd(),
      xx = r * Math.cos(angle),
      yy = 0.79 * r * Math.sin(angle);
    if (Math.abs(xx) > 415 || Math.abs(yy) > 342) continue;
    g.globalAlpha = 0.24 + 0.54 * rnd();
    disk(g, xx, yy, rnd() * 1.44 + 0.6, spectrum[k % 7]);
  }
  g.globalAlpha = 1;
  glow(4, -12, 389, '#9d7bff5a');
  glow(-90, 30, 277, '#76edff50');
  for (let i = 0; i < 8; i++) {
    g.beginPath();
    g.ellipse(0, 0, 321 + 6 * i, 307 + 6 * i, -0.58, 0, tau);
    g.strokeStyle = i === 4 ? '#fffdff59' : '#e0d5ff16';
    g.lineWidth = i === 4 ? 1.65 : 1.35;
    g.stroke();
  }
  g.drawImage(print, -386, -380, 787, 787);
  function star(xx, yy, r, col) {
    g.save();
    g.translate(xx, yy);
    g.scale(r, r);
    g.beginPath();
    g.moveTo(0, -1);
    g.bezierCurveTo(0.051, -0.15, 0.18, -0.054, 0.85, 0);
    g.bezierCurveTo(0.16, 0.037, 0.058, 0.16, 0, 1);
    g.bezierCurveTo(-0.054, 0.17, -0.18, 0.054, -0.85, 0);
    g.bezierCurveTo(-0.16, -0.045, -0.054, -0.16, 0, -1);
    g.closePath();
    g.fillStyle = col;
    g.fill();
    g.restore();
  }
  for (let j = 0; j < story.active; j++) {
    const a = (tau * j) / story.active - Math.PI / 2;
    const xx = 345 * Math.cos(a) * Math.cos(-0.58) - 331 * Math.sin(a) * Math.sin(-0.58),
      yy = 345 * Math.cos(a) * Math.sin(-0.58) + 331 * Math.sin(a) * Math.cos(-0.58);
    const tint = spectrum[Math.floor((j * 7) / story.active)],
      p = Math.min(14 + (j % 4 === 0 ? 9 : 0), 960 / story.active);
    glow(xx, yy, p * 1.8, tint + '9b');
    star(xx, yy, p, tint);
    star(xx, yy, p * 0.74, '#fffefa');
  }
  g.restore();
  const main = vertical ? 144 : 146,
    by = vertical ? 1371 : 1056;
  if (wrap) {
    type(firstLine, x, by - 100, 105, 790, milk, 938, 'center', false, -0.041);
    type(secondLine, x, by, 105, 790, milk, 938, 'center', false, -0.041);
  } else type(story.hero.label, x, by, main, 790, milk, 938, 'center', false, -0.041);
  type(
    story.hero.line,
    x,
    by + 85,
    66,
    685,
    linear(g, 95, 0, 960, 0, ['#ffc5a6', '#ffc6ee', '#c3c0ff', '#b4f0ff']),
    944,
    'center',
    false,
    -0.025,
  );
  type(story.hero.proof, x, by + 158, 50, 510, milk, 940, 'center', false, -0.019);
  const tail = vertical ? 1689 : 1280;
  type(spanDates(story.first, story.last).toUpperCase(), 82, tail, 37, 585, muted, 500, 'left', true, 0.037);
  type('cmem.ai', 999, tail, 38, 585, muted, 300, 'right', true, 0.029);
  return c;
}

// Original Claude-Mem 2026 film. A frame is a pure function of the projected
// story, viewport and elapsed playback time. No encoded personal frames.
const duration = 18;
const clamp = (x) => Math.max(0, Math.min(1, x)),
  gate = (a, b, x) => clamp((x - a) / (b - a)),
  lerp = (a, b, u) => a + (b - a) * u;
const smooth = (x) => x * x * (3 - 2 * x),
  rise = (x) => 1 - (1 - x) ** 4;
const ease = (a, b, x) => smooth(gate(a, b, x)),
  fly = (a, b, x) => rise(gate(a, b, x));
const icy = '#b9c9f5',
  snow = '#fffdfb',
  night = '#101024',
  colors = ['#a5ffda', '#9de6ff', '#bdadff', '#ffb5dd', '#ffe8ae'];
const palette = (g, x, y, w, h) => linear(g, x, y, x + w, y + h, colors);
function crystal(size, grade = 0) {
  const c = newCanvas(size),
    g = c.getContext('2d'),
    r = 0.485 * size;
  g.translate(size / 2, size / 2);
  g.scale(r, r);
  const tints = [
    ['#fffee4', '#d3ffed', '#87caff', '#a8a3ff', '#8755ad', '#57456d', '#ffbed7', '#d7faff'],
    ['#fffce3', '#ffdfc1', '#ffab87', '#ee7150', '#b3433a', '#912f29', '#ff997e', '#ffd9c1'],
    ['#fffdec', '#fff3bc', '#fee297', '#fea573', '#e47159', '#83375a', '#ec9583', '#ffe8a7'],
    ['#fff5ff', '#ffccf5', '#ec95ee', '#ae89fc', '#6a51b7', '#4c366a', '#ffbfcf', '#cceaff'],
  ];
  let gr = g.createRadialGradient(-0.4, -0.52, 0.012, -0.02, 0.015, 1.06);
  fillStops(gr, tints[grade]);
  disk(g, 0, 0, 1, gr);
  g.clip();
  g.globalCompositeOperation = 'screen';
  disk(g, 0.4, 0.74, 0.79, radial(g, 0.4, 0.74, 0.79, ['#f8ffdb8a', '#c1d8ff00']));
  disk(g, -0.52, -0.58, 0.44, radial(g, -0.52, -0.58, 0.44, ['#ffffffd1', '#effcff00']));
  g.save();
  g.rotate(-0.51);
  g.scale(1, 0.42);
  disk(g, -0.044, -1.69, 0.32, radial(g, -0.044, -1.69, 0.32, ['#ffffffff', '#ffffffe2', '#ebffff00']));
  g.restore();
  g.lineWidth = 0.016;
  g.strokeStyle = '#fff4f5cf';
  g.beginPath();
  g.arc(0, 0, 0.944, -2.62, -1.8);
  g.stroke();
  g.lineWidth = 0.005;
  g.strokeStyle = '#ceeaffb8';
  g.beginPath();
  g.arc(0, 0, 0.84, 0.06, 1.12);
  g.stroke();
  return c;
}
function bloom(g, x, y, r, color, a = 1) {
  if (a <= 0.001 || r < 0.01) return;
  g.save();
  g.globalAlpha *= a;
  const v = g.createRadialGradient(x, y, 0, x, y, r);
  v.addColorStop(0, color);
  v.addColorStop(0.46, color + '77');
  v.addColorStop(1, color + '00');
  g.fillStyle = v;
  g.fillRect(x - r, y - r, r * 2, r * 2);
  g.restore();
}
function glint(g, x, y, w, a = 1) {
  if (a < 0.001) return;
  g.save();
  g.globalAlpha *= a;
  g.globalCompositeOperation = 'screen';
  g.translate(x, y);
  bloom(g, 0, 0, w, '#ffd5af', 0.37);
  g.scale(w, w);
  g.fillStyle = '#fffdee';
  g.beginPath();
  g.moveTo(1, 0);
  for (let i = 0; i < 4; i++) {
    g.quadraticCurveTo(0.015, 0.015, 0, 1);
    g.rotate(Math.PI * 0.5);
  }
  g.closePath();
  g.fill();
  g.restore();
}
function makeFilm(s, logo, word, toolLine = '') {
  const art = foil(s, logo);
  const card = (type, vertical = false) => layoutCard(s, type, art, logo, word, vertical);
  const cards = ['identity', 'run', 'year'].map((type) => card(type));
  const [firstLine, secondLine] = titleLines(s.hero.label);
  const gems = [crystal(256), crystal(256, 1), crystal(256, 2), crystal(256, 3)],
    pearl = crystal(920);
  let running = 0;
  const cumulative = s.days.map((n) => nfmt((running += n)));
  const brand = newCanvas(642, 114),
    b = brand.getContext('2d');
  b.drawImage(logo, 2, 2, 109, 104);
  b.drawImage(word, 130, 20, 510, 69);
  const inverse = newCanvas(642, 114),
    ib = inverse.getContext('2d');
  ib.drawImage(brand, 0, 0);
  ib.globalCompositeOperation = 'source-in';
  ib.fillStyle = night;
  ib.fillRect(0, 0, 642, 114);
  const stamp = newCanvas(840),
    sg = stamp.getContext('2d');
  glyph(sg, logo, 420, 420, 830, '#0b0a21');
  const silk = newCanvas(1100),
    ag = silk.getContext('2d');
  ag.fillStyle = linear(ag, 0, 30, 1000, 940, ['#adffe9', '#b9ccff', '#dbb7ff', '#ffb7dc', '#ffcf9a']);
  ag.fillRect(0, 0, 1100, 1100);
  bloom(ag, 50, 950, 1050, '#ffedac', 0.85);
  bloom(ag, 940, 1010, 860, '#82deff', 0.98);
  bloom(ag, 330, 50, 700, '#b2ffda', 0.83);
  const dark = newCanvas(1200, 950),
    d = dark.getContext('2d');
  d.fillStyle = '#070710';
  d.fillRect(0, 0, 1200, 950);
  bloom(d, 935, 500, 650, '#26203f', 0.95);
  bloom(d, 1146, 1130, 571, '#5b2e2c', 0.58);
  let seed = 9526;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const motes = Array.from({ length: 146 }, () => [random() * tau, random(), random(), random(), random()]);
  const largeDay = date(s.first).toUpperCase(),
    dates = spanDates(s.first, s.last).toUpperCase();
  function render(surface, t) {
    const g = surface.getContext('2d', { alpha: false }),
      portrait = surface.width < surface.height;
    const w = portrait ? 1000 : 1600,
      h = (w * surface.height) / surface.width,
      px = surface.width / w,
      P = portrait;
    g.setTransform(px, 0, 0, px, 0, 0);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'medium';
    const peach = '#ffae88',
      fade = (a, b, c, d) => ease(a, b, t) * (1 - ease(c, d, t));
    const w0 = 1 - ease(2.74, 3.01, t),
      w1 = fade(2.79, 2.99, 6.34, 6.53),
      w2 = fade(6.5, 6.72, 9.66, 9.88);
    const w3 = fade(9.9, 10.15, 13.55, 13.93),
      w4 = ease(14.2, 14.67, t);
    const darkInk = w1 > 0.48;
    const text = (
      str,
      x,
      y,
      size,
      weight = 770,
      fill = snow,
      align = 'center',
      max = w * 0.92,
      tracking = -0.039,
      mono = false,
    ) => {
      paintType(g, str, x, y, size, weight, fill, { align, max, gap: tracking, mono });
    };
    const mono = (str, x, y, size, fill = icy, align = 'center', max = w * 0.9) =>
      text(str, x, y, size, 610, fill, align, max, 0.065, true);
    function alpha(a, work) {
      if (a < 0.001) return;
      g.save();
      g.globalAlpha *= a;
      work();
      g.restore();
    }
    function plate(img, x, y, diam, rot = 0) {
      g.save();
      g.translate(x, y);
      g.rotate(rot);
      g.drawImage(img, -diam / 2, -diam / 2, diam, diam);
      g.restore();
    }
    function streaks(x, y, r, turbo, amount = 1) {
      alpha(amount, () => {
        g.globalCompositeOperation = 'screen';
        for (const [a, v, size, p, u] of motes) {
          const ang = a + t * (0.04 + 0.046 * p),
            dist = Math.pow((v + t * 0.045 + turbo * 0.17) % 1, 1.68);
          const cx = Math.cos(ang),
            cy = Math.sin(ang),
            k = r * (0.42 + dist * 1.53),
            xx = x + k * cx,
            yy = y + k * cy;
          const L = r * (size ** 3 * 0.01 + turbo * dist * 0.37);
          g.globalAlpha = amount * (0.19 + 0.36 * Math.sin(p * tau + t) ** 2) * Math.sin(dist * Math.PI) ** 0.5;
          g.lineCap = 'round';
          g.lineWidth = 0.72 + 3 * size ** 3;
          g.strokeStyle = colors[Math.floor(u * 5)];
          g.beginPath();
          g.moveTo(xx, yy);
          g.lineTo(xx + L * cx, yy + L * cy);
          g.stroke();
        }
      });
    }
    const left = 0.057 * w,
      top = P ? 0.081 * h : 0.083 * h;
    const cx = P ? w * 0.5 : w * 0.742,
      cy = P ? h * 0.658 : h * 0.515;
    const R = P ? Math.min(344, h * 0.219) : Math.min(336, 0.343 * h);
    const header = () => {
      const B = P ? 330 : 270;
      g.drawImage(darkInk ? inverse : brand, left, top - B * 0.089, B, B * 0.178);
      mono(
        s.sample ? 'SAMPLE  /2026' : '/2026',
        w - left,
        top + (P ? 14 : 11),
        P ? 40 : 33,
        darkInk ? night : icy,
        'right',
      );
    };
    g.drawImage(dark, 0, 0, w, h);
    alpha(0.043 * (1 - w1), () => {
      g.globalCompositeOperation = 'screen';
      plate(logo, cx, cy, R * 3.74, 0.07 * Math.sin(Math.min(t, 16) * 0.5));
    });
    if (w0 > 0) {
      const load = fly(-0.09, 0.99, t),
        punch = ease(2.52, 3.1, t),
        r = R * (0.83 + 0.17 * load) * (1 + 2.9 * punch);
      const x = lerp(cx, w * 0.5, punch),
        y = lerp(cy, h * 0.5, punch);
      bloom(g, x, y, r * 1.45, '#6d4cad', 0.31);
      bloom(g, x - 0.6 * r, y + 0.32 * r, r * 0.84, '#214f67', 0.33);
      streaks(x, y, r, punch, 0.75);
      const rings = [];
      for (let i = 0; i < 3; i++) {
        const u = 0.58 + t * 0.19 + i * 2.094,
          inc = 0.288 + 0.075 * Math.sin(1.55 * t + i * 1.9),
          rot = i * 0.48 + 0.51;
        const point = (a) => {
          const xx = Math.cos(a),
            yy = Math.sin(a) * inc;
          return [
            x + r * (xx * Math.cos(u) - yy * Math.sin(u)),
            y + r * (xx * Math.sin(u) + yy * Math.cos(u)),
            Math.sin(a),
          ];
        };
        for (let side = 0; side < 2; side++) {
          const trail = () => {
            g.beginPath();
            for (let j = 0; j <= 120; j++) {
              const [xx, yy] = point((side + j / 120) * Math.PI);
              if (!j) g.moveTo(xx, yy);
              else g.lineTo(xx, yy);
            }
            g.strokeStyle = linear(g, x - r, y - 0.4 * r, x + r, y + 0.4 * r, [
              '#f5ffcf85',
              '#9dceffb4',
              '#bfa3ff8c',
              '#ffba99b0',
            ]);
            g.lineWidth = side ? 1.7 : 2.3;
            g.stroke();
          };
          rings.push([side ? -0.97 : 0.04, trail]);
        }
        for (let k = 0; k < 10; k++) {
          const n = i * 10 + k,
            ang = (k * tau) / 10 + rot + t * (0.46 + i * 0.18) + 0.98 * load + 0.88 * punch;
          const [xx, yy, z] = point(ang),
            sz = r * (0.018 + 0.024 * ((k + 2 * i) % 3) + 0.021 * Number(k === 6)) * (1 + 0.33 * z);
          rings.push([
            z,
            () => {
              const sprite = [0, 1, 0, 3, 2][n % 5];
              plate(gems[sprite], xx, yy, 2 * sz);
              if (n % 8 === 0)
                glint(g, xx - 0.5 * sz, yy - 0.48 * sz, sz * 1.1, Math.max(0, Math.cos(t * 4.4 + n)) ** 5);
            },
          ]);
        }
      }
      rings.push([
        0,
        () => {
          const z = r * (0.403 + 0.008 * Math.cos(t * 3.6) + 0.055 * punch);
          bloom(g, x, y, z * 1.7, '#92affe', 0.36);
          plate(pearl, x, y, 2 * z);
          plate(stamp, x, y, z * 1.05, -0.14 + 0.08 * t);
          glint(g, x - z * 0.61, y - z * 0.67, z * 0.31, 0.45 + (0.52 * (Math.cos(t * 3) + 1)) / 2);
        },
      ]);
      rings.sort((a, b) => a[0] - b[0]).forEach((a) => a[1]());
      alpha(1 - ease(2.26, 2.55, t), () => {
        const tx = P ? w * 0.5 : left,
          al = P ? 'center' : 'left',
          dy = 24 * (1 - load) - 76 * punch;
        mono(largeDay, tx, (P ? 0.18 : 0.358) * h + dy, P ? 35 : 31, icy, al);
        const size = P ? 108 : 107,
          mx = P ? 0.906 * w : 0.444 * w;
        text(
          'It started with',
          tx,
          (P ? 0.17 * h + size * 1.19 : h * 0.358 + size * 1.23) + dy,
          size,
          770,
          snow,
          al,
          mx,
        );
        text(
          kinds[s.firstKind][0].toLowerCase() + '.',
          tx,
          (P ? 0.17 * h + size * 2.17 : h * 0.358 + size * 2.22) + dy + 33 * (1 - fly(0, 0.56, t)),
          size,
          770,
          peach,
          al,
          mx,
        );
      });
    }
    alpha(w1, () => {
      g.drawImage(silk, 0, 0, w, h);
      const enter = fly(2.98, 3.38, t),
        slide = ease(6.13, 6.38, t);
      const radius = Math.min(w, h) * (0.96 + 0.04 * Math.cos(1.21 * t));
      const phi = 0.3 * Math.sin(t * 1.43);
      g.save();
      g.translate(0.5 * w, h * 0.5);
      for (let side of [-1, 1]) {
        g.save();
        g.translate(side * w * (0.6 - 0.067 * enter + 0.025 * Math.sin(t * 2.1)), h * (P ? 0.53 : 0.51) * side);
        g.rotate(phi + side * 1.1);
        for (let i = 0; i < 58; i++) {
          const off = i / 57;
          g.beginPath();
          g.ellipse(0, 0, radius * (0.318 + off * 0.097), radius * (0.506 + off * 0.086), 0.24 * off, 0, tau);
          g.strokeStyle = i % 7 === 0 ? '#fffefba0' : '#fffefb54';
          g.lineWidth = i % 7 === 0 ? 2.2 : 1.1;
          g.stroke();
        }
        g.restore();
      }
      g.restore();
      const j = Math.min(s.active - 1, Math.floor(ease(2.97, 4.19, t) * (s.active - 0.01)));
      const n = cumulative[j],
        q = 1 + 0.09 * (1 - enter) - 0.07 * slide + 0.018 * ease(4.22, 6.22, t);
      g.globalAlpha *= fade(2.97, 3.09, 6.17, 6.36);
      const y = h * (P ? 0.49 : 0.522);
      g.save();
      g.translate(w / 2, y - slide * h * 0.22);
      const ty = P ? -h * 0.198 : -0.291 * h;
      mono(j < s.active - 1 ? s.dayLabels[j] : dates, 0, ty, P ? 36 : 31, night);
      g.scale(q, q);
      text(n, 0, P ? 29 : 45, P ? 277 : 335, 796, night, 'center', w * 0.852, -0.044);
      g.restore();
      const after = ease(4.02, 4.32, t);
      text(n === '1' ? 'memory' : 'memories', w / 2, y + (P ? 183 : 193) - slide * h * 0.22, P ? 105 : 96, 710, night);
      alpha(after, () =>
        text(
          toolLine || (s.sessions === 1 ? 'in one session' : 'across ' + nfmt(s.sessions) + ' sessions'),
          w / 2,
          y + (P ? 272 : 273) + 32 * (1 - after) - slide * h * 0.22,
          P ? 60 : 52,
          565,
          '#25213b',
          'center',
          0.88 * w,
          -0.036,
        ),
      );
    });
    if (w2 > 0) {
      const pull = fly(6.5, 7.2, t),
        out = ease(9.49, 10.05, t);
      const x = cx,
        y = cy,
        r = R * (0.917 + 0.08 * (1 - pull)) * (1 - 0.83 * out);
      alpha(w2, () => {
        bloom(g, x, y, r * 1.9, '#493586', 0.56);
        bloom(g, x - 0.3 * r, y - 0.15 * r, r * 1.13, '#4288b2', 0.27);
        streaks(x, y, r, 1 - pull, 0.65 * w2);
        g.beginPath();
        g.arc(x, y, r, 0, tau);
        g.lineWidth = 2;
        g.strokeStyle = '#abdaff70';
        g.stroke();
        const n = s.active;
        for (let i = 0; i < n; i++) {
          const f = i / n,
            inTime = fly(6.52 + 0.87 * f, 6.91 + 0.87 * f, t);
          const a = tau * f - 0.46 * (1 - pull) + out * 1.05;
          const l = r * (1 + (1 - inTime) * 0.114),
            xx = x + Math.sin(a) * l,
            yy = y - Math.cos(a) * l;
          const flash = Math.max(0, Math.cos(a - 4.4 * (t - 6.62))) ** 13;
          const width = 2 * r * Math.min(0.088 + 0.011 * flash, 2.88 / n) * inTime;
          alpha(inTime, () => {
            plate(i % 3 === 0 ? gems[3] : gems[0], xx, yy, width, 0.27 * Math.sin(a + t));
            glint(g, xx - 0.23 * width, yy - 0.284 * width, width * 0.63, flash * 0.86);
          });
        }
        alpha(1 - out, () => {
          const mx = P ? 0.9 * w : 0.45 * w,
            align = P ? 'center' : 'left',
            tx = P ? 0.5 * w : left,
            yp = (P ? 0.18 : 0.37) * h;
          const sz = P ? 113 : 117;
          text(s.hero.lines[0], tx, yp + sz * 0.64 + 55 * (1 - pull), sz, 780, peach, align, mx);
          text(s.hero.lines[1], tx, yp + sz * 1.62 + 55 * (1 - pull), sz, 780, snow, align, mx);
          if (s.hero.weekend) {
            const { weekdays, weekends, from, to } = s.hero.weekend;
            text(nfmt(weekdays) + ' vs. ' + nfmt(weekends) + ' memories', tx, yp + sz * 2.25, 45, 570, snow, align, mx);
            mono(spanDates(from, to).toUpperCase(), tx, yp + sz * 2.73, 30, icy, align);
          }
          const ap = fly(6.75, 7.3, t);
          alpha(ap, () => {
            text(
              s.hero.value,
              x,
              y + 0.093 * r + 57 * (1 - ap),
              Math.min(0.554, 2.84 / s.hero.value.length) * r,
              790,
              snow,
              'center',
              1.46 * r,
              -0.038,
            );
            text(s.hero.unit, x, y + 0.345 * r + 57 * (1 - ap), 0.178 * r, 560, '#c4d7ff', 'center', 1.4 * r, -0.027);
          });
        });
      });
    }
    const end = fly(13.82, 14.74, t),
      warm = 1 - ease(13.5, 14.3, t);
    const middleY = P ? h * 0.394 : h * 0.568,
      midW = P ? Math.min(w * 0.548, h * 0.286) : h * 0.523;
    const midX = w * 0.5;
    if (t > 9.65) {
      const pulse = fly(9.76, 10.49, t),
        ax = lerp(cx, midX, end),
        ay = lerp(cy, middleY - 0.13 * midW, end);
      const zoom = R * (1.12 + 1.37 * pulse + 0.076 * Math.sin((t - 10.54) * 1.84));
      bloom(g, ax, ay, R * 1.68, '#745ac3', 0.47 * pulse);
      bloom(g, ax + R * 0.38, ay + R * 0.42, R * 0.97, '#45cabc', 0.19 * warm);
      streaks(ax, ay, R, (1 - pulse) * 0.72, 0.82 * (1 - end));
      const spin = (1 - pulse) * -1.15 + 0.19 * Math.sin(1.295 * (t - 11.45)) * (1 - end);
      if (end < 1) {
        const dim = lerp(zoom, midW * 0.71, end);
        alpha((1 - ease(14.2, 14.68, t)) * pulse, () => {
          plate(art, ax, ay, dim, spin);
          glint(
            g,
            ax + Math.cos(t * 1.42) * dim * 0.28,
            ay + Math.sin(t * 1.42) * dim * 0.28,
            dim * 0.056,
            Math.sin((t - 10.9) * 2) ** 10 * 0.82,
          );
        });
      }
      alpha(w3, () => {
        const tx = P ? w * 0.5 : left,
          align = P ? 'center' : 'left',
          sz = P ? 128 : 168,
          yt = P ? 0.194 * h : 0.459 * h;
        const slide = (1 - fly(9.89, 10.65, t)) * 79 - end * 160;
        mono(s.hasStyle ? 'YOUR 2026 TYPE' : 'YOUR 2026 CARD', tx, yt - sz * 0.6 + slide, P ? 33 : 31, icy, align);
        text(firstLine, tx, yt + sz * 0.44 + slide, sz, 785, snow, align, P ? w * 0.9 : w * 0.459);
        const grad = palette(g, P ? 0.21 * w : tx, yt, P ? 0.58 * w : 0.38 * w, sz * 1.6);
        text(
          secondLine + '.',
          tx,
          yt + sz * 1.405 + slide + 37 * (1 - fly(9.98, 10.74, t)),
          sz,
          795,
          grad,
          align,
          P ? 0.9 * w : 0.459 * w,
        );
        alpha(fly(10.63, 11.03, t), () =>
          text(
            s.hero.line,
            tx,
            yt + sz * 1.405 + slide + (P ? 96 : 78),
            P ? 57 : 47,
            580,
            snow,
            align,
            P ? 0.89 * w : 0.446 * w,
            -0.02,
          ),
        );
      });
    }
    if (t > 13.9) {
      const still = ease(15.42, 17.26, t),
        ax = lerp(cx, midX, end),
        ay = lerp(cy, middleY, end),
        size = midW * (1 + 0.29 * (1 - end));
      const sy = P ? 0.754 * h : h * 0.584,
        sw = P ? Math.min(w * 0.409, h * 0.253) : Math.min(w * 0.258, h * 0.463);
      const offset = P ? Math.min(0.227 * w, 0.152 * h + 0.024 * w) : Math.min(w * 0.331, h * 0.546);
      const card = (i, x, y, k, a, op, shine) => {
        alpha(op, () => {
          g.translate(x, y);
          g.rotate(a);
          g.scale(k / 1080, k / 1080);
          g.beginPath();
          g.roundRect(-540, -675, 1080, 1350, 62);
          g.shadowBlur = 27 * px;
          g.shadowOffsetY = 20 * px;
          g.shadowColor = '#00000093';
          g.fillStyle = '#0e0f21';
          g.fill();
          g.shadowColor = 'transparent';
          g.clip();
          g.drawImage(cards[i], -540, -675, 1080, 1350);
          if (shine > 0 && shine < 1) {
            const c = lerp(-1530, 1530, shine);
            g.globalCompositeOperation = 'screen';
            g.fillStyle = linear(g, c - 390, 0, c + 210, 215, [
              '#ccbaff00',
              '#ddcaff09',
              '#ccfaff2a',
              '#fff9dc54',
              '#ddfdff09',
              '#ffddea00',
            ]);
            g.fillRect(-540, -675, 1080, 1350);
          }
        });
      };
      alpha(w4, () => {
        const head = P ? 0.182 * h : h * 0.187;
        text('I remember.', midX, head + 25 * (1 - w4), P ? 109 : 97, 775, snow);
        bloom(g, midX, h * 1.03, h * 0.36, '#714881', 0.23);
      });
      for (let j of [-1, 1]) {
        const f = fly(j === -1 ? 14.32 : 14.46, j === -1 ? 15.57 : 15.68, t);
        const x = midX + j * offset * f,
          y = lerp(middleY, sy, f) + Math.sin(f * Math.PI) * (P ? 0 : 35);
        card(
          j === -1 ? 1 : 2,
          x,
          y,
          sw * (0.86 + 0.14 * f),
          j * f * ((P ? 0.045 : 0.062) + 0.02 * (1 - still)),
          ease(14.29, 14.84, t),
          gate(15.22 + j * 0.26, 16.61 + j * 0.26, t),
        );
      }
      card(0, ax, ay, size, -0.24 * (1 - end), ease(14.1, 14.56, t), gate(14.86, 16.15, t));
    }
    header();
  }
  return { render, cards, card };
}

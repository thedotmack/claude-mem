// Pictures for stories and likes. The owner's own photo always wins. Then a saved
// painting, then a matching photo, then a drawing made right here.
export const key = look => look.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const seedOf = s => { let n = 2166136261; for (const c of s) n = Math.imul(n ^ c.charCodeAt(0), 16777619); return () => ((n = Math.imul(n ^ (n >>> 15), 2246822507) ^ Math.imul(n ^ (n >>> 13), 3266489909)) >>> 0) / 4294967296; };
/** A drawing in the story's two colors. The same words always give the same one. */
export function drawing(look, deep = '#1b2a6b', pop = '#ffc64a', square = false) {
  const r = seedOf(look), W = 360, H = square ? 360 : 640, mix = (p, b = 'white') => `color-mix(in oklab, ${deep} ${100 - p}%, ${b})`, glow = p => mix(p, pop), horizon = H * (square ? .62 : .46), sunX = 70 + r() * 220, sunY = horizon * (.34 + r() * .3);
  const path = (y, sway, fill) => { let d = `M0 ${y}`; const a = r() * 6; for (let x = 0; x <= W; x += 20) d += ` L${x} ${(y + Math.sin(x / 58 + a) * sway + Math.sin(x / 23 + a * 2) * sway * .3).toFixed(1)}`; return `<path d="${d} V${H} H0z" style="fill:${fill}"/>`; };
  const sun = (size = 44) => `<circle cx="${sunX}" cy="${sunY}" r="${size * 1.9}" style="fill:${glow(38)}"/><circle cx="${sunX}" cy="${sunY}" r="${size}" style="fill:${pop}"/>`;
  const stars = () => Array.from({ length: 26 }, () => `<circle cx="${(r() * W).toFixed()}" cy="${(r() * horizon * .8).toFixed()}" r="${(1 + r() * 1.8).toFixed(1)}" style="fill:${glow(80)}"/>`).join('');
  const scenes = [
    () => sun() + path(horizon - 40, 26, glow(30)) + path(horizon + 10, 20, glow(16)) + path(horizon + 70, 14, mix(4)),
    () => stars() + `<circle cx="${sunX}" cy="${sunY}" r="34" style="fill:${glow(86)}"/><circle cx="${sunX + 13}" cy="${sunY - 8}" r="29" style="fill:${mix(14)}"/>` + Array.from({ length: 5 }, (_, i) => path(horizon + i * 34, 5 + i * 1.5, glow(36 - i * 8))).join(''),
    () => { let s = stars(), x = -10; while (x < W) { const w = 38 + r() * 42, h = 90 + r() * (horizon * .62), y = horizon + 60 - h; s += `<rect x="${x.toFixed()}" y="${y.toFixed()}" width="${w.toFixed()}" height="${H}" style="fill:${mix(5 + r() * 12)}"/>`; for (let a = x + 9; a < x + w - 12; a += 15) for (let b = y + 14; b < horizon + 40; b += 22) if (r() > .52) s += `<rect x="${a.toFixed()}" y="${b.toFixed()}" width="7" height="11" rx="1.5" style="fill:${glow(88)}"/>`; x += w + 3; } return s; },
    () => `<rect x="80" y="${horizon * .2}" width="200" height="${horizon * .72}" rx="8" style="fill:${glow(62)}"/><path d="M180 ${horizon * .2}V${horizon * .92}M80 ${horizon * .55}H280" style="stroke:${deep};stroke-width:8"/><rect y="${horizon + 26}" width="${W}" height="${H}" style="fill:${glow(18)}"/><path d="M80 ${horizon + 26} H280 L330 ${H * .74} H30z" style="fill:${glow(42)}"/>`,
    () => sun(38) + path(horizon, 8, glow(20)) + `<path d="M172 ${horizon + 4} C 150 ${horizon + 60} 230 ${horizon + 90} 120 ${H} H320 C 330 ${horizon + 110} 200 ${horizon + 70} 184 ${horizon + 4}z" style="fill:${glow(50)}"/>`,
  ];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'xMidYMin slice'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'drawn');
  svg.innerHTML = `<rect width="${W}" height="${H}" style="fill:${mix(12)}"/>${scenes[Math.floor(r() * scenes.length)]()}`; // numbers and the story's own colors only
  return svg;
}

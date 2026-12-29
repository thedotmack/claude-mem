// Reads a story script. Plain words in, a list of scenes out, and clear
// messages when something doesn't fit. Runs anywhere: no browser needed.
export const PLACE_NAMES = ['kitchen', 'bedroom', 'den', 'desk', 'table', 'spot', 'hills', 'park', 'street', 'stage', 'sea', 'split'];
export const COLOR_NAMES = ['midnight', 'plum', 'reef', 'forest', 'disco', 'ember', 'meadow', 'cocoa'];
export const MUSIC = ['sneaky', 'warm', 'funny', 'wonder', 'night', 'drive', 'none'];
export const SOUNDS = ['step', 'thud', 'clang', 'pop', 'whoosh', 'ring', 'type', 'paper', 'crunch', 'chime', 'click', 'sparkle', 'squeak', 'tick', 'purr', 'boing', 'splash', 'cheer', 'static', 'alarm', 'heartbeat', 'pluck'];
const ANIMALS = { cat: ['orange', 'cream', 'gray', 'black', 'white', 'brown', 'red', 'lion'], dog: ['orange', 'cream', 'gray', 'black', 'white', 'brown', 'red'], squirrel: ['orange', 'cream', 'gray', 'black', 'white', 'brown', 'red'] };
/** things, with the option words each one knows */
export const THINGS = {
  can: ['old', 'new', 'clear', 'paper', 'balance'], paw: ['orange', 'cream', 'gray', 'black', 'white', 'brown', 'red'], towels: [], paper: [], dumbbell: [], weight: [], mug: [], cookie: ['whole', 'half', 'folded'], dish: [], milk: ['sour'], basket: [], pudding: ['cup'], spoon: [], cake: [], pizza: [],
  envelope: [], letter: [], computer: ['busy'], laptop: ['busy'], phone: ['cell', 'red'], mic: [], headphones: [], speaker: [], guitar: [], tower: [], lamp: [], tv: [], cassette: [], camera: [], browser: [], box: [], gift: [], bag: [], book: [], suitcase: [], key: [], coins: [], clock: [], calendar: [], sign: [], photo: [], tree: [], plant: [], house: [], car: [], plane: [], boat: [], rocket: [], ball: [], star: [], heart: [], chair: [], door: [], shape: [],
};
const PARTS = { ...ANIMALS, ...THINGS };
const PLURAL = { cookies: 'cookie', boxes: 'box', books: 'book', envelopes: 'envelope', microphone: 'mic', radio: 'tower', 'trash can': 'can', bin: 'can', plate: 'dish', weights: 'weight', telephone: 'phone', television: 'tv', computers: 'computer', polaroid: 'photo', picture: 'photo', letters: 'letter' };
export const HUES = { red: '#c93a2a', orange: '#e07f2c', yellow: '#f0b52e', green: '#4f9150', mint: '#8fcfae', teal: '#2a918b', blue: '#3a66c4', purple: '#7a4aa8', pink: '#ea5f92', brown: '#8a5230', white: '#f7ecd8', black: '#25232f', gray: '#8b8fa3' };
/** what each move takes: x = a spot or a part, n = a number, w = one of these words, p = a part, ? = optional */
export const MOVES = {
  wait: '', walk: 'x', run: 'x', move: 'x', hop: 'x?', jump: 'x', fly: 'x', drop: '', rise: '', leave: 'w?', pop: '', fade: 'w', shake: '', wobble: '', spin: '', grow: 'n?', shrink: 'n?', nod: '', tip: 'w?', fall: 'w?', topple: 'w?', rock: 'w?', sway: 'w?', stand: '', turn: '',
  open: '', close: '', on: '', off: '', ring: '', fill: 'n', empty: '', gap: 'n', glow: '', roll: 'x', wind: 'n', flash: '',
  sit: '', peek: '', hide: '', loaf: '', sleep: '', wake: '', look: 'x', blink: '', push: 'p w?', dive: 'p', creep: 'x', crouch: '', duck: '', eat: 'p?', talk: '', stretch: '', feel: 'w', play: '',
};
export const FEELINGS = ['calm', 'smug', 'happy', 'surprised', 'annoyed', 'curious', 'sleepy', 'sad', 'sneaky'];
const WORDS = { fade: ['in', 'out'], leave: ['left', 'right', 'up'], tip: ['left', 'right'], fall: ['left', 'right'], topple: ['left', 'right'], sway: ['left', 'right'], rock: ['left', 'right'], feel: FEELINGS, push: ['over', 'away'] };
const ONLY_ANIMALS = new Set(['creep', 'crouch', 'duck', 'walk', 'run', 'sit', 'peek', 'hide', 'loaf', 'sleep', 'wake', 'look', 'blink', 'push', 'dive', 'eat', 'talk', 'stretch', 'feel']);
const near = (w, list) => { let b = null, d = 3; for (const x of list) { const m = Array.from({ length: w.length + 1 }, (_, i) => [i]); for (let j = 0; j <= x.length; j++) m[0][j] = j; for (let i = 1; i <= w.length; i++) for (let j = 1; j <= x.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (w[i - 1] === x[j - 1] ? 0 : 1)); const v = m[w.length][x.length]; if (v < d) { d = v; b = x; } } return b ? ` Did you mean “${b}”?` : ''; };
const secs = (w) => /^\d*\.?\d+s$/.test(w) ? parseFloat(w) : null, num = (w) => /^-?\d*\.?\d+%?$/.test(w || '') ? parseFloat(w) : null;
/** how long some words need on screen */
export const readTime = (t, lively) => { const n = t.replace(/[*|]/g, ' ').trim().split(/\s+/).length; return lively ? Math.max(1.05, .6 + n * .29) : Math.max(1.5, .85 + n * .3); };
/** shot sizes, far to near */
export const SIZES = ['wide', 'full', 'close', 'face'];

export const bare = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();

export function parse(text) {
  const film = { title: '', colors: 'midnight', music: 'warm', when: '', pace: 'lively', scenes: [] }, bad = []; let sc = null, ln = 0;
  const err = (m) => bad.push(`Line ${ln}: ${m}`);
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    ln++; const quotes = []; let line = raw.replace(/"([^"]*)"/g, (_, q) => `\u0001${quotes.push(q) - 1}\u0001`).replace(/(^|\s)#(?![0-9a-f]{6}\b).*$/i, '').trim(); if (!line) continue;
    const back = (s) => s.replace(/\u0001(\d+)\u0001/g, (_, i) => `"${quotes[i]}"`), qv = (w) => { const m = /^\u0001(\d+)\u0001$/.exec(w); return m ? quotes[m[1]] : null; };
    const kv = /^([a-z]+):\s*(.*)$/i.exec(line);
    if (kv) {
      const k = kv[1].toLowerCase(), v = back(kv[2]).trim();
      if (['title', 'when', 'colors', 'music', 'by', 'pace'].includes(k) && !sc) {
        if (k === 'colors') { const h = v.match(/#[0-9a-f]{6}/gi); if (h?.length === 2) { film.deep = h[0]; film.pop = h[1]; } else if (!COLOR_NAMES.includes(v)) err(`I don’t know the colors “${v}”. Use one of: ${COLOR_NAMES.join(', ')}, or two hex colors, dark then bright.${near(v, COLOR_NAMES)}`); film.colors = v; }
        else if (k === 'music') { if (!MUSIC.includes(v)) err(`I don’t know the music “${v}”. Use one of: ${MUSIC.join(', ')}.`); film.music = v; } else if (k === 'pace' && !['lively', 'gentle'].includes(v)) err('Pace is lively or gentle.'); else film[k] = v; continue;
      }
      if (!sc) { err(`“${k}:” comes before the first place. Start a scene first, like “kitchen, night”.`); continue; }
      const at = /\s+at\s+(\d*\.?\d+)s?$/i.exec(v), t = at ? parseFloat(at[1]) : null, onWord = /\s+at\s+"?([\p{L}\d’'-]+)"?$/iu.exec(v), body = at ? v.slice(0, at.index) : v;
      if (k === 'say' || k === 'quote') { const plain = body.replace(/^"|"$/g, '').replace(/(\w)'(\w)/g, '$1’$2'); if (plain.replace(/[*|]/g, '').split(/\s+/).length > 14) err(`That’s a lot to read at once. Keep it to 14 words, or split it into two lines.`); sc.say.push({ text: plain, at: t, quote: k === 'quote' }); }
      else if (k === 'when') sc.when = body;
      else if (k === 'sound') { if (!SOUNDS.includes(body)) err(`I don’t know the sound “${body}”. Use one of: ${SOUNDS.join(', ')}.`); sc.sounds.push({ name: body, at: t || 0 }); }
      else if (k === 'colors') { if (!COLOR_NAMES.includes(body)) err(`I don’t know the colors “${body}”.${near(body, COLOR_NAMES)}`); sc.colors = body; }
      else if (k === 'words') { if (!['top', 'low'].includes(body)) err('Words go “top” or “low”.'); sc.words = body; }
      else if (k === 'camera' || k === 'cut') { const w = (k === 'cut' && !at && onWord ? v.slice(0, onWord.index) : body).toLowerCase().split(/\s+/), c = { move: w.includes('still') ? 'still' : w.includes('out') ? 'out' : ['left', 'right', 'up', 'down'].find((d) => w.includes(d)) || 'in', size: SIZES.find((x) => w.includes(x)) || (k === 'cut' ? 'close' : 'full'), lean: w.includes('leaning') || w.includes('tilted') ? 1 : 0, on: w.map((x) => PLURAL[x] || x).find((x) => PARTS[x] || sc.parts.some((q) => q.id === x)) || null, line: ln }; if (['close', 'face'].includes(c.size) && !c.on && sc.parts.length !== 1) err(`Close on what? Say “${k}: ${c.size} on ${sc.parts[0]?.id || 'cat'}”.`); if (k === 'camera') Object.assign(sc.shots[0], c); else sc.shots.push({ ...c, at: t, word: !at && onWord ? onWord[1] : null, after: sc.say.length }); }
      else err(`I don’t know “${k}:”. Inside a scene use say, quote, when, camera, cut, words, colors or sound.`); continue;
    }
    const head = line.toLowerCase().split(/[\s,]+/);
    if (head[0] === 'again' && !line.includes('>')) { const did = (x, l) => !x.again && x.parts.some((p) => p.acts.some((a) => l.includes(a.m))), from = film.scenes.findLast((x) => did(x, ['push', 'dive', 'topple'])) || film.scenes.findLast((x) => did(x, ['fall', 'drop', 'jump', 'hop', 'fly'])) || film.scenes.findLast((x) => !x.again); if (!from?.parts.length) { err(from ? '“again” repeats what moved, and nothing has yet. Put something in the scene before it.' : '“again” repeats the scene before it, and there isn’t one yet.'); continue; } let n = 1; for (let i = film.scenes.length - 1; film.scenes[i].again; i--) n++; const c = structuredClone(from); sc = { ...c, again: n, d: null, cut: 'cut', say: [], when: '', sounds: [], line: ln, shots: [{ ...c.shots[0], size: null, line: ln }] }; for (const w of head.slice(1)) if (secs(w)) sc.d = secs(w); film.scenes.push(sc); continue; }
    if (PLACE_NAMES.includes(head[0]) && !line.includes('>')) {
      sc = { place: head[0], time: 'night', side: 1, d: null, cut: 'cut', parts: [], say: [], sounds: [], shots: [{ at: 0, size: 'full', move: 'in', on: null, line: ln }], line: ln }; film.scenes.push(sc);
      for (const w of head.slice(1)) { if (['night', 'day', 'dusk'].includes(w)) sc.time = w; else if (w === 'dawn') sc.time = 'dusk'; else if (secs(w)) sc.d = secs(w); else if (w === 'left' || w === 'right') sc.side = w === 'left' ? -1 : 1; else if (w === 'light' || w === '') continue; else if (['fade', 'cut', 'brush'].includes(w)) sc.cut = w; else err(`I don’t know “${w}” for a place. Use night, day or dusk, “light left”, a length like 4s, and brush or fade.`); } continue;
    }
    if (!sc) { err(`A scene starts with a place. Use one of: ${PLACE_NAMES.join(', ')}.${near(head[0], PLACE_NAMES)}`); continue; }
    // ---- a part and what it does
    const [first, ...acts] = line.split('>').map((x) => x.trim()); let w = first.split(/\s+/); const pre = []; let name = null;
    while (w.length && !name) { const two = `${w[0]} ${w[1] || ''}`.toLowerCase(), a = w[0].toLowerCase(); if (PLURAL[two]) { name = PLURAL[two]; w = w.slice(2); } else if (PARTS[a] && !(a === 'paper' && w[1] === 'can')) { name = a; w = w.slice(1); } else if (PLURAL[a]) { name = PLURAL[a]; w = w.slice(1); } else { pre.push(a); w = w.slice(1); } }
    if (!name) { err(`I don’t know the part “${back(first.split(/\s+/)[0])}”.${near(first.split(/\s+/)[0].toLowerCase(), [...Object.keys(PARTS), ...PLACE_NAMES])} For something the kit doesn’t have, use “shape”.`); continue; }
    const part = { id: name, part: name, animal: !!ANIMALS[name], x: null, up: 0, size: 1, opt: {}, acts: [], line: ln }; w = [...pre, ...w];
    for (let i = 0; i < w.length; i++) {
      const a = w[i].toLowerCase(), q = qv(w[i]); if (q !== null) { if (name === 'photo' && /\.(jpe?g|png|webp)$/i.test(q)) part.opt.src = q; else if (name === 'shape') part.opt.path = q; else part.opt.text = q; continue; }
      if (a === 'as') { part.id = w[++i]; continue; } if (a === 'at') { part.x = num(w[++i]); if (part.x === null) err(`“at” needs a number from 0 (left) to 100 (right).`); continue; }
      if (a === 'up') { part.up = num(w[++i]) ?? 0; continue; } if (a === 'size') { part.size = num(w[++i]) ?? 1; continue; }
      if (a === 'from') { part.from = w[++i]; continue; } if (['behind', 'on', 'in', 'under'].includes(a) && w[i + 1] && !['the'].includes(w[i + 1])) { part.rel = a; part.of = PLURAL[w[++i]] || w[i]; continue; }
      if (a === 'facing') { part.face = w[++i] === 'left' ? -1 : 1; continue; } if (a === 'big' && w[i + 1] === 'shadow') { part.big = 1; i++; continue; } if (a === 'only' && w[i + 1] === 'shadow') { part.big = 1; part.only = 1; i++; continue; }
      if (a === 'near' || a === 'far') { part.depth = a; continue; } if (a === 'hidden') { part.hidden = 1; continue; } if (a === 'color') { part.opt.color = w[++i]; const c = part.opt.color; if (HUES[c]) part.opt.color = HUES[c]; continue; }
      if (['off', 'on', 'open', 'full', 'empty', 'closed', 'rolled'].includes(a)) { if (a === 'off') part.opt.on = 0; if (a === 'on') part.opt.on = 1; if (a === 'open') part.opt.open = 1; if (a === 'closed' || a === 'rolled') part.opt.open = 0; if (a === 'empty') part.opt.fill = 0; if (a === 'full') part.opt.fill = 1; continue; }
      if (a === 'fallen') { part.acts.push({ m: 'fall', d: 0, args: [], quiet: 1, line: ln }); continue; }
      if (a === 'fill') { part.opt.fill = num(w[++i]); continue; } if (['a', 'the', 'and', 'with', ''].includes(a)) continue;
      if (PARTS[name].includes(a)) { part.opt[ANIMALS[name] && a !== 'lion' ? 'coat' : a] = ANIMALS[name] && a !== 'lion' ? a : 1; continue; } if (HUES[a] && !ANIMALS[name]) { part.opt.color = HUES[a]; continue; }
      err(`I don’t know “${w[i]}” for ${name}.${PARTS[name].length ? ` It knows: ${PARTS[name].join(', ')}.` : ''}`);
    }
    if (part.opt.lion) part.opt.cut = 'lion'; if (part.opt.paper) part.opt.fill ??= 8; if (sc.parts.some((x) => x.id === part.id)) { let n = 2; while (sc.parts.some((x) => x.id === part.id + n)) n++; part.id += n; }
    for (const act of acts) {
      let v = act.split(/\s+/); let d = null; v = v.filter((x) => { const k = secs(x); if (k !== null) { d = k; return false; } return !['to', 'the', 'into', 'at', 'a', 'in'].includes(x.toLowerCase()) || (v[0] === 'fade' && x === 'in') || x === 'a'; }).filter((x) => x !== 'a');
      if (v[0]?.toLowerCase() === 'wait' && v[1]?.toLowerCase() === 'for') { part.acts.push({ m: 'wait', d: 0, args: [], word: (qv(v[2]) ?? v[2] ?? '').toLowerCase(), line: ln }); continue; }
      const m = (v[0] || '').toLowerCase(), spec = MOVES[m]; if (spec === undefined) { err(`I don’t know the move “${v[0]}”.${near(m, Object.keys(MOVES))}`); continue; }
      if (ONLY_ANIMALS.has(m) && !part.animal) { err(`“${m}” is for animals. A ${name} can hop, shake, tip, fall, fly, pop, open or turn on.`); continue; }
      const one = { m, d, args: v.slice(1).map((x) => x.toLowerCase()), line: ln }; if (m === 'wait') { one.d = d ?? num(v[1]) ?? .5; one.args = []; }
      for (const x of one.args) if (WORDS[m] && !WORDS[m].includes(x) && num(x) === null && !(m === 'push')) err(`“${m}” can’t take “${x}”. Use: ${WORDS[m].join(', ')}.`);
      if (spec && !spec.includes('?') && !one.args.length) err(`“${m}” needs ${spec === 'n' ? 'a number' : spec === 'w' ? WORDS[m].join(', ') : 'somewhere to go: a number from 0 to 100, or a part'}.`);
      part.acts.push(one);
    }
    sc.parts.push(part);
  }
  for (const s of film.scenes) { // names that point at other parts
    ln = s.line; const ids = new Set(s.parts.map((p) => p.id)), said = s.say.map((x) => bare(x.text)).join(' ').split(' '); for (const c of s.shots) { ln = c.line; if (c.on && !ids.has(c.on) && !s.parts.some((p) => p.part === c.on)) err(`There is no “${c.on}” in this scene to look at.`); if (c.word && !said.includes(bare(c.word))) err(`Nobody says “${c.word}” in this scene.`); } for (const p of s.parts) for (const a of p.acts) if (a.word !== undefined && !s.again) { ln = a.line; if (!said.includes(bare(a.word))) err(`Nobody says “${a.word}” in this scene.`); } ln = s.line; for (const p of s.parts) { ln = p.line; if (p.of && !ids.has(p.of)) err(`There is no “${p.of}” in this scene.`); for (const a of p.acts) { a.args = a.args.map((x) => (ids.has(x) || !PLURAL[x] ? x : PLURAL[x])); const s0 = MOVES[a.m]; if (s0.startsWith('x') || s0.startsWith('p')) { const x = a.args[0]; if (x !== undefined && num(x) === null && !ids.has(x) && !['left', 'right', 'up', 'down', 'me', 'around', 'camera', 'middle', 'center'].includes(x)) err(`There is no “${x}” in this scene for ${p.id} to ${a.m}.`); } } }
    if (!s.parts.length && !s.say.length) err('This scene is empty.'); if (s.parts.length > 7) err(`That’s ${s.parts.length} parts in one scene. Keep it to 7, so people know where to look.`);
  }
  if (!film.scenes.length) bad.push('There are no scenes yet. A scene starts with a place, like “kitchen, night”.');
  if (!film.title) bad.unshift('Give it a title, like “title: The cat and the trash can”.');
  return { film, problems: bad };
}

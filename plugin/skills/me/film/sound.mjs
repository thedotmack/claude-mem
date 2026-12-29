// Music and sound effects for a film, all made from maths: no samples, no known tunes.
//
//   const a = studio(42);                    // a 42 second film
//   a.mood('sneaky', 0, 8);                  // score a stretch in one line
//   a.mood('suspense', 8, 11); a.mood('reveal', 11, 16, { key: 'F' });
//   a.boing(3.2); a.pop(4, 72, .6, -.3);     // effects
//   a.ending(38.5);                          // chord and bell for the closing card
//   const { left, right } = a.done();        // Float32Arrays, about -14 LUFS, never above -2 dBFS
//
// How to read the arguments
//   at       seconds from the start of the film
//   note     a MIDI number (60 is middle C, 62 D, 69 A); instruments also take [62, 65, 69] or 'Dm'
//   gain     1 is the usual level for that sound, .5 is half, 1.5 is loud
//   pan      -1 left, 0 middle, 1 right. gain and pan come last and can be left out
//   beats    lengths in beats follow a.tempo (beats a minute); a.beat is one beat in seconds
//
// Moods     mood(name, from, to, { key: 'D', tempo, gain }), or a.sheet.sneaky(from, to, {…})
//           sneaky, bright, thinking, warm, sad, funny, reveal (hits at `from`), suspense (peaks at `to`)
//           a.band = 'toy' (plucks and reed), 'soft' (felt piano, strings) or 'lounge' (bass, vibes, clarinet).
//           Set it before the moods; it can change halfway.
// Music     level(from, to, dB) turns it down for a while, hush(from, to) stops it dead
// Notes     pluck reed glock piano strings pad brass vibes clarinet upright: (at, notes, seconds, gain, pan)
//           kick brush tap: (at, gain, pan); swirl(at, seconds)
// Patterns  bass(at, notes, beats)  tune(at, [[note, beats], …], 'reed')  arp(at, notes, beats, 'pluck')
//           offbeats(at, chords)  march(at, chords, tune)  swing(at, bass line, chords)  climb(at, seconds, from, count)
//           chord('Dm') and root('Dm') give the notes
// Hits      thud boom slap crash clatter clank clink click shutter crunch crumble: (at, gain, pan)
//           boing pop tick: (at, note, gain, pan); knock(at, times)
// Moves     whoosh riser screech rustle paper: (at, seconds, gain, pan); squeak(at, note); slosh(at)
//           creak slide: (at, seconds, [from note, to note]); steps(at, count, seconds between)
// Bells     bell ding: (at, note, gain, pan); chime(at, notes); sparkle(at, seconds); clock(at, seconds, seconds between)
// Voices    babble(at, seconds, note); purr(at, seconds); chirp(at); keys(at, seconds, keys a second)
// Air       rain wind rumble: (at, seconds, gain, pan)
// Finish    ending(at, { root, minor }), done()

const TAU = Math.PI * 2;
const hz = note => 440 * 2 ** ((note - 69) / 12);
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KINDS = {
  '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], 6: [0, 4, 7, 9], m6: [0, 3, 7, 9],
  dim: [0, 3, 6], aug: [0, 4, 8], sus4: [0, 5, 7], sus2: [0, 2, 7], add9: [0, 2, 4, 7],
};

// 'F#m7' → [6, 'm7']
function parse(name) {
  const [, letter, bend, kind] = /^([A-G])([#b]?)(.*)$/.exec(name) || [];
  if (!letter || !KINDS[kind]) throw new Error(`Unknown chord "${name}". Try D, Dm, D7, Dm7, Dmaj7, D6, Ddim or Dsus4.`);
  return [(PITCH[letter] + (bend === '#') - (bend === 'b') + 12) % 12, kind];
}
const lift = (pitch, low) => low + (((pitch - low) % 12) + 12) % 12; // the first note of that pitch at or above low

// The ready moods, written in D and moved to the key asked for. A bar is [chord, one bass note a beat, melody],
// the melody as note, beats, note, beats …, 0 for a rest. `last` closes the stretch and leans into what follows.
const MOODS = {
  sneaky: {
    bpm: 112, minor: true, feel: 'tiptoe',
    bars: [
      ['Dm', [38, 45, 38, 45], [0, .5, 74, .5, 73, .5, 74, .5, 77, 1, 76, .5, 74, .5]],
      ['A7', [38, 44, 43, 42], [73, 1.2, 0, .8, 70, .5, 69, .5, 68, 1]],
      ['Dm', [38, 45, 38, 45], [69, .8, 0, .2, 74, .5, 73, .5, 74, 1, 0, .5, 69, .5]],
      ['Gm', [43, 38, 43, 42], [0, .5, 70, .5, 69, .5, 70, .5, 74, 1, 72, .5, 70, .5]],
    ],
    last: ['A7', [45, 43, 40, 37], [0, .5, 76, .5, 73, .5, 70, .5, 69, .5, 0, .5, 73, .5]],
  },
  bright: {
    bpm: 112, feel: 'march',
    bars: [
      ['D', [38, 45, 38, 45], [74, .75, 73, .25, 74, .5, 78, .5, 81, 1, 78, 1]],
      ['G', [43, 38, 43, 38], [79, .75, 78, .25, 79, .5, 83, .5, 81, 2]],
      ['A', [45, 40, 45, 40], [81, .75, 80, .25, 81, .5, 76, .5, 79, 1, 76, 1]],
      ['D', [38, 45, 38, 45], [78, .5, 76, .5, 74, .5, 76, .5, 78, 1, 81, 1]],
      ['Bm', [47, 42, 47, 42], [74, .75, 73, .25, 74, .5, 78, .5, 83, 1, 81, .5, 78, .5]],
      ['G', [43, 38, 43, 38], [79, .5, 81, .5, 79, .5, 78, .5, 76, 1, 74, 1]],
    ],
    last: ['A', [45, 40, 45, 37], [81, .5, 83, .5, 81, .5, 78, .5, 76, 1, 73, .8]],
  },
  thinking: {
    bpm: 108, minor: true, feel: 'ponder',
    bars: [
      ['Dm', [38, 0, 37, 0], [0, 1, 81, .5, 0, .5, 79, .5, 77, .5, 76, 1]],
      ['Dm', [36, 0, 35, 0], [0, 1.5, 74, .5, 76, .5, 77, .5, 81, 1]],
      ['Bb', [34, 0, 46, 0], [0, .5, 82, .5, 81, .5, 79, .5, 77, 1, 0, 1]],
      ['Gm', [43, 0, 40, 0], [0, 1, 74, .5, 73, .5, 74, .5, 79, 1.2]],
    ],
    last: ['A7', [45, 0, 37, 0], [0, .5, 81, .5, 79, .5, 76, .5, 73, 1.2]],
  },
  warm: {
    bpm: 116, feel: 'flow',
    bars: [
      ['D', [38], [0, 1, 69, 1, 74, 1, 78, 1]],
      ['Bm', [35], [78, .5, 76, .5, 74, 1.5, 71, .5, 73, 1]],
      ['G', [43], [74, 2, 79, 1, 78, 1]],
      ['A', [45], [76, 2.5, 0, .5, 73, .5, 74, .5]],
      ['F#m', [42], [76, 1.5, 78, .5, 81, 1.5, 78, .5]],
      ['G', [43], [79, 1.5, 78, .5, 76, 1, 74, 1]],
    ],
    last: ['A', [45], [76, 1, 78, .5, 76, .5, 73, 1.6]],
  },
  reveal: {
    bpm: 112, feel: 'grand',
    bars: [
      ['D', [38, 45, 38, 45], [74, .33, 74, .33, 74, .34, 78, .5, 76, .25, 78, .25, 81, 2]],
      ['G', [43, 38, 43, 38], [83, .75, 81, .25, 79, .5, 78, .5, 79, 1, 83, 1]],
      ['D', [38, 45, 38, 42], [81, 1.5, 78, .5, 81, .5, 83, .5, 86, 1]],
      ['Em', [40, 47, 40, 43], [83, .75, 81, .25, 79, .5, 78, .5, 76, 2]],
    ],
    last: ['A', [45, 40, 45, 37], [81, .5, 83, .5, 81, .5, 78, .5, 76, 1, 73, .8]],
  },
  sad: {
    bpm: 72, minor: true, feel: 'slow',
    bars: [
      ['Dm', [38], [0, .5, 77, .5, 76, .5, 74, .5, 69, 2]],
      ['Bb', [46], [0, .5, 74, .5, 72, .5, 70, .5, 65, 2]],
      ['Gm', [43], [0, .5, 70, .5, 74, 1, 79, 1, 77, .5, 76, .5]],
      ['Dm', [38], [77, 1.5, 76, .5, 74, 2]],
    ],
    last: ['A7', [45], [0, .5, 76, .5, 74, .5, 70, .5, 73, 2]],
  },
  funny: {
    bpm: 100, minor: true, feel: 'dry',
    bars: [
      ['Dm', [38, 0, 0, 44], [0, 1, 65, .4, 0, .1, 61, .9]],
      ['Dm', [38, 0, 37, 0], [0, 3, 62, .3, 0, .2, 61, .3]],
      ['Gm', [43, 0, 0, 42], [0, 1, 70, .4, 0, .1, 66, .4, 0, .1, 67, .6]],
      ['A7', [45, 0, 44, 0], [0, 2.5, 68, .3, 0, .2, 69, .6]],
    ],
    last: ['Dm', [50, 49, 0, 0], [0, 2, 57, .3, 0, .7, 57, .25]],
  },
};

export function studio(seconds, { sampleRate = 48000, seed = 1 } = {}) {
  const sr = sampleRate;
  const size = Math.ceil(seconds * sr);
  const stereo = () => [new Float32Array(size), new Float32Array(size)];
  const music = stereo(), effects = stereo(), hall = stereo();
  const rides = []; // level changes for the music
  let hallUsed = false;

  // ---- chance, always the same for the same seed
  let state = seed * 2654435761 >>> 0;
  const rand = (lo = 0, hi = 1) => {
    state = state + 0x6D2B79F5 | 0;
    let x = Math.imul(state ^ state >>> 15, 1 | state);
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x;
    return lo + (hi - lo) * ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
  const hiss = new Float32Array(1 << 19); // about ten seconds of white noise, read from random places
  for (let i = 0; i < hiss.length; i += 2) {
    const size = Math.sqrt(-2 * Math.log(1 - rand())), turn = TAU * rand();
    hiss[i] = size * Math.cos(turn);
    hiss[i + 1] = size * Math.sin(turn);
  }

  // ---- making samples
  const cache = new Map();
  const once = (name, make) => cache.get(name) || (cache.set(name, make()), cache.get(name));

  // f(t, i) for every sample
  function fill(d, f) {
    const x = new Float32Array(Math.max(1, d * sr | 0));
    for (let i = 0; i < x.length; i++) x[i] = f(i / sr, i);
    return x;
  }
  // multiply by f(t)
  function shape(x, f) {
    for (let i = 0; i < x.length; i++) x[i] *= f(i / sr);
    return x;
  }
  // a tone whose pitch moves: hzAt(t) in Hz, wave(phase in turns, t)
  function glide(d, hzAt, wave = p => Math.sin(TAU * p)) {
    let p = 0;
    return fill(d, t => wave(p += hzAt(t) / sr, t));
  }
  // Butterworth filter, 12 dB an octave each time it runs
  function filter(x, high, cut, times) {
    const w = Math.tan(Math.PI * Math.min(cut, sr * .49) / sr), n = 1 / (1 + Math.SQRT2 * w + w * w);
    const b0 = high ? n : w * w * n, b1 = high ? -2 * n : 2 * b0, a1 = 2 * (w * w - 1) * n, a2 = (1 - Math.SQRT2 * w + w * w) * n;
    for (; times > 0; times--) {
      let z1 = 0, z2 = 0;
      for (let i = 0; i < x.length; i++) {
        const v = x[i], y = b0 * v + z1;
        z1 = b1 * v - a1 * y + z2;
        z2 = b0 * v - a2 * y;
        x[i] = y;
      }
    }
    return x;
  }
  const low = (x, cut, times = 2) => filter(x, false, cut, times);
  const high = (x, cut, times = 2) => filter(x, true, cut, times);
  function white(d) {
    const from = rand() * hiss.length | 0, mask = hiss.length - 1;
    return fill(d, (t, i) => hiss[from + i & mask]);
  }
  // noise between two pitches in Hz, dying away at `fade` a second
  const noise = (d, from, to, fade = 0, times = 2) => {
    const x = high(low(white(d), to, times), from, times);
    return fade ? shape(x, t => Math.exp(-t * fade)) : x;
  };
  // a sum of dying sines, each [Hz, level, fade a second, start in turns]
  function ringing(d, parts, attack = .001) {
    const x = new Float32Array(d * sr | 0);
    for (const [f, level, fade, turn = 0] of parts) {
      if (f > sr * .46) continue;
      const step = TAU * f / sr, die = Math.exp(-fade / sr), c = Math.cos(step) * die, s = Math.sin(step) * die;
      let re = level * Math.cos(TAU * turn), im = level * Math.sin(TAU * turn);
      for (let i = 0; i < x.length; i++) {
        x[i] += im;
        const next = re * c - im * s;
        im = re * s + im * c;
        re = next;
      }
    }
    for (let i = 0; i < attack * sr && i < x.length; i++) x[i] *= i / (attack * sr);
    return x;
  }
  // one turn of a wave from its harmonics, as a function of phase in turns
  function wave(name, levels) {
    const table = once(`wave ${name}`, () => Float32Array.from({ length: 4097 }, (_, i) =>
      levels.reduce((sum, level, h) => sum + level * Math.sin(TAU * (h + 1) * i / 4096), 0)));
    return p => {
      const x = (p - Math.floor(p)) * 4096, i = x | 0;
      return table[i] + (table[i + 1] - table[i]) * (x - i);
    };
  }
  const gate = (t, d, attack, release) => clamp(t / attack) * clamp((d - t) / release); // up, hold, down to nothing at d
  const bump = (t, d) => Math.sin(Math.PI * clamp(t / d));

  // ---- placing samples in the film
  function put(bus, at, x, gain = 1, pan = 0, wet = 0) {
    if (!Number.isFinite(at)) throw new Error(`A sound needs a time in seconds, but got ${at}.`);
    const start = Math.round(at * sr), turn = (clamp(pan, -1, 1) + 1) * Math.PI / 4;
    const l = gain * Math.cos(turn) * 1.2, r = gain * Math.sin(turn) * 1.2, end = Math.min(x.length, size - start);
    for (let i = Math.max(0, -start); i < end; i++) {
      bus[0][start + i] += x[i] * l;
      bus[1][start + i] += x[i] * r;
    }
    if (!wet) return;
    hallUsed = true;
    put(hall, at, x, gain * wet, pan * .6);
  }
  const fx = (at, x, gain, pan, wet) => put(effects, at, x, gain, pan, wet);
  const list = notes => typeof notes === 'string' ? a.chord(notes) : [notes].flat().filter(Boolean);
  const spread = (i, n, wide) => n < 2 ? 0 : wide * (2 * i / (n - 1) - 1);

  // ---- the voices, one note each, kept once made
  const plucked = (note, d, bright) => once(`pluck ${note} ${d} ${bright}`, () => ringing(d, Array.from({ length: 8 }, (_, i) => {
    const k = i + 1;
    return [hz(note) * k * (1 + .0003 * k * k), .5 * bright ** i, 4 + 2.6 * k];
  }), .003));
  const thump = () => {
    const soft = once('soft hiss', () => low(hiss.slice(0, 1 << 17), 1500)), from = rand() * (soft.length - .1 * sr) | 0;
    return fill(.08, (t, i) => soft[from + i] * Math.exp(-t * 90) * .25);
  };
  const reedy = (note, d) => once(`reed ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), tone = wave('reed', [1, .06, .42, 0, .2, 0, .08]);
    return shape(glide(d + .08, t => f * (1 + .004 * Math.sin(TAU * 5.2 * t) * clamp(t / .25)), tone), t => .3 * gate(t, d + .08, .025, .07));
  });
  const glocked = (note, d) => once(`glock ${note} ${d}`, () => {
    const f = hz(note);
    return ringing(d, [[f, .35, 4], [f * 2.76, .1225, 9], [f * 5.4, .0525, 16]]);
  });
  // felt on two strings, each partial fast at first, then slow
  const felted = (note, d) => once(`piano ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), slow = .55 * 2 ** ((note - 60) / 18), parts = [];
    for (let k = 1; k <= 9; k++) {
      const p = f * k * Math.sqrt(1 + .0004 * k * k), level = .55 * k ** -1.15 * Math.exp(-(k - 1) * hz(note) / 900) * (k === 7 ? .4 : 1);
      parts.push([p * .9997, level * .62, slow * (2.6 + 1.3 * k)], [p * 1.0004, level * .38, slow * (.8 + .5 * k), .04]);
    }
    const x = shape(ringing(d + .22, parts, .007), t => clamp((d + .22 - t) / .2) ** 2), felt = low(hiss.slice(0, .09 * sr), 700);
    for (let i = 0; i < felt.length && i < x.length; i++) x[i] += felt[i] * Math.exp(-i / sr * 70) * .16;
    return x;
  });
  const bowed = (note, d) => once(`strings ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), n = Math.min(14, 7000 / f | 0), tone = wave(`bow ${n}`, Array.from({ length: n }, (_, i) => (i + 1) ** -1.25));
    const x = new Float32Array((d + .5) * sr | 0), up = Math.min(.45, d * .4);
    [[-.0031, 4.7, 0], [.0004, 5.3, .3], [.0034, 5.8, .7]].forEach(([off, rate, turn]) => {
      let p = turn;
      for (let i = 0; i < x.length; i++) x[i] += tone(p += f * (1 + off + .0022 * Math.sin(TAU * (rate * i / sr + turn))) / sr);
    });
    return low(shape(x, t => .16 * Math.sin(Math.PI / 2 * gate(t, d + .5, up, .55)) ** 1.5), 2300, 1);
  });
  const padded = (note, d) => once(`pad ${note} ${d.toFixed(3)}`, () => {
    const parts = [];
    for (const [k, level] of [[1, .5], [2, .175], [3, .07]])
      for (const off of [-.0016, .0017]) parts.push([hz(note) * k * (1 + off), level, 0, note * .37 % 1]);
    return shape(ringing(d + .6, parts), t => gate(t, d + .6, .5, .7));
  });
  const brassy = (note, d, attack) => once(`brass ${note} ${d.toFixed(3)} ${attack}`, () => {
    const n = (d + .5) * sr | 0, x = new Float32Array(n), level = new Float32Array(n), growth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      level[i] = gate(i / sr, d + .5, attack, .5);
      growth[i] = level[i] ** .22; // higher harmonics open later
    }
    for (let h = 1; h <= 10; h++) {
      for (let i = 0; i < n; i++) level[i] *= growth[i];
      for (const off of [-.0025, 0, .003]) { // the three players meet in the middle of the note
        const tone = ringing(d + .5, [[hz(note) * h * (1 + off), .3 / h ** 1.15, 0, -hz(note) * h * off * d / 2]], 0);
        for (let i = 0; i < n; i++) x[i] += tone[i] * level[i];
      }
    }
    return low(x, 1700, 1);
  });
  const vibed = (note, d) => once(`vibes ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), x = ringing(d + .8, [[f, 1, 1.5], [f * 3.98, .3, 7], [f * 9.9, .1, 22]], .002);
    return shape(x, t => (.89 - .11 * Math.sin(TAU * 5.2 * t)) * clamp((d + .8 - t) / .5));
  });
  const clear = (note, d) => once(`clarinet ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), tone = wave('clarinet', [1, .06, .42, .04, .2, 0, .09, 0, .04]), from = note * 997 % 4096;
    const pitch = t => f * (1 + .004 * Math.sin(TAU * 5 * t) * clamp((t - .2) / .3)) * (1 - .02 * Math.exp(-t / .03));
    const x = glide(d + .09, pitch, tone);
    for (let i = 0; i < x.length; i++) x[i] += .02 * hiss[from + i & hiss.length - 1];
    return low(shape(x, t => gate(t, d + .09, .03, .09)), 2600, 1);
  });
  const upright = (note, d) => once(`upright ${note} ${d.toFixed(3)}`, () => {
    const f = hz(note), levels = [.8, .7, .55, .34, .22, .14, .08], long = Math.max(d, .15) + .12;
    const x = new Float32Array(long * sr | 0), finger = high(low(hiss.slice(note * 512, note * 512 + x.length), 1400, 1), 300, 1);
    levels.forEach((level, i) => {
      const h = i + 1, fade = 1.8 + 1.7 * h;
      let p = .3 * h; // the string starts a touch sharp and settles
      for (let j = 0; j < x.length; j++) x[j] += level * Math.sin(p += TAU * f * h / sr * (1 + .012 * Math.exp(-j / sr / .02))) * Math.exp(-j / sr * fade);
    });
    for (let j = 0; j < x.length; j++) x[j] = Math.tanh(1.3 * gate(j / sr, long, .004, .09) * (x[j] + .5 * finger[j] * Math.exp(-j / sr / .012)));
    return x;
  });
  const drum = () => once('drum', () => fill(.25, t => .8 * Math.sin(TAU * (52 * t + 68 * (1 - Math.exp(-t * 30)) / 30)) * Math.exp(-t * 13)));
  const deep = (f, d, drop) => glide(d, t => f * (1 + drop * Math.exp(-t / .03)), (p, t) => Math.sin(TAU * p) * Math.exp(-t / (d * .28)));
  // struck metal: many clashing partials above `base` Hz
  function metal(base, d, count = 14, dark = 1) {
    const parts = Array.from({ length: count }, (_, k) =>
      [base * (1 + k * .62 + rand(-.15, .2)), .25 / (1 + k * .28), (5 + k * 1.7) * dark, rand()]);
    return ringing(d, parts);
  }

  // Straight halves, or long and short ones when the band swings.
  const when = beats => {
    const whole = Math.floor(beats), part = beats - whole, middle = a.band === 'lounge' ? .667 : .5;
    return (whole + (part < .5 ? part * 2 * middle : middle + (part - .5) * 2 * (1 - middle))) * a.beat;
  };
  const fifth = note => note + 7 > 48 ? note - 5 : note + 7;

  const a = {
    seconds, sampleRate,
    tempo: 112, // beats a minute
    band: 'toy', // what the moods and the ending are played on: 'toy', 'soft' or 'lounge'
    key: 'D', // the last mood's key, used by ending
    minor: false,
    get beat() { return 60 / a.tempo; },

    // 'Dm' → [62, 65, 69]: the notes that sit between `low` and an octave up. Four-note chords leave the root to the bass.
    chord(name, low = 61) {
      const [pitch, kind] = parse(name), steps = KINDS[kind];
      return (steps.length > 3 ? steps.slice(1) : steps).map(s => lift(pitch + s, low)).sort((x, y) => x - y);
    },
    root: name => lift(parse(name)[0], 38), // 'Dm' → 38, a bass note from 38 to 49

    // Turn the music down (or up) by dB from one moment to another. Effects stay as they are.
    level(from, to, dB) { rides.push([from, to, 10 ** (dB / 20)]); },
    // The music stops dead, and what was ringing with it.
    hush(from, to) { rides.push([from, to, 0]); },

    // ---- instruments
    pluck(at, notes, d = .7, gain = 1, pan = 0, bright = .5) { // short plucked string. d is how long it may ring
      for (const n of list(notes)) {
        put(music, at, plucked(n, d, bright), .45 * gain, pan);
        put(music, at, thump(), .45 * gain, pan);
      }
    },
    reed(at, notes, d = .5, gain = 1, pan = 0) { for (const n of list(notes)) put(music, at, reedy(n, d), .42 * gain, pan); }, // toy clarinet
    glock(at, notes, d = 1.2, gain = 1, pan = 0) { for (const n of list(notes)) put(music, at, glocked(n, d), .4 * gain, pan); }, // little bells
    piano(at, notes, d = 1.6, gain = 1, pan = 0) { // soft felt piano
      for (const n of list(notes)) put(music, at, felted(n, d), .34 * gain, pan + (n - 62) / 90, .3);
    },
    strings(at, notes, d = 3, gain = 1, pan = 0) { // a small section, slow to speak
      list(notes).forEach((n, i, all) => put(music, at, bowed(n, d), .17 * gain, pan + spread(i, all.length, .5), .5));
    },
    pad(at, notes, d = 3, gain = 1, pan = 0) { // a warm hum under everything
      list(notes).forEach((n, i, all) => put(music, at, padded(n, d), .08 * gain, pan + spread(i, all.length, .5)));
    },
    brass(at, notes, d = 1.5, gain = 1, pan = 0, attack = .35) { // low brass that swells
      for (const n of list(notes)) put(music, at, brassy(n, d, attack), .27 * gain, pan, .6);
    },
    vibes(at, notes, d = 1.4, gain = 1, pan = 0) { // vibraphone, chords softly rolled
      list(notes).forEach((n, i, all) => put(music, at + i * .012, vibed(n, d), .2 * gain, pan + spread(i, all.length, .3), .26));
    },
    clarinet(at, notes, d = .5, gain = 1, pan = 0) { for (const n of list(notes)) put(music, at, clear(n, d), .19 * gain, pan, .26); },
    upright(at, notes, d = .56, gain = 1, pan = 0) { // double bass
      for (const n of list(notes)) put(music, at, upright(n, d), .3 * gain, pan, .08);
    },
    kick(at, gain = 1, pan = 0) { put(music, at, drum(), .5 * gain, pan); },
    brush(at, gain = 1, pan = .2) { put(music, at, shape(high(white(.12), 5000), t => .16 * Math.exp(-t * 34)), gain, pan); }, // light shaker
    tap(at, gain = 1, pan = -.15) { // brush on a snare
      put(music, at, shape(noise(.16, 1800, 7000, 0, 1), t => clamp(t / .002) * Math.exp(-t / .03)), .32 * gain, pan, .16);
    },
    swirl(at, d = .5, gain = 1, pan = 0) { // brush going round
      put(music, at, shape(noise(d, 1200, 5200, 0, 1), t => bump(t, d) ** 1.5), .13 * gain, pan, .16);
    },

    // ---- patterns, in beats
    bass(at, notes, beats = 1, gain = 1, pan = 0) { // one plucked note every `beats`, 0 for a rest
      [notes].flat().forEach((n, i) => a.pluck(at + i * beats * a.beat, n, .8, 1.65 * gain, pan, .55));
    },
    tune(at, notes, on = 'reed', gain = 1, pan = -.2) { // [[74, .5], [0, .5], [77, 1]]: note and beats. `on` is any instrument
      let beat = 0;
      const held = ['reed', 'clarinet', 'strings', 'brass'].includes(on);
      for (const [n, long] of notes) {
        const start = when(beat), d = when(beat + long) - start;
        if (n) a[on](at + start, n, held ? d * .86 : Math.max(on === 'glock' ? 1.2 : .7, d), gain, pan);
        beat += long;
      }
    },
    arp(at, notes, step = .5, on = 'pluck', gain = 1, pan = .2) { // one after another, a note every `step` beats, side to side
      const all = typeof notes === 'string' ? a.chord(notes) : notes;
      all.forEach((n, i) => a[on](at + when(i * step), n, 1.1, .65 * gain, i % 2 ? pan : -pan));
    },
    climb(at, d = 1, from = 50, count = 12, gain = 1, pan = 0) { // quick plucks up the steps, louder and louder (count < 0 goes down)
      const n = Math.abs(count);
      for (let i = 0; i < n; i++) a.pluck(at + d * i / n, from + i * Math.sign(count), .13, (.45 + .6 * i / n) * gain, pan);
    },
    offbeats(at, chords, gain = 1, pan = .35) { // ['Dm', 'Dm', 'A7']: one short chord between each beat, 0 for none
      [chords].flat().forEach((c, i) => c && a.pluck(at + when(i + .5), c, .35, .45 * gain, pan, .45));
    },
    march(at, chords = ['D', 'G', 'A', 'D'], notes = null, gain = 1) { // a bar of four beats to a chord, with a tune on top
      [chords].flat().forEach((c, bar) => {
        const t = at + bar * 4 * a.beat, r = a.root(c);
        a.bass(t, [r, fifth(r), r, fifth(r)], 1, gain);
        a.offbeats(t, [c, c, c, c], gain);
        for (let q = 0; q < 4; q++) a.brush(t + when(q + .5), gain);
        a.kick(t, gain);
        a.kick(t + 2 * a.beat, .8 * gain);
      });
      if (notes) a.tune(at, notes, 'reed', gain);
    },
    swing(at, line, chords = null, gain = 1) { // lounge trio: a bass note a beat, or [long, short]; a chord a bar if you like
      line.forEach((n, i) => {
        const t = at + i * a.beat, [first, second] = [n].flat();
        a.upright(t, first, second ? .38 : .56, gain);
        if (second) a.upright(t + a.beat * .667, second, .2, .75 * gain);
        a.swirl(t, a.beat * .95, .7 * gain, i % 2 ? -.35 : .35);
        if (i % 2) a.tap(t, .8 * gain);
        a.tap(t + a.beat * .667, .28 * gain, .3);
        if (chords && i % 4 === 0 && chords[i / 4]) a.vibes(t + a.beat * .667, chords[i / 4], .5, .8 * gain);
      });
    },

    // ---- effects: hits
    thud(at, gain = 1, pan = 0) { // something soft and heavy lands
      fx(at, drum(), .9 * gain, pan);
      fx(at, noise(.2, 120, 900, 22), .9 * gain, pan);
    },
    boom(at, gain = 1, pan = 0) { // something enormous lands
      fx(at, deep(54, .8, 1.1), 1.3 * gain, pan, .3);
      fx(at, metal(125, 1.5, 16, .7), .8 * gain, pan, .3);
      fx(at, metal(530, .4, 8, 1.4), .25 * gain, pan, .3);
    },
    slap(at, gain = 1, pan = 0) { fx(at, noise(.09, 500, 6500, 46), gain, pan); fx(at, drum(), .5 * gain, pan); },
    knock(at, times = 3, gain = 1, pan = 0) { // on a wooden door
      for (let i = 0; i < times; i++) {
        fx(at + i * .17, ringing(.2, [[185, .8, 30], [410, .5, 42], [790, .25, 60]]), .7 * gain * rand(.85, 1), pan);
        fx(at + i * .17, noise(.04, 500, 3500, 110), .5 * gain, pan);
      }
    },
    crash(at, gain = 1, pan = 0) { // a pile of things comes down, bits rolling after
      const g = .85 * gain;
      fx(at, noise(.5, 60, 500, 9), 1.2 * g, pan);
      fx(at, drum(), g, pan);
      for (const f of [311, 466, 734, 1130, 1790, 2650, 3400]) {
        fx(at, ringing(1.1, [[f * rand(.98, 1.02), 1, rand(4, 9)]]), .15 * g, pan + rand(-.5, .6));
      }
      for (let i = 0; i < 7; i++) {
        fx(at + .16 + i * .0525 * (1 + .12 * i), ringing(.16, [[rand(900, 1500), 1, 28]]), .2 * g * .8 ** i, pan + .4);
      }
    },
    clatter(at, gain = 1, pan = .15) { // a metal tray or bucket goes over and rocks to a stop
      const g = 1.1 * gain;
      fx(at, deep(82, .5, 1), .85 * g, pan, .28);
      fx(at, metal(190, 1.1), .62 * g, pan, .28);
      fx(at + .004, metal(410, .7), .35 * g, pan, .28);
      fx(at + .2, metal(205, .7), .25 * g, pan, .28);
      fx(at + .2, deep(95, .3, 1), .28 * g, pan, .28);
      fx(at + .36, metal(215, .5), .12 * g, pan, .28);
      a.rustle(at + .02, .8, .55 * gain, pan + .2);
    },
    clank(at, gain = 1, pan = 0) { // heavy metal set down
      const g = .75 * gain;
      fx(at, ringing(1.3, [212, 395, 640, 1012, 1555, 2320].map(f => [f, .2, 3 + f / 420])), g, pan);
      fx(at, drum(), .9 * g, pan);
      fx(at, noise(.08, 800, 6000, 60), .7 * g, pan);
    },
    clink(at, gain = 1, pan = 0) { // spoon, glass, coin
      a.tick(at, 86, gain, pan);
      fx(at, ringing(.8, [[2100, 1, 9], [3370, 1, 9]]), .09 * gain, pan);
    },
    boing(at, note = 50, gain = 1, pan = 0, wobble = 3) { // a spring. wobble 2 goes on longer, 4 is short
      const f = hz(note);
      const bend = t => f * (1 + .55 * Math.sin(TAU * 7.2 * t) * Math.exp(-t * wobble));
      fx(at, glide(1.1, bend, (p, t) => (Math.sin(TAU * p) + .4 * Math.sin(2 * TAU * p) + .2 * Math.sin(3 * TAU * p)) * Math.exp(-t * 3.2)), .45 * gain, pan);
    },
    pop(at, note = 68, gain = 1, pan = 0) {
      const f = hz(note);
      fx(at, fill(.09, t => Math.sin(TAU * (f * t + 2600 * t * t)) * Math.exp(-t * 32)), .3 * gain, pan);
    },
    tick(at, note = 98, gain = 1, pan = 0) { // a small hard tap. 98 is a clock, 80 wood, 63 a footstep
      const x = ringing(.05, [[hz(note), 1, 130]], 0), scratch = noise(.05, 1500, 8000, 140);
      fx(at, x, .4 * gain, pan);
      fx(at, scratch, .24 * gain, pan);
    },
    click(at, gain = 1, pan = .1) { // a switch: down and up
      const x = ringing(.05, [[900, .8, 167]]), scratch = shape(noise(.05, 1500, 6000, 0, 1), t => Math.exp(-t / .004));
      for (const [later, g] of [[0, .5], [.045, .22]]) { fx(at + later, x, g * gain, pan); fx(at + later, scratch, g * gain, pan); }
    },
    shutter(at, gain = 1, pan = 0) { // camera
      a.tick(at, 90, 2 * gain, pan);
      a.tick(at + .09, 85, 1.6 * gain, pan);
      fx(at, noise(.1, 1200, 9000, 45), .5 * gain, pan);
    },
    crunch(at, gain = 1, pan = 0) { // one bite or step in gravel
      for (let i = 0; i < 5; i++) fx(at + i * .017, noise(.05, 900, 7000, 70), .5 * gain * rand(.5, 1), pan);
    },
    crumble(at, gain = 1, pan = 0) {
      for (let i = 0; i < 8; i++) {
        fx(at + rand(0, .22), noise(.05, 900, 5000, 70), .35 * gain * rand(.4, 1), pan + rand(-.2, .2));
      }
    },

    // ---- effects: movement
    whoosh(at, d = .35, gain = 1, pan = 0) { fx(at, shape(noise(d, 400, 2600), t => bump(t, d) ** 2), .32 * gain, pan); },
    riser(at, d = 1.5, gain = 1, pan = 0) { // air rushing up to a cut or a hit at at + d
      const bright = noise(d, 1800, 9000), dark = noise(d, 300, 1800);
      fx(at, fill(d, (t, i) => (dark[i] * (1 - t / d * .6) + bright[i] * (t / d) ** 2) * (t / d) ** 2.2 * clamp((d - t) / .02)), .3 * gain, pan);
    },
    creak(at, d = .6, notes = [53, 62], gain = 1, pan = .2) { // a door or a chair, bending between two pitches
      const f0 = hz(notes[0]), f1 = hz(notes[1]);
      const x = low(glide(d, t => f0 + (f1 - f0) * (t / d) ** 2, p => (p % 1 < .5 ? 1 : -1) * Math.exp(-(p % 1) * 5)), 2300);
      fx(at, shape(x, t => gate(t, d, .05, .05) * (.6 + .4 * Math.sin(TAU * 9 * t))), .16 * gain, pan);
    },
    squeak(at, note = 84, gain = 1, pan = 0) { // mouse, shoe, a surprised little voice
      const f = hz(note);
      fx(at, fill(.13, t => Math.sin(TAU * (f * t + f * 1.1 * t * t)) * bump(t, .13)), .08 * gain, pan);
    },
    screech(at, d = .85, gain = 1, pan = 0) { // brakes
      const x = glide(d, t => 1750 + 420 * clamp(t / .12) + 26 * Math.sin(TAU * 31 * t), p => Math.sin(TAU * p) + .3 * Math.sin(2 * TAU * p));
      fx(at, shape(x, t => clamp(t / .05) * Math.exp(-Math.max(0, t - d * .53) * 6.8 / d)), .3 * gain, pan);
    },
    slide(at, d = .6, notes = [84, 60], gain = 1, pan = 0) { // slide whistle, falling or rising
      const pitch = t => hz(notes[0] + (notes[1] - notes[0]) * (t / d) ** 1.4 + .25 * Math.sin(TAU * 6.5 * t));
      const x = glide(d, pitch, p => Math.sin(TAU * p) + .12 * Math.sin(3 * TAU * p));
      fx(at, shape(x, t => gate(t, d, .03, .07)), .16 * gain, pan);
    },
    rustle(at, d = .6, gain = 1, pan = 0) { // leaves, a bag, someone rummaging
      const points = Array.from({ length: Math.ceil(d * 28) + 2 }, () => rand(.05, 1) ** 2);
      const x = noise(d, 1800, 9000, 0, 1);
      const uneven = t => points[t * 28 | 0] + (points[(t * 28 | 0) + 1] - points[t * 28 | 0]) * (t * 28 % 1);
      fx(at, shape(x, t => uneven(t) * bump(t, d) ** .6), .33 * gain, pan);
    },
    paper(at, d = .12, gain = 1, pan = 0) { // a sheet flicked, or shaken when longer than .25 s
      if (d <= .25) fx(at, noise(d, 1500, 7000, 3.1 / d), .35 * gain, pan);
      else fx(at, shape(high(white(d), 2600), t => (.4 + .6 * (Math.sin(TAU * 17 * t) > 0)) * bump(t, d)), .22 * gain, pan);
    },
    slosh(at, gain = 1, pan = 0) { // a full cup, a bucket
      fx(at, shape(low(white(.35), 700), t => Math.sin(TAU * 9 * t) ** 2 * Math.exp(-t * 8)), .65 * gain, pan);
    },
    steps(at, count = 4, every = .4, gain = 1, pan = 0) { // soft footsteps, left and right
      for (let i = 0; i < count; i++) {
        fx(at + i * every, deep(i % 2 ? 78 : 86, .16, .8), .5 * gain, pan + (i % 2 ? .12 : -.12));
        fx(at + i * every, noise(.06, 300, 2200, 60), .22 * gain, pan);
      }
    },

    // ---- effects: bells
    bell(at, note = 67, gain = 1, pan = 0) { // a church or a tower clock, one stroke
      const f = hz(note);
      fx(at, ringing(2.4, [[f, 1, 1.8], [f * 2.01, .6, 2.6], [f * 3.02, .35, 3.5], [f * 4.21, .2, 5]]), .3 * gain, pan);
    },
    chime(at, notes = [81, 88], gain = 1, pan = 0) { // doorbell, new message
      list(notes).forEach((n, i) => fx(at + i * .1, glocked(n, 1), .4 * gain, pan));
    },
    ding(at, note = 88, gain = 1, pan = 0) { // lift, oven, right answer
      fx(at, ringing(1.2, [[hz(note), 1, 3.5], [hz(note) * 1.5, .5, 4.5]]), .2 * gain, pan);
    },
    sparkle(at, d = 1, gain = 1, pan = 0) { // stars, magic, a very clean plate
      const scale = [86, 88, 90, 93, 95, 98, 100, 102, 105], n = Math.ceil(d * 11);
      for (let i = 0; i < n; i++) {
        const note = scale[Math.min(8, rand(0, 4) + i * 5 / n | 0)];
        fx(at + d * (i / n) ** .85, glocked(note, 1.1), rand(.16, .26) * gain, pan + rand(-.7, .7));
      }
    },
    clock(at, d = 2, every = .5, gain = 1, pan = 0) {
      for (let i = 0; i * every < d; i++) a.tick(at + i * every, i % 2 ? 94 : 98, gain, pan + (i % 2 ? .1 : -.1));
    },

    // ---- effects: voices, machines and air
    keys(at, d = 1, rate = 13, gain = 1, pan = 0) { // typing for d seconds, about `rate` keys a second
      for (let t = 0; t < d; t += rand(.65, 1.35) / rate) {
        const g = .3 * gain * rand(.65, 1.1), side = pan + rand(-.35, .35);
        fx(at + t, ringing(.04, [[rand(1500, 2400), .5, 190]], 0), g, side);
        fx(at + t, noise(.04, 1200, 7000, 150), g, side);
      }
    },
    babble(at, d = 1, note = 52, gain = 1, pan = 0) { // someone talking, no words. 50 low, 56 high
      for (let t = 0; t < d;) {
        const long = rand(.06, .11), f = hz(note) * rand(.85, 1.3);
        fx(at + t, low(fill(long, s => (Math.sin(TAU * f * s) < 0 ? -1 : 1) * bump(s, long)), 1400), .13 * gain, pan);
        t += long + .015;
      }
    },
    chirp(at, gain = 1, pan = .5) { // one cricket, three beats. Funny after a silence
      const x = fill(.05, t => Math.sin(TAU * 4300 * t) * bump(t, .05) * (.5 + .5 * Math.sin(TAU * 120 * t)));
      for (let i = 0; i < 3; i++) fx(at + i * .07, x, .08 * gain, pan);
    },
    purr(at, d = 1.2, gain = 1, pan = 0) { // a cat, or a snore: about one breath every .6 s
      const n = Math.max(1, Math.round(d / .6)), long = .92 * d / n;
      for (let i = 0; i < n; i++) {
        fx(at + i * d / n, shape(low(white(long), 700), t => bump(t, long) ** 2 * (.6 + .4 * Math.sin(TAU * 24 * t))), .32 * gain, pan);
      }
    },
    rain(at, d = 4, gain = 1) { // on a window
      const edge = t => gate(t, d, .6, .8);
      for (const side of [-.7, .7]) fx(at, shape(noise(d, 900, 7000), edge), .035 * gain, side);
      for (let t = 0; t < d; t += rand(.02, .11)) fx(at + t, noise(.02, 1500, 7000, 220), .2 * gain * rand(.2, 1) * edge(t), rand(-.8, .8));
    },
    wind(at, d = 4, gain = 1, pan = 0) {
      fx(at, shape(noise(d, 300, 1100), t => bump(t, d) ** 2 * (1 + .5 * Math.sin(TAU * .7 * t))), .16 * gain, pan);
    },
    rumble(at, d = 1.5, gain = 1, pan = 0) { // thunder, a lorry, a hungry stomach
      fx(at, shape(noise(d, 35, 180), t => gate(t, d, .3, .5)), 1.3 * gain, pan);
    },

    // ---- moods
    // Fills from → to exactly: the tempo bends a little so the bars fit, and the next mood can start on `to`.
    mood(name, from, to, options = {}) {
      const go = a.sheet[name];
      if (!go) throw new Error(`Unknown mood "${name}". There is ${Object.keys(a.sheet).join(', ')}.`);
      go(from, to, options);
    },

    // The closing card: one soft chord at at + .25, a small bell at at + .65, quiet again by at + 3.3.
    // root is a note (62) or a name ('D'). Left out, both follow the last mood.
    ending(at, { root = a.key, minor = /m$/.test(root) || (root === a.key && a.minor) } = {}) {
      bandNow();
      const r = lift(typeof root === 'string' ? parse(root.replace(/m$/, ''))[0] : root, 45), third = minor ? 15 : 16, t = at + .25;
      const notes = [r, r + 7, r + 12, r + third, r + 19];
      if (a.band === 'soft') {
        a.piano(t, [r - 12, ...notes], 2.4, .62);
        a.strings(t, notes.slice(1), 1.9, .45);
      } else if (a.band === 'lounge') {
        a.upright(t, r > 50 ? r - 12 : r, 1.6, .8);
        a.vibes(t, notes.slice(1), 1.9, .5);
      } else {
        a.pluck(t, [r - 12, ...notes], 2.4, .75, 0, .5);
        a.pad(t, notes.slice(1), 1.9, .8);
      }
      a.glock(at + .65, r + (r > 51 ? 24 : 36), 2.2, .85, .2);
    },

    done,
  };

  // ---- how each band plays a mood's parts: tune, bass, the chords between beats, drums
  const bands = {
    toy: {
      lead(t, n, d, g, mood) {
        if (mood === 'thinking') a.pluck(t, n, .8, .95 * g, -.2, .45);
        else if (mood === 'sad') a.glock(t, n, 1.8, .75 * g, .1);
        else a.reed(t, n, d * .86, (mood === 'warm' ? .8 : 1) * g, -.22);
      },
      low: (t, n, d, g) => a.pluck(t, n, Math.max(.8, d), 1.6 * g, 0, .55),
      stab: (t, notes, g) => a.pluck(t, notes, .32, .45 * g, .35, .45),
      roll: (t, n, g, side) => a.pluck(t, n, 1.1, .6 * g, side, .45),
      bed: (t, notes, d, g) => a.pad(t, notes, d, g),
      drum(t, g, big) { if (big) a.kick(t, g); else a.brush(t, g); },
    },
    soft: {
      lead: (t, n, d, g) => a.piano(t, n, Math.max(.9, d * 1.15), 1.05 * g, .05),
      low: (t, n, d, g) => a.piano(t, n < 36 ? n + 12 : n, Math.max(.45, d), 1.15 * g, -.05),
      stab: (t, notes, g) => a.piano(t, notes, .3, .34 * g, .05),
      roll: (t, n, g) => a.piano(t, n, 1.1, .5 * g),
      bed: (t, notes, d, g) => a.strings(t, notes, d, .6 * g),
      drum() {},
    },
    lounge: {
      lead(t, n, d, g, mood) {
        if (['warm', 'thinking', 'sad'].includes(mood)) a.vibes(t, n, Math.max(.8, d), 1.2 * g, .15);
        else a.clarinet(t, n - (mood === 'funny' ? 0 : 12), d * .8, g, -.12);
      },
      low: (t, n, d, g) => a.upright(t, n, Math.min(d * .9, 1.6), g),
      stab: (t, notes, g) => a.vibes(t, notes, .3, .42 * g),
      roll: (t, n, g, side) => a.vibes(t, n, .6, .36 * g, side),
      bed: (t, notes, d, g) => a.vibes(t, notes, Math.min(d, 1.8), .45 * g),
      drum(t, g, big) { if (big) a.swirl(t, .5, g, -.2); else a.tap(t, .5 * g, .1); },
    },
  };

  function bandNow() {
    if (!bands[a.band]) throw new Error(`Unknown band "${a.band}". There is ${Object.keys(bands).join(', ')}.`);
    return bands[a.band];
  }

  // What goes on under the tune. b is the beat from the start of the bar, up to `beats`.
  const feels = {
    tiptoe({ band, t, chord, low, beats, bar, g }) {
      low.slice(0, beats).forEach((n, b) => {
        band.low(t(b), n, .55 * a.beat, g);
        band.drum(t(b + .5), .8 * g);
        if (bar % 2 || b % 2) band.stab(t(b + .5), chord(61), .75 * g);
      });
    },
    march({ band, t, chord, low, beats, g }) {
      low.slice(0, beats).forEach((n, b) => {
        band.low(t(b), n, .8 * a.beat, g);
        band.stab(t(b + .5), chord(61), g);
        band.drum(t(b + .5), g);
        if (b % 2 === 0) band.drum(t(b), b ? .8 * g : g, true);
      });
    },
    ponder({ band, t, chord, low, beats, bar, g }) {
      const top = chord(57);
      low.slice(0, beats).forEach((n, b) => {
        if (n) band.low(t(b), n < 36 ? n + 12 : n, a.beat, .8 * g);
        else band.roll(t(b), top[(b + bar) % top.length], .8 * g, .25);
      });
      if (bar % 2) a.glock(t(beats - 1), chord(85)[bar % 3], 1.2, .4 * g, .35);
    },
    flow({ band, t, chord, low, beats, seconds, g }) {
      const under = chord(50), over = chord(62), notes = [under[0], under[2], over[0], over[1], over[2], over[1], over[0], under[2]];
      band.low(t(0), low[0], 1.8, .85 * g);
      for (let i = 0; i < beats * 2; i++) band.roll(t(i / 2), notes[i], g, i % 2 ? .2 : -.2);
      band.bed(t(0), [under[1], under[2], over[0], over[1]], seconds, g);
    },
    slow({ band, t, chord, low, beats, seconds, g }) {
      const under = chord(50);
      band.low(t(0), low[0], 2.2, .7 * g);
      for (let b = 1; b < beats; b++) band.roll(t(b), under[b % 3], .75 * g, b % 2 ? .2 : -.2);
      band.bed(t(0), [under[0], under[2], ...chord(62).slice(0, 2)], seconds, 1.15 * g);
    },
    dry({ band, t, low, beats, g }) {
      low.slice(0, beats).forEach((n, b) => n && band.low(t(b), n, .3 * a.beat, .9 * g));
    },
    grand({ band, t, chord, low, beats, seconds, bar, g }) {
      if (bar) feels.march({ band, t, chord, low, beats, g: .9 * g });
      else {
        const root = low[0], hit = [root, root + 12, ...chord(root + 16), ...chord(root + 24)];
        if (a.band === 'toy') a.pluck(t(0), hit, 1.9, .85 * g, 0, .6);
        if (a.band === 'soft') a.piano(t(0), hit, 2, .7 * g);
        if (a.band === 'lounge') { a.brass(t(0), hit.slice(0, 5), seconds, .55 * g, 0, .12); a.upright(t(0), root, .8, g); }
        a.kick(t(0), 1.5 * g);
        for (let b = 1; b < beats; b++) band.low(t(b), low[b], .8 * a.beat, .75 * g);
        [48, 52, 55, 60].forEach((up, i) => a.glock(t(0) + .1 + i * .085, root + up, 1.6, .95 * g, .3));
      }
      band.bed(t(0), chord(57), seconds, 1.3 * g);
    },
  };

  const heard = {}; // how often each mood has played, so it doesn't start the same way twice running

  function play(name, from, to, { key = 'D', tempo, gain = 1 } = {}) {
    if (!(to > from)) throw new Error(`The mood "${name}" needs an end after its start (${from} to ${to}).`);
    const score = MOODS[name], shift = lift(parse(key.replace(/m$/, ''))[0], -4) - 2, span = to - from, keep = a.tempo;
    Object.assign(a, { key: key.replace(/m$/, ''), minor: !!score.minor });
    // whole beats that fill the span, an even number if that stays close to the tempo
    const wish = span * (tempo || score.bpm * (a.band === 'lounge' && score.bpm > 90 ? .9 : 1)) / 60, even = 2 * Math.round(wish / 2);
    const total = even && Math.abs(even / wish - 1) < .13 ? even : Math.max(1, Math.round(wish));
    a.tempo = 60 * total / span;
    const band = bandNow(), bars = Math.ceil(total / 4), start = name === 'reveal' ? 0 : 2 * (heard[name] || 0);
    heard[name] = (heard[name] || 0) + 1;
    for (let bar = 0; bar < bars; bar++) {
      const closing = bar === bars - 1 && bars > 1, beats = Math.min(4, total - bar * 4), skip = closing ? 4 - beats : 0;
      const [name7, line, melody] = closing ? score.last : score.bars[(bar + start) % score.bars.length];
      const lower = line.map(n => n && n + shift < 34 ? n + shift + 12 : n && n + shift), low = lower.length > 1 ? lower.slice(skip) : lower;
      const t = b => from + (bar * 4 * a.beat) + when(b), seconds = beats * a.beat;
      const richer = a.band === 'lounge' && !/7/.test(name7) ? name7 + (name7 === 'A' ? '7' : /m$/.test(name7) ? '7' : 'maj7') : name7;
      const chord = floor => a.chord(richer, floor - shift).map(n => n + shift);
      feels[score.feel]({ band, t, chord, low, beats, bar, seconds: closing || bars === 1 ? seconds - .3 : seconds, g: gain });
      for (let i = 0, b = -skip; i < melody.length; b += melody[i + 1], i += 2) {
        if (!melody[i] || b < 0 || b >= beats - .01) continue;
        const end = Math.min(b + melody[i + 1], beats);
        band.lead(t(b), melody[i] + shift, t(end) - t(b), gain, name);
      }
    }
    a.tempo = keep;
  }

  // Not bars but one long pull: a pulse that hurries, strings that grow, steps that climb, silence just before `to`.
  function suspense(from, to, { key = 'D', gain = 1 } = {}) {
    if (!(to > from)) throw new Error(`The mood "suspense" needs an end after its start (${from} to ${to}).`);
    const span = to - from, tonic = lift(parse(key.replace(/m$/, ''))[0], 34), stop = to - Math.min(.08, span * .04);
    Object.assign(a, { key: key.replace(/m$/, ''), minor: true });
    const band = bandNow(), climb = Math.min(1.6, span * .45), steps = Math.max(5, Math.round(climb / .1));
    let gap = Math.min(.62, span / 5), beat = 0;
    for (let t = from; t < stop - .05; t += gap, gap = Math.max(.13, gap * (1 - .32 / Math.max(3, span)))) {
      const near = (t - from) / span;
      band.low(t, tonic + (beat++ % 2), Math.min(.4, gap), (.55 + .5 * near) * gain);
      if (a.band === 'toy' && near > .3) a.reed(t, tonic + 12 + (beat + 1) % 2, gap * .6, .5 * near * gain);
    }
    // three layers join one by one, each a step tenser
    [[0, [12, 19]], [.33, [24, 25]], [.66, [30, 31]]].forEach(([when, up], i) => {
      const t = from + when * span, d = stop - t;
      for (const n of up) {
        const tone = bowed(tonic + n, Math.max(.2, d - .1));
        const x = fill(d, (s, j) => (tone[j] || 0) * (.35 + .65 * (when + (1 - when) * s / d)) * clamp((d - s) / .04));
        put(music, t, x, .31 * gain * (1 - .12 * i), i % 2 ? .3 : -.3, .3);
      }
    });
    for (let i = 0; i < steps; i++) {
      const t = stop - climb + climb * i / steps, n = tonic + 24 + i - Math.max(0, steps - 12), g = (.45 + .75 * i / steps) * gain;
      if (a.band === 'toy') a.pluck(t, n, .13, g, .1);
      else if (a.band === 'soft') a.piano(t, n, .16, .8 * g, .1);
      else { a.clarinet(t, n, climb / steps * .8, .55 * g, -.1); a.tap(t, .5 * g); }
    }
  }

  a.sheet = {};
  for (const name of Object.keys(MOODS)) a.sheet[name] = (from, to, options) => play(name, from, to, options);
  a.sheet.suspense = suspense;

  // ---- the mix: music ducks under effects, a gentle room, then loudness and a soft limit
  function done() {
    const step = .02 * sr | 0, ducked = new Float32Array(Math.ceil(size / step) + 1).fill(1);
    let held = 0;
    for (let k = 0; k * step < size; k++) {
      let peak = 0;
      for (let i = k * step, end = Math.min(size, i + step); i < end; i++) peak = Math.max(peak, Math.abs(effects[0][i]), Math.abs(effects[1][i]));
      held = Math.max(peak, held * .93);
      ducked[k] = 1 / (1 + .9 * held);
    }
    ducked[ducked.length - 1] = ducked[ducked.length - 2];
    const ride = new Float32Array(size).fill(1);
    for (const [from, to, level] of rides) {
      const edge = .04;
      for (let i = Math.max(0, (from - edge) * sr | 0), end = Math.min(size, (to + edge) * sr); i < end; i++) {
        const t = i / sr;
        ride[i] *= 1 + (level - 1) * Math.min(clamp((t - from + edge) / edge), clamp((to + edge - t) / edge));
      }
    }
    const out = stereo(), send = stereo();
    for (const c of [0, 1]) {
      for (let i = 0; i < size; i++) {
        const k = i / step | 0, duck = ride[i] * (ducked[k] + (ducked[k + 1] - ducked[k]) * (i / step - k));
        const m = .95 * duck * music[c][i], x = .75 * effects[c][i];
        out[c][i] = m + x;
        send[c][i] = .16 * m + .1 * x;
        hall[c][i] *= duck;
      }
    }
    const ir = (d, fade, bass, treble, level) => [0, 1].map(() => {
      const x = shape(white(d), t => Math.exp(-t * fade));
      if (bass) high(x, bass, 1);
      low(x, treble, bass ? 1 : 2);
      const now = level === 1 ? 1 / Math.sqrt(x.reduce((sum, v) => sum + v * v, 0)) : level;
      return x.map(v => v * now);
    });
    convolve(send, ir(.7, 8, 0, 4200, 6 / Math.sqrt(.7 * sr)), out);
    if (hallUsed) convolve(hall, ir(1.7, 2.94, 200, 4200, 1), out);
    out.forEach(x => high(x, 28, 1));
    master(out, sr);
    const fade = Math.min(size, .35 * sr | 0);
    for (const x of out) for (let i = 0; i < fade; i++) x[size - 1 - i] *= i / fade;
    return { left: out[0], right: out[1] };
  }

  return a;
}

// ---- loudness
const LOUD = -14; // LUFS
const TOP = .78; // the highest sample, a little under -2 dBFS, because AAC adds a little back

const soft = x => x >= 3 ? 1 : x <= -3 ? -1 : x * (27 + x * x) / (27 + 9 * x * x); // close to tanh

// Pushes the mix into a soft limit until it is as loud as wanted, within reason.
function master(out, sr) {
  let peak = 0;
  for (const x of out) for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (!peak) return;
  const gainAt = drive => TOP / soft(drive);
  const loudAt = drive => loudness(out, sr, v => soft(v * drive / peak) * gainAt(drive));
  let lo = .3, hi = 3.5, drive = 2.1;
  for (let i = 0; i < 5; i++) {
    if (loudAt(drive) > LOUD) hi = drive; else lo = drive;
    drive = Math.sqrt(lo * hi);
  }
  const trim = Math.min(1, 10 ** ((LOUD - loudAt(drive)) / 20)), gain = gainAt(drive) * trim, push = drive / peak;
  for (const x of out) for (let i = 0; i < x.length; i++) x[i] = soft(x[i] * push) * gain;
}

// Loudness in LUFS as in EBU R128, of what `f` makes of each sample.
function loudness(channels, sr, f) {
  const k1 = Math.tan(Math.PI * 1681.974450955533 / sr), q1 = .7071752369554196, vh = 10 ** (3.999843853973347 / 20), vb = vh ** .4996667741545416;
  const n1 = 1 + k1 / q1 + k1 * k1, k2 = Math.tan(Math.PI * 38.13547087602444 / sr), q2 = .5003270373238773, n2 = 1 + k2 / q2 + k2 * k2;
  const b0 = (vh + vb * k1 / q1 + k1 * k1) / n1, b1 = 2 * (k1 * k1 - vh) / n1, b2 = (vh - vb * k1 / q1 + k1 * k1) / n1;
  const a1 = 2 * (k1 * k1 - 1) / n1, a2 = (1 - k1 / q1 + k1 * k1) / n1, c1 = 2 * (k2 * k2 - 1) / n2, c2 = (1 - k2 / q2 + k2 * k2) / n2;
  const step = sr / 10 | 0, power = new Float64Array(Math.max(4, channels[0].length / step | 0));
  for (const x of channels) {
    let z1 = 0, z2 = 0, y1 = 0, y2 = 0;
    for (let k = 0, i = 0; k < power.length; k++) {
      let sum = 0;
      for (const end = Math.min(x.length, i + step); i < end; i++) {
        const v = f(x[i]), s = b0 * v + z1, y = s + y1;
        z1 = b1 * v - a1 * s + z2;
        z2 = b2 * v - a2 * s;
        y1 = -2 * s - c1 * y + y2;
        y2 = s - c2 * y;
        sum += y * y;
      }
      power[k] += sum / step;
    }
  }
  const blocks = [];
  for (let k = 0; k + 4 <= power.length; k++) blocks.push((power[k] + power[k + 1] + power[k + 2] + power[k + 3]) / 4);
  const mean = list => list.reduce((sum, v) => sum + v, 0) / (list.length || 1), db = v => -.691 + 10 * Math.log10(v + 1e-12);
  const heard = blocks.filter(v => db(v) > -70), gate = db(mean(heard)) - 10;
  return db(mean(heard.filter(v => db(v) > gate)));
}

// ---- reverb: adds `input` convolved with a room's response to `out`, left and right at once
function convolve(input, room, out) {
  const n = 1 << Math.ceil(Math.log2(room[0].length * 3)), block = n - room[0].length, turn = fft(n), size = input[0].length;
  const hr = new Float64Array(n), hi = new Float64Array(n), re = new Float64Array(n), im = new Float64Array(n);
  hr.set(room[0]);
  hi.set(room[1]);
  turn(hr, hi);
  for (let start = 0; start < size; start += block) {
    re.fill(0);
    im.fill(0);
    re.set(input[0].subarray(start, start + block));
    im.set(input[1].subarray(start, start + block));
    turn(re, im);
    // Left sits in the real part and right in the imaginary: take them apart, multiply, put them back.
    for (let k = 0; k <= n / 2; k++) {
      const m = (n - k) % n;
      const lr = (re[k] + re[m]) / 2, li = (im[k] - im[m]) / 2, rr = (im[k] + im[m]) / 2, ri = (re[m] - re[k]) / 2;
      const ar = (hr[k] + hr[m]) / 2, ai = (hi[k] - hi[m]) / 2, br = (hi[k] + hi[m]) / 2, bi = (hr[m] - hr[k]) / 2;
      const xr = lr * ar - li * ai, xi = lr * ai + li * ar, yr = rr * br - ri * bi, yi = rr * bi + ri * br;
      // conjugated, so that the same transform goes back
      re[k] = xr - yi; im[k] = -(xi + yr);
      re[m] = xr + yi; im[m] = -(yr - xi);
    }
    turn(re, im);
    for (let i = 0, end = Math.min(n, size - start); i < end; i++) {
      out[0][start + i] += re[i] / n;
      out[1][start + i] -= im[i] / n;
    }
  }
}

// A fast Fourier transform for n samples, a power of two, in place.
function fft(n) {
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), swap = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(TAU * i / n); sin[i] = -Math.sin(TAU * i / n); }
  for (let i = 0; i < n; i++) swap[i] = swap[i >> 1] >> 1 | (i & 1) << bits - 1;
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = swap[i];
      if (j <= i) continue;
      let v = re[i]; re[i] = re[j]; re[j] = v;
      v = im[i]; im[i] = im[j]; im[j] = v;
    }
    for (let half = 1, jump = n / 2; half < n; half *= 2, jump /= 2) butterflies(re, im, cos, sin, half, jump);
  };
}

function butterflies(re, im, cos, sin, half, jump) { // a function of its own: Bun runs it far faster like this
  const n = re.length;
  for (let i = 0; i < n; i += half * 2) {
    for (let p = i, q = i + half, k = 0; p < i + half; p++, q++, k += jump) {
      const c = cos[k], s = sin[k], xr = re[q] * c - im[q] * s, xi = re[q] * s + im[q] * c;
      re[q] = re[p] - xr; im[q] = im[p] - xi;
      re[p] += xr; im[p] += xi;
    }
  }
}

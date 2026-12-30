// Packs finished pictures and sound into an mp4: H.264 and AAC, ready to play from the first byte.
const u8 = (...p) => { const o = new Uint8Array(p.reduce((a, b) => a + b.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const n4 = (...v) => { const b = new DataView(new ArrayBuffer(v.length * 4)); v.forEach((x, i) => b.setUint32(i * 4, x)); return new Uint8Array(b.buffer); };
const n2 = (...v) => { const b = new DataView(new ArrayBuffer(v.length * 2)); v.forEach((x, i) => b.setUint16(i * 2, x)); return new Uint8Array(b.buffer); };
const by = (...v) => new Uint8Array(v), tx = s => new TextEncoder().encode(s);
const box = (name, ...p) => { const b = u8(...p); return u8(n4(b.length + 8), tx(name), b); }, full = (name, v, flags, ...p) => box(name, n4((v << 24) | flags), ...p);
const MATRIX = n4(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const runs = list => { const o = []; for (const d of list) { if (o.length && o.at(-1)[1] === d) o.at(-1)[0]++; else o.push([1, d]); } return n4(o.length, ...o.flat()); };

/** Bits a second for the picture. my-space.ai takes a film up to 50 MB, so a long one gets fewer, with room for sound and for an encoder that runs over. */
export const rateFor = seconds => Math.min(6e6, Math.round(44e6 * 8 / seconds));

/** video: { desc, chunks: [{ data, key }], fps, w, h }   audio: { desc, chunks: [{ data }], rate }. Gives the file in pieces. */
export function mp4(video, audio) {
  const scale = 90_000, frame = Math.round(scale / video.fps), length = video.chunks.length * frame, beats = audio.chunks.length * 1024;
  const ms = Math.round(Math.max(length / scale, beats / audio.rate) * 1000);
  const picture = box('avc1', by(0, 0, 0, 0, 0, 0), n2(1), new Uint8Array(16), n2(video.w, video.h), n4(0x480000, 0x480000, 0), n2(1), new Uint8Array(32), n2(24, 0xffff), box('avcC', video.desc), box('colr', tx('nclx'), n2(1, 1, 1), by(0)));
  const piece = (t, b) => u8(by(t, 0x80, 0x80, 0x80, b.length), b);
  const esds = full('esds', 0, 0, piece(3, u8(n2(1), by(0), piece(4, u8(by(0x40, 0x15, 0, 0, 0), n4(192_000, 192_000), piece(5, audio.desc))), piece(6, by(2)))));
  const sound = box('mp4a', by(0, 0, 0, 0, 0, 0), n2(1), n4(0, 0), n2(2, 16), n4(0), n4(audio.rate * 65536), esds);
  const track = (id, w, h, duration, unit, kind, header, entry, each, chunks, keys, offset) => box('trak',
    full('tkhd', 0, 3, n4(0, 0, id, 0, Math.round(duration / unit * 1000), 0, 0), n2(0, 0, w ? 0 : 0x100, 0), MATRIX, n4(w * 65536, h * 65536)),
    box('mdia', full('mdhd', 0, 0, n4(0, 0, unit, duration), n2(0x55c4, 0)), full('hdlr', 0, 0, n4(0), tx(kind), n4(0, 0, 0), tx('film\0')),
      box('minf', header, box('dinf', full('dref', 0, 0, n4(1), full('url ', 0, 1))), box('stbl',
        full('stsd', 0, 0, n4(1), entry), full('stts', 0, 0, runs(chunks.map(() => each))), ...(keys ? [full('stss', 0, 0, n4(keys.length, ...keys))] : []),
        full('stsc', 0, 0, n4(1, 1, chunks.length, 1)), full('stsz', 0, 0, n4(0, chunks.length, ...chunks.map(c => c.data.length))), full('stco', 0, 0, n4(1, offset))))));
  const size = list => list.reduce((a, c) => a + c.data.length, 0), vs = size(video.chunks), as = size(audio.chunks);
  const head = box('ftyp', tx('isom'), n4(512), tx('isomiso2avc1mp41'));
  const moov = o => box('moov', full('mvhd', 0, 0, n4(0, 0, 1000, ms, 0x10000), n2(0x100, 0), n4(0, 0), MATRIX, n4(0, 0, 0, 0, 0, 0, 3)),
    track(1, video.w, video.h, length, scale, 'vide', full('vmhd', 0, 1, n2(0, 0, 0, 0)), picture, frame, video.chunks, video.chunks.flatMap((c, i) => c.key ? [i + 1] : []), o),
    track(2, 0, 0, beats, audio.rate, 'soun', full('smhd', 0, 0, n4(0)), sound, 1024, audio.chunks, null, o + vs));
  return [head, moov(head.length + moov(0).length + 8), n4(vs + as + 8), tx('mdat'), ...video.chunks.map(c => c.data), ...audio.chunks.map(c => c.data)];
}

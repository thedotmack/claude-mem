export function quantizeInt8(v: Float32Array): { values: Int8Array; scale: number } {
  let max = 0;
  for (let i = 0; i < v.length; i++) {
    max = Math.max(max, Math.abs(v[i]));
  }
  const values = new Int8Array(v.length);
  const scale = max / 127;
  if (scale !== 0) {
    for (let i = 0; i < v.length; i++) values[i] = Math.round(v[i] / scale);
  }
  return { values, scale };
}

export function scoreQuantized(
  query: Float32Array,
  values: Int8Array,
  offset: number,
  dims: number,
  scale: number,
): number {
  // Independent accumulators let the CPU overlap the multiply-adds across a
  // vector. Keep double precision for the sum and score every dimension.
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  let i = 0;
  for (; i + 3 < dims; i += 4) {
    a += query[i] * values[offset + i];
    b += query[i + 1] * values[offset + i + 1];
    c += query[i + 2] * values[offset + i + 2];
    d += query[i + 3] * values[offset + i + 3];
  }
  let dot = a + b + c + d;
  for (; i < dims; i++) dot += query[i] * values[offset + i];
  return scale * dot;
}

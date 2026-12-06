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
  let dot = 0;
  for (let i = 0; i < dims; i++) dot += query[i] * values[offset + i];
  return scale * dot;
}

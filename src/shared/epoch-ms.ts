/**
 * JS-side twin of the SQL `asMs()` fragment (services/telemetry/common.ts).
 *
 * The epoch columns on the local database hold mixed units historically: a few
 * hundred legacy rows were written in seconds, everything since in
 * milliseconds. Every SQL reader that does date math on those columns
 * normalizes with `asMs`; the JS-side readers do the same here, so a value read
 * straight from such a column is normalized before it reaches `new Date`, an
 * ordering comparison or an aggregate. 10^12 ms ≈ 2001 and 10^12 s ≈ year
 * 33658, so no plausible value is ambiguous.
 */
export function epochMs(value: number): number {
  return value < 1_000_000_000_000 ? value * 1000 : value;
}

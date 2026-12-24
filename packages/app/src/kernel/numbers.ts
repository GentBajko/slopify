// Seconds to the millisecond, the precision timings are kept at.
export function toMillis(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

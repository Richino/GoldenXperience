import type { MCCandle } from "./types";

/** Pure numeric helpers. All series functions return arrays aligned to the input. */

export const clamp = (value: number, lo = -1, hi = 1) => (Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : 0);

/** Smooth -1..1 squash; `scale` is the input that maps to ~0.76. */
export const squash = (value: number, scale = 1) => (Number.isFinite(value) && scale > 0 ? Math.tanh(value / scale) : 0);

export const sign = (value: number) => (value > 0 ? 1 : value < 0 ? -1 : 0);

export function mean(values: number[]): number {
  if (!values.length) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function ema(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  if (values.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i]!;
  let prev = seed / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function trueRange(candles: MCCandle[], i: number): number {
  const c = candles[i]!;
  const prev = i > 0 ? candles[i - 1]!.close : c.close;
  return Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev));
}

/** Wilder ATR. NaN until `period` bars exist. */
export function atr(candles: MCCandle[], period: number): number[] {
  const out = new Array<number>(candles.length).fill(Number.NaN);
  if (candles.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += trueRange(candles, i);
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < candles.length; i += 1) {
    prev = (prev * (period - 1) + trueRange(candles, i)) / period;
    out[i] = prev;
  }
  return out;
}

/** Wilder ADX with +DI / -DI. */
export function adx(candles: MCCandle[], period: number): { adx: number[]; plusDi: number[]; minusDi: number[] } {
  const n = candles.length;
  const adxOut = new Array<number>(n).fill(Number.NaN);
  const pOut = new Array<number>(n).fill(Number.NaN);
  const mOut = new Array<number>(n).fill(Number.NaN);
  if (n < period * 2 + 1) return { adx: adxOut, plusDi: pOut, minusDi: mOut };
  let trS = 0;
  let pS = 0;
  let mS = 0;
  const dx: number[] = [];
  for (let i = 1; i < n; i += 1) {
    const up = candles[i]!.high - candles[i - 1]!.high;
    const down = candles[i - 1]!.low - candles[i]!.low;
    const pdm = up > down && up > 0 ? up : 0;
    const mdm = down > up && down > 0 ? down : 0;
    const tr = trueRange(candles, i);
    if (i <= period) {
      trS += tr;
      pS += pdm;
      mS += mdm;
      if (i < period) continue;
    } else {
      trS = trS - trS / period + tr;
      pS = pS - pS / period + pdm;
      mS = mS - mS / period + mdm;
    }
    const pdi = trS > 0 ? (100 * pS) / trS : 0;
    const mdi = trS > 0 ? (100 * mS) / trS : 0;
    pOut[i] = pdi;
    mOut[i] = mdi;
    dx.push(pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0);
    if (dx.length === period) adxOut[i] = mean(dx);
    else if (dx.length > period) adxOut[i] = (adxOut[i - 1]! * (period - 1) + dx.at(-1)!) / period;
  }
  return { adx: adxOut, plusDi: pOut, minusDi: mOut };
}

/** Last finite value at or before index `i`. */
export function lastFinite(values: number[], i = values.length - 1): number {
  for (let k = i; k >= 0; k -= 1) if (Number.isFinite(values[k])) return values[k]!;
  return Number.NaN;
}

/** Largest index whose value <= target in an ascending array, or -1. */
export function upperIndex(sorted: ArrayLike<number>, target: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! <= target) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

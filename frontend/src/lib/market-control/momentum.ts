import { clamp, ema, mean, squash } from "./math";
import type { MCCandle, MomentumResult } from "./types";

/**
 * Directional momentum, ATR-normalised so EUR/USD M15 and USD/JPY D1 land on
 * the same scale. A move of k bars is compared with ATR * sqrt(k), the typical
 * size of a k-bar random walk, so 1.0 means "about one random-walk sigma".
 */
export function analyzeMomentum(
  candles: MCCandle[],
  atrValue: number,
  opts: { lookbacks: number[]; emaPeriod: number; slopeBars: number; consistencyBars: number },
): MomentumResult {
  const n = candles.length;
  const close = candles[n - 1]!.close;
  const roc: Record<string, number> = {};
  const rocValues: number[] = [];
  for (const k of opts.lookbacks) {
    if (n <= k || !(atrValue > 0)) continue;
    const v = squash((close - candles[n - 1 - k]!.close) / (atrValue * Math.sqrt(k)), 1.5);
    roc[String(k)] = v;
    rocValues.push(v);
  }
  const rocScore = mean(rocValues);

  const closes = candles.map((c) => c.close);
  const e = ema(closes, opts.emaPeriod);
  const now = e[n - 1]!;
  const then = e[n - 1 - opts.slopeBars];
  const emaSlope = Number.isFinite(now) && then !== undefined && Number.isFinite(then) && atrValue > 0 ? squash((now - then) / (atrValue * opts.slopeBars) / 0.15, 1) : 0;

  const window = candles.slice(-opts.consistencyBars);
  const candleConsistency = window.length ? mean(window.map((c) => (c.close > c.open ? 1 : c.close < c.open ? -1 : 0))) : 0;

  // Acceleration: the short-lookback reading against the long one, signed in
  // the direction of the overall reading. > 0 = the move is gaining pace.
  const shortK = opts.lookbacks[0]!;
  const longK = opts.lookbacks.at(-1)!;
  const shortV = roc[String(shortK)] ?? 0;
  const longV = roc[String(longK)] ?? 0;
  const dir = rocScore >= 0 ? 1 : -1;
  const acceleration = (shortV - longV) * dir;
  const state = Math.abs(rocScore) < 0.1 ? "flat" : acceleration > 0.1 ? "strengthening" : acceleration < -0.1 ? "weakening" : "flat";

  const score = clamp(0.45 * rocScore + 0.3 * emaSlope + 0.25 * candleConsistency);
  return {
    score,
    roc,
    emaSlope,
    candleConsistency,
    acceleration,
    state,
    parts: { roc: rocScore, emaSlope, candleConsistency, acceleration },
  };
}

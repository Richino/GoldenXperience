import { clamp, mean, squash } from "./math";
import type { MCCandle, PressureResult } from "./types";

/**
 * ESTIMATED buying/selling pressure from candle shape. Forex has no central
 * tape: this is how price behaved, not how many buyers or sellers traded.
 * OANDA tick volume (price-update count) only re-weights bars when present.
 */
export function analyzePressure(candles: MCCandle[], atrValue: number, bars: number): PressureResult {
  const window = candles.slice(-bars);
  const vols = window.map((c) => c.volume);
  const avgVol = mean(vols);
  const volumeWeighted = avgVol > 0 && vols.every((v) => v >= 0);
  const w = window.map((c) => (volumeWeighted ? Math.min(3, c.volume / avgVol) : 1));
  const wSum = w.reduce((a, b) => a + b, 0) || 1;

  let bodySum = 0;
  let rangeSum = 0;
  let closeLoc = 0;
  let wick = 0;
  window.forEach((c, i) => {
    const range = c.high - c.low;
    if (range <= 0) return;
    const wi = w[i]!;
    bodySum += (c.close - c.open) * wi;
    rangeSum += range * wi;
    closeLoc += (((c.close - c.low) / range) * 2 - 1) * wi;
    const upper = c.high - Math.max(c.open, c.close);
    const lower = Math.min(c.open, c.close) - c.low;
    wick += ((lower - upper) / range) * wi;
  });
  const bodyPressure = rangeSum > 0 ? clamp((bodySum / rangeSum) * 2) : 0;
  const closeLocation = clamp(closeLoc / wSum);
  const wickRejection = clamp((wick / wSum) * 2);

  let run = 0;
  for (let i = window.length - 1; i >= 0; i -= 1) {
    const d = Math.sign(window[i]!.close - window[i]!.open);
    if (d === 0) break;
    if (run === 0 || Math.sign(run) === d) run += d;
    else break;
  }
  const consecutive = squash(run, 3);

  const first = window[0];
  const last = window.at(-1);
  const displacement = first && last && atrValue > 0 ? squash((last.close - first.open) / (atrValue * Math.sqrt(window.length)), 1.5) : 0;

  const score = clamp(0.3 * bodyPressure + 0.25 * closeLocation + 0.15 * wickRejection + 0.1 * consecutive + 0.2 * displacement);
  return {
    score,
    bodyPressure,
    closeLocation,
    wickRejection,
    consecutive,
    displacement,
    volumeWeighted,
    parts: { bodyPressure, closeLocation, wickRejection, consecutive, displacement },
  };
}

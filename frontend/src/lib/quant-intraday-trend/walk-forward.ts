import type { Period } from "./backtest-engine";
import { DAY } from "./types";

export const EMBARGO = 7 * DAY;
export function chronological(from: number, to: number) {
  const at = (p: number) => Math.floor((from + (to - from) * p) / DAY) * DAY;
  const a = at(0.6), b = at(0.8);
  return { development: { from, to: a }, validation: { from: a + EMBARGO, to: b }, final: { from: b + EMBARGO, to } };
}

export function walkForward(development: Period, validation: Period) {
  const span = validation.to - development.from;
  return [0.4, 0.55, 0.7, 0.85].map(fraction => {
    const cut = Math.floor((development.from + fraction * span) / DAY) * DAY;
    return {
      train: { from: development.from, to: cut },
      test: { from: Math.max(cut + EMBARGO, cut >= development.to ? validation.from : -Infinity),
        to: Math.min(cut + Math.floor(0.15 * span / DAY) * DAY, cut < development.to ? development.to : validation.to) },
    };
  }).filter(fold => fold.test.from < fold.test.to);
}

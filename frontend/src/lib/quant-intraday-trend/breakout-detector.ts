import type { Bar } from "./types";
export function breakoutLevels(bars: readonly Bar[], i: number, depth: number) {
  let high = -Infinity, low = Infinity;
  if (i < depth) return { high: NaN, low: NaN };
  for (let j = i - depth; j < i; j++) {
    high = Math.max(high, bars[j].mid.high);
    low = Math.min(low, bars[j].mid.low);
  }
  return { high, low };
}

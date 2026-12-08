import { breakoutLevels } from "./breakout-detector";
import type { Bar, Direction, Exit, StrategyConfig } from "./types";

export function usesProtectiveStop(exit: Exit) {
  return exit.kind !== "session-close-no-stop" && exit.kind !== "swing-close";
}

export function stopDistance(bars: readonly Bar[], i: number, direction: Direction, config: StrategyConfig) {
  if (i < config.rangeLength) return { range: NaN, distance: NaN };
  let sum = 0;
  for (let j = i - config.rangeLength + 1; j <= i; j++) {
    const { high, low } = bars[j].mid;
    const previous = bars[j - 1].mid.close;
    sum += config.stop === "atr" ? Math.max(high - low, high - previous, previous - low) : high - low;
  }
  const range = sum / config.rangeLength;
  if (config.stop === "swing") {
    const { high, low } = breakoutLevels(bars, i + 1, config.rangeLength);
    const close = bars[i].mid.close;
    return { range, distance: Math.max(range, direction === 1 ? close - low : high - close) * config.stopMultiplier };
  }
  return { range, distance: range * config.stopMultiplier };
}

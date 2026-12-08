import type { Trial } from "./parameter-search";
import type { StrategyConfig } from "./types";

export function exitTrials(base: StrategyConfig): Trial[] {
  const trials: Trial[] = [
    { name: "Fixed stop / session close", config: base },
    { name: "Reference trailing 3.5", config: { ...base, exit: { kind: "trailing", multiplier: 3.5 } } },
    { name: "Opposing structure", config: { ...base, exit: { kind: "structure" } } },
    ...[1, 1.5, 2, 3, 4].map(multiple => ({ name: "Target " + multiple + "R", config: {
      ...base, exit: { kind: "target" as const, multiple },
    } })),
    ...[4, 12, 24, 48, 72].map(hours => ({ name: "Hold " + hours + " hours", config: {
      ...base, exit: { kind: "timed" as const, hours },
    } })),
    { name: "Hold five trading days", config: { ...base, exit: { kind: "trading-days", days: 5 } } },
  ];
  return trials;
}

export function benchmarks(base: StrategyConfig): Trial[] {
  return (["breakout", "ema-crossover", "previous-period", "market-control", "cash"] as const).map(benchmark => ({
    name: benchmark, config: { ...base, benchmark },
  }));
}

import type { ExecutionInput } from "./execution-simulator";
import { execute } from "./execution-simulator";
import { stopDistance } from "./exit-engine";
import { quantile, seeded } from "./statistical-validation";
import type { Signal, StrategyConfig, Trade } from "./types";

export function randomizedDirections(input: ExecutionInput, signals: Signal[], trades: Trade[], config: StrategyConfig, to: number, seed: number) {
  const byTime = new Map(signals.map(s => [s.time, s]));
  const pairs = trades.flatMap(trade => {
    const signal = byTime.get(trade.entry);
    if (!signal) return [];
    const opposite = trade.direction === 1 ? -1 : 1;
    const distance = stopDistance(input.bars, signal.bar, opposite, config).distance;
    const other = execute(input, { ...signal, stopDistance: distance }, config, config.initialEquity, to, opposite);
    return other ? [{ actual: trade.netR, other: other.netR }] : [];
  });
  if (pairs.length === 0) return null;
  const actual = pairs.reduce((sum, x) => sum + x.actual, 0);
  const rng = seeded(seed), runs = 1000;
  const distribution = Array.from({ length: runs }, () =>
    pairs.reduce((sum, trade) => sum + (rng() < 0.5 ? trade.actual : trade.other), 0));
  const outperformed = distribution.filter(x => x > actual).length;
  const asGood = distribution.filter(x => x >= actual).length;
  return { actual, matched: pairs.length, dropped: trades.length - pairs.length, runs, seed, median: quantile(distribution, 0.5),
    p95: quantile(distribution, 0.95), best: Math.max(...distribution), outperformed: outperformed / runs,
    pValue: (1 + asGood) / (runs + 1), distribution };
}

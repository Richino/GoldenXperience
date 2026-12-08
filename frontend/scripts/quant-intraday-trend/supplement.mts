import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { FX_BASELINE } from "../../src/lib/quant-intraday-trend/configuration";
import { replay } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { financingTimes } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";
import { compact, performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { scan, buildCalendar } from "../../src/lib/quant-intraday-trend/signal-engine";
import { bootstrap } from "../../src/lib/quant-intraday-trend/statistical-validation";
import type { Period } from "../../src/lib/quant-intraday-trend/backtest-engine";
import type { Signal, StrategyConfig } from "../../src/lib/quant-intraday-trend/types";

const root = resolve(process.argv[3] ?? "research-output/qite");
const { dataset, periods, seed } = JSON.parse(readFileSync(resolve(root, "final.json"), "utf8")) as {
  dataset: string; periods: { validation: Period; final: Period }; seed: number;
};
const { candles, coverage } = loadOandaCache(resolve(process.argv[2] ?? "research-output/qite/oanda-eurusd-m1"));
if (coverage.dataset !== dataset) throw new Error("Dataset differs from the frozen run.");
const bars = aggregate(candles, 5), calendar = buildCalendar(bars, false);
const input = { bars, candles, financingTimes: financingTimes(candles) };
const baseline = scan({ bars, calendar }, FX_BASELINE).signals;
const breakout: StrategyConfig = { ...FX_BASELINE, benchmark: "breakout" };
const breakoutSignals = scan({ bars, calendar }, breakout).signals;
function run(config: StrategyConfig, period: Period, signals: Signal[], includeConfidence = true) {
  const result = replay(input, signals, config, period);
  return { ...compact(performance(result.trades, period, result.eligible, config.initialEquity)),
    confidence: includeConfidence ? bootstrap(result.trades, period.from, period.to, seed) : null };
}

const costScales = [0, 0.005, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.075, 0.1, 0.15, 0.25, 0.5, 1, 2, 4];
const grid = costScales.map(costScale => {
  const metrics = run({ ...FX_BASELINE, costScale }, periods.final, baseline, false);
  return { costScale, trades: metrics.trades, netR: metrics.netR, expectancy: metrics.expectancy };
});
const lastProfitable = grid.findLast(x => x.netR > 0);
const comparisons = [
  { name: "Fixed baseline", metrics: run(FX_BASELINE, periods.validation, baseline) },
  { name: "Simple breakout · opposing break exit", metrics: run({ ...breakout, exit: { kind: "structure" } }, periods.validation, breakoutSignals) },
  { name: "Breakout · fixed stop and session close", metrics: run(breakout, periods.validation, breakoutSignals) },
];
writeFileSync(resolve(root, "supplement.json"), JSON.stringify({
  at: new Date().toISOString(), dataset, seed, purpose: "Additional fixed-rule diagnostics. No strategy parameters selected.",
  grid, lastProfitable, comparisons,
}, null, 2) + "\n");
console.log(JSON.stringify({ lastProfitable, comparisons: comparisons.map(({ name, metrics }) => [name, metrics.expectancy]) }));

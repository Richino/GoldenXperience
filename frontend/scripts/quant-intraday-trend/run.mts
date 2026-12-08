import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";
import { buildCalendar, scan } from "../../src/lib/quant-intraday-trend/signal-engine";
import { financingTimes } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { FX_BASELINE } from "../../src/lib/quant-intraday-trend/configuration";
import { replay } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { chronological } from "../../src/lib/quant-intraday-trend/walk-forward";
import { MINUTE } from "../../src/lib/quant-intraday-trend/types";

const [mode, input, output] = process.argv.slice(2);
if (!["baseline", "develop", "final"].includes(mode)) throw new Error("Choose baseline, develop or final.");
const root = resolve(output ?? "research-output/qite");
mkdirSync(root, { recursive: true });
if (mode === "baseline" && existsSync(resolve(root, "freeze.json"))) {
  throw new Error("Use a fresh output directory to preserve the recorded freeze.");
}
const { candles, coverage } = loadOandaCache(resolve(input ?? "research-output/qite/oanda-eurusd-m1"));
if (coverage.years < 3) throw new Error("The primary analysis requires at least three years of history.");
const periods = chronological(candles[0].time, candles.at(-1)!.time + MINUTE);
const bars = aggregate(candles, 5);
const calendar = buildCalendar(bars, false);
const execution = { candles, bars, financingTimes: financingTimes(candles) };
const baseline = scan({ bars, calendar }, FX_BASELINE).signals;
const run = replay(execution, baseline, FX_BASELINE, periods.development);
const baselineMetrics = performance(run.trades, periods.development, run.eligible, FX_BASELINE.initialEquity);
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const write = (file: string, value: unknown) => writeFileSync(resolve(root, file), JSON.stringify(value, null, 2) + "\n");
write("coverage.json", { ...coverage, m5Complete: bars.length });
console.log(JSON.stringify({ mode, coverage: { rows: coverage.rows, first: coverage.first, last: coverage.last },
  baseline: { trades: baselineMetrics.trades, expectancy: baselineMetrics.expectancy, profitFactor: baselineMetrics.profitFactor } }));
if (mode === "baseline") {
  write("baseline.json", { dataset: coverage.dataset, at: new Date().toISOString(), configuration: FX_BASELINE,
    configurationHash: sha(FX_BASELINE), period: periods.development, metrics: baselineMetrics });
} else {
  const { research } = await import("./research.mts");
  await research({ mode, root, coverage, periods, execution, calendar, sha, write,
    read: (file: string): unknown => JSON.parse(readFileSync(resolve(root, file), "utf8")) });
}

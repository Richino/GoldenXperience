import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { replay } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { REFERENCE } from "../../src/lib/quant-intraday-trend/configuration";
import { financingTimes } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { loadMbaCache } from "../../src/lib/quant-intraday-trend/market-data";
import { performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { scan } from "../../src/lib/quant-intraday-trend/signal-engine";
import { MINUTE, type StrategyConfig } from "../../src/lib/quant-intraday-trend/types";

const [folder, configurationFile, output] = process.argv.slice(2);
if (!folder || !configurationFile || !output) throw new Error("Provide an MBA M1 cache directory, venue configuration JSON, and report JSON path.");
const { instrument, source, strategy } = JSON.parse(readFileSync(configurationFile, "utf8")) as {
  instrument?: string; source?: string; strategy?: Partial<StrategyConfig>;
};
if (!instrument || !source || !strategy) throw new Error("Provide the actual instrument, market-data source, and strategy assumptions.");
for (const key of ["pipSize", "contractSize", "quoteToAccount", "minUnits", "unitStep", "marginRate", "maxSpreadPips"] as const) {
  const value = strategy[key];
  if (!Number.isFinite(value) || value! <= 0) throw new Error("Provide a positive " + key + " for this venue.");
}
const config = { ...REFERENCE, ...strategy, variant: "R" as const, barMinutes: 5 as const, rolloverPips: 0 };
for (const length of [config.maPeriod, config.breakout, config.efficiencyLength, config.noiseSessions, config.rangeLength]) {
  if (!Number.isSafeInteger(length) || length < 1) throw new Error("Lookbacks must be positive integers.");
}
if (!["EMA", "SMA"].includes(config.ma) || !["range", "atr", "swing"].includes(config.stop) ||
    !Number.isFinite(config.efficiencyThreshold) || config.efficiencyThreshold < 0 || config.efficiencyThreshold >= 1 ||
    (config.noisePercentile !== null && !(config.noisePercentile > 0 && config.noisePercentile <= 1)) ||
    ![config.noiseMultiplier, config.stopMultiplier, config.volatilityLimit, config.riskFraction, config.initialEquity]
      .every(value => Number.isFinite(value) && value > 0) ||
    ![config.costScale, config.commissionPipsPerSide, config.slippagePips]
      .every(value => Number.isFinite(value) && value >= 0)) {
  throw new Error("Check the strategy's moving average, range, efficiency, sizing and execution settings.");
}
if (config.exit.kind !== "trailing" || !(config.exit.multiplier > 0 && Number.isFinite(config.exit.multiplier))) {
  throw new Error("Use a positive trailing multiplier for the reference exit.");
}
if (config.alignment.length) throw new Error("The reference runner requires entry-timeframe signals.");
const { candles, coverage } = loadMbaCache(folder, instrument, source);
const bars = aggregate(candles, 5);
const { signals } = scan({ bars }, config);
const period = { from: candles[0].time, to: candles.at(-1)!.time + MINUTE };
const run = replay({ candles, bars, financingTimes: financingTimes(candles) }, signals, config, period);
const metrics = performance(run.trades, period, run.eligible, config.initialEquity);
writeFileSync(output, JSON.stringify({ at: new Date().toISOString(), variant: "R", interpretation: "Reference-inspired",
  coverage, config, period, metrics, configHash: createHash("sha256").update(JSON.stringify(config)).digest("hex") }, null, 2) + "\n");

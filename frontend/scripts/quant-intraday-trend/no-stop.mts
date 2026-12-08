import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { replay, type Period } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { FX_BASELINE } from "../../src/lib/quant-intraday-trend/configuration";
import { execute, financingTimes } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";
import { performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { scan } from "../../src/lib/quant-intraday-trend/signal-engine";
import { bootstrap } from "../../src/lib/quant-intraday-trend/statistical-validation";
import type { StrategyConfig } from "../../src/lib/quant-intraday-trend/types";

const root = resolve(process.argv[3] ?? "research-output/qite");
const original = JSON.parse(readFileSync(resolve(root, "final.json"), "utf8")) as {
  dataset: string; configurationHash: string; seed: number; at: string;
  periods: Record<"development" | "validation" | "final", Period>;
  metrics: { netR: number; trades: number };
};
const sha = (config: StrategyConfig) => createHash("sha256").update(JSON.stringify(config)).digest("hex");
if (sha(FX_BASELINE) !== original.configurationHash) throw new Error("The original baseline configuration has changed.");
const { candles, coverage } = loadOandaCache(resolve(process.argv[2] ?? "research-output/qite/oanda-eurusd-m1"));
if (coverage.dataset !== original.dataset) throw new Error("Dataset differs from the frozen run.");
const bars = aggregate(candles, FX_BASELINE.barMinutes);
const input = { bars, candles, financingTimes: financingTimes(candles) };
const { signals } = scan({ bars }, FX_BASELINE);
const signalAt = new Map(signals.map(s => [s.time, s]));
const noStop: StrategyConfig = { ...FX_BASELINE, exit: { kind: "session-close-no-stop" } };
const costs = [
  ["Zero cost", { costScale: 0 }], ["Observed spread only", { slippagePips: 0 }],
  ["Observed spread + modeled slippage", {}], ["Double costs", { costScale: 2 }],
] as const;
const confidence = (trades: ReturnType<typeof replay>["trades"], period: Period) =>
  bootstrap(trades, period.from, period.to, original.seed);

function run(config: StrategyConfig, period: Period) {
  const r = replay(input, signals, config, period);
  const metrics = performance(r.trades, period, r.eligible, config.initialEquity);
  return { trades: r.trades, metrics, confidence: confidence(r.trades, period),
    worstTradeR: r.trades.reduce((worst, t) => Math.min(worst, t.netR), 0),
    lossesBelowTwoR: r.trades.filter(t => t.netR < -2).length };
}

const results = Object.entries(original.periods).map(([name, period]) => {
  const stopped = run(FX_BASELINE, period);
  const sessionClose = run(noStop, period);
  const paired = stopped.trades.flatMap(trade => {
    const signal = signalAt.get(trade.entry);
    if (!signal) return [];
    const alternative = execute(input, signal, noStop, noStop.initialEquity, period.to);
    return alternative ? [{ ...alternative, netR: alternative.netR - trade.netR }] : [];
  });
  const improvement = paired.reduce((sum, t) => sum + t.netR, 0);
  const { trades: _stoppedTrades, ...stoppedResult } = stopped;
  const { trades: _sessionCloseTrades, ...sessionCloseResult } = sessionClose;
  return { name, period, stopped: stoppedResult, noStop: sessionCloseResult,
    paired: { trades: paired.length, trimmed: stopped.trades.length - paired.length, netChangeR: improvement,
      changePerTradeR: paired.length ? improvement / paired.length : null, confidence: confidence(paired, period) } };
});
const final = results.find(r => r.name === "final")!;
if (final.stopped.metrics.trades !== original.metrics.trades || final.stopped.metrics.netR !== original.metrics.netR) {
  throw new Error("The protective-stop comparison did not reproduce the frozen result.");
}

const stress = costs.map(([name, delta]) => {
  const { trades: _trades, ...result } = run({ ...noStop, ...delta }, original.periods.final);
  return { name, ...result };
});
const artifact = { at: new Date().toISOString(), dataset: coverage.dataset, baselineAt: original.at,
  configuration: noStop, configurationHash: sha(noStop), baselineConfigurationHash: original.configurationHash,
  status: "Exploratory follow-up on previously evaluated data", results, stress };
writeFileSync(resolve(root, "no-stop.json"), JSON.stringify(artifact, null, 2) + "\n");
const fmt = (n: number | null, digits = 3) => n === null ? "—" : n.toFixed(digits);
const lines = [
  "# QITE-FX without a stop-loss", "",
  "This exploratory replay uses the same EUR/USD data, candidate entry signals, execution assumptions and session-close exits as the frozen baseline. The prior final period had already been examined. The original stop distance provides a return and sizing reference. Losses can exceed that reference. Equity drawdown is measured on realized equity.",
  "", "## Portfolio comparison", "",
  "| Period | Stopped trades | Stopped R/trade | Session-close trades | Session-close R/trade | Session-close net R | Session-close profit factor | Session-close drawdown |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ...results.map(r => [r.name, r.stopped.metrics.trades, fmt(r.stopped.metrics.expectancy), r.noStop.metrics.trades,
    fmt(r.noStop.metrics.expectancy), fmt(r.noStop.metrics.netR, 1), fmt(r.noStop.metrics.profitFactor),
    fmt(r.noStop.metrics.maxDrawdownPct * 100, 1) + "%"].join(" | ")).map(row => "| " + row + " |"),
  "", "## Cost sensitivity on the previously evaluated final period", "",
  "| Cost scenario | Trades | R/trade | Net R | Profit factor |", "| --- | ---: | ---: | ---: | ---: |",
  ...stress.map(x => "| " + [x.name, x.metrics.trades, fmt(x.metrics.expectancy), fmt(x.metrics.netR, 1),
    fmt(x.metrics.profitFactor)].join(" | ") + " |"),
  "", "## Matched entries and risk", "",
  "Holding positions to session close blocks some later entries. The matched comparison uses the baseline entry times and allows those counterfactual trades to overlap. In the prior final period, the paired average change was " + fmt(final.paired.changePerTradeR) +
    "R over " + final.paired.trades + " entries. Its 95% weekly block-bootstrap interval was " + fmt(final.paired.confidence?.lower ?? null) +
    "R to " + fmt(final.paired.confidence?.upper ?? null) + "R.",
  "", "Session-close-only expectancy on the same period had a 95% weekly block-bootstrap interval of " +
    fmt(final.noStop.confidence?.lower ?? null) + "R to " + fmt(final.noStop.confidence?.upper ?? null) +
    "R. The worst realized trade was " + fmt(final.noStop.worstTradeR, 2) + "R. " + final.noStop.lossesBelowTwoR +
    " trades lost more than 2R. Maximum intratrade adverse excursion was " + fmt(final.noStop.metrics.maxMaeR, 2) + "R.",
  "", "Run with npm exec -- tsx scripts/quant-intraday-trend/no-stop.mts from frontend. The original freeze and verdict remain the record of the first test.", "",
];
writeFileSync(resolve(root, "NO-STOP.md"), lines.join("\n"));
console.log(JSON.stringify({ periods: results.map(r => ({ name: r.name, stopped: r.stopped.metrics.expectancy,
  trades: r.noStop.metrics.trades, expectancy: r.noStop.metrics.expectancy, netR: r.noStop.metrics.netR,
  profitFactor: r.noStop.metrics.profitFactor, drawdown: r.noStop.metrics.maxDrawdownPct,
  confidence: r.noStop.confidence, worstTradeR: r.noStop.worstTradeR, paired: r.paired })),
  costs: stress.map(r => [r.name, r.metrics.expectancy]) }));

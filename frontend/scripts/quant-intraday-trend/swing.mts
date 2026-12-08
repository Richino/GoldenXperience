import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { replay, type Period } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { FX_SWING } from "../../src/lib/quant-intraday-trend/configuration";
import { execute, financingTimes } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";
import { performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { scan } from "../../src/lib/quant-intraday-trend/signal-engine";
import { bootstrap } from "../../src/lib/quant-intraday-trend/statistical-validation";
import type { StrategyConfig } from "../../src/lib/quant-intraday-trend/types";

const root = resolve(process.argv[3] ?? "research-output/qite");
const original = JSON.parse(readFileSync(resolve(root, "final.json"), "utf8")) as {
  dataset: string; seed: number; periods: Record<"development" | "validation" | "final", Period>;
};
const { candles, coverage } = loadOandaCache(resolve(process.argv[2] ?? "research-output/qite/oanda-eurusd-m1"));
if (coverage.dataset !== original.dataset) throw new Error("Dataset differs from the original run.");
const bars = aggregate(candles, FX_SWING.barMinutes);
const input = { bars, candles, financingTimes: financingTimes(candles) };
const { signals } = scan({ bars }, FX_SWING);
const signalAt = new Map(signals.map(signal => [signal.time, signal]));
const sessionClose: StrategyConfig = { ...FX_SWING, exit: { kind: "session-close-no-stop" } };
const confidence = (trades: ReturnType<typeof replay>["trades"], period: Period) =>
  bootstrap(trades, period.from, period.to, original.seed);

function run(config: StrategyConfig, period: Period) {
  const result = replay(input, signals, config, period);
  return { trades: result.trades, summary: {
    metrics: performance(result.trades, period, result.eligible, config.initialEquity),
    confidence: confidence(result.trades, period),
    worstTradeR: result.trades.reduce((worst, t) => Math.min(worst, t.netR), 0),
    tradesBelowMinus2R: result.trades.filter(t => t.netR < -2).length,
  } };
}

const results = Object.entries(original.periods).map(([name, period]) => {
  const swing = run(FX_SWING, period);
  const control = run(sessionClose, period);
  const paired = swing.trades.flatMap(trade => {
    const signal = signalAt.get(trade.entry);
    if (!signal) return [];
    const alternative = execute(input, signal, sessionClose, sessionClose.initialEquity, period.to);
    return alternative ? [{ ...trade, netR: trade.netR - alternative.netR }] : [];
  });
  const change = paired.reduce((sum, t) => sum + t.netR, 0);
  return { name, period, swing: swing.summary, sessionClose: control.summary,
    paired: { trades: paired.length, changePerTradeR: paired.length ? change / paired.length : null,
      confidence: confidence(paired, period) } };
});
const scenarios = [
  ["Zero cost", { costScale: 0 }], ["Observed spread only", { slippagePips: 0, rolloverPips: 0 }],
  ["Observed spread + modeled slippage and financing", {}], ["Double costs", { costScale: 2 }],
] as const;
const stress = scenarios.map(([name, delta]) => ({ name, ...run({ ...FX_SWING, ...delta }, original.periods.final).summary }));
const final = results.find(row => row.name === "final")!;
const at = new Date().toISOString();
const configurationHash = createHash("sha256").update(JSON.stringify(FX_SWING)).digest("hex");
const status = "Exploratory replay on previously evaluated data";
writeFileSync(resolve(root, "swing.json"), JSON.stringify({
  at, dataset: coverage.dataset, configurationHash, config: FX_SWING, seed: original.seed, status, results, stress,
}, null, 2) + "\n");
const compact = ({ trades, expectancy, netR, profitFactor, maxDrawdownPct, averageHoldingMinutes }: typeof final.swing.metrics) => ({
  trades, expectancy, netR, profitFactor, maxDrawdownPct, averageHoldingMinutes,
});
const dashboard = {
  at, dataset: coverage.dataset, configurationHash, period: final.period, status,
  final: { ...final.swing, metrics: final.swing.metrics },
  results: results.map(row => ({ name: row.name, swing: compact(row.swing.metrics), sessionClose: compact(row.sessionClose.metrics) })),
  stress: stress.map(row => ({ name: row.name, metrics: compact(row.metrics) })),
  paired: final.paired,
};
writeFileSync("src/lib/quant-intraday-trend/swing-results.json", JSON.stringify(dashboard) + "\n");

const fmt = (n: number | null, digits = 3) => n === null ? "—" : n.toFixed(digits);
const lines = [
  "# QITE EUR/USD swing experiment", "",
  "This exploratory replay uses completed H1 signals and holds each entry until 16:55 New York time on the fifth subsequent weekday. Weekends are skipped. Holidays and missed quotes can push execution to the next available quote. Positions carry through overnight rollovers and have neither a protective stop nor a take-profit. The original two-range sizing formula is evaluated on H1 and provides a reference R, without capping losses.",
  "", "The replay keeps the EMA, breakout, efficiency and session-noise settings. Simulation uses observed OANDA M1 bid/ask, modeled 0.2 pip slippage per side and adverse overnight financing of 0.5 pip per rollover with a triple Wednesday scenario. Historical financing and broker margin liquidation are outside this model.",
  "", "## H1 portfolio comparison", "",
  "| Period | Swing trades | Swing net R | Swing R/trade | Swing profit factor | Swing drawdown | H1 session-close R/trade |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ...results.map(({ name, swing, sessionClose }) => {
    const m = swing.metrics;
    return "| " + [name, m.trades, fmt(m.netR, 1), fmt(m.expectancy), fmt(m.profitFactor),
      fmt(m.maxDrawdownPct * 100, 1) + "%", fmt(sessionClose.metrics.expectancy)].join(" | ") + " |";
  }),
  "", "## Cost stress on the previously evaluated final period", "",
  "| Scenario | Trades | Net R | R/trade |", "| --- | ---: | ---: | ---: |",
  ...stress.map(({ name, metrics: m }) => "| " + [name, m.trades, fmt(m.netR, 1), fmt(m.expectancy)].join(" | ") + " |"),
  "", "## Sample size and risk", "",
  "The previously evaluated final period produced " + final.swing.metrics.trades + " swing trades. Average calendar holding time was " +
    fmt(final.swing.metrics.averageHoldingMinutes / 1440, 2) + " days. The worst realized trade was " + fmt(final.swing.worstTradeR, 2) +
    "R. Maximum intratrade adverse excursion was " + fmt(final.swing.metrics.maxMaeR, 2) + "R.",
  "",
  final.swing.confidence ? "The 95% weekly block-bootstrap interval for swing expectancy was " +
    fmt(final.swing.confidence.lower) + "R to " + fmt(final.swing.confidence.upper) + "R per trade." :
    "The final sample did not meet the bootstrap minimum.",
  "", "Holding positions overnight blocks subsequent candidate entries. The matched comparison on " + final.paired.trades +
    " original swing entry times estimated a change of " + fmt(final.paired.changePerTradeR) + "R per trade versus the H1 session-close exit." +
    (final.paired.confidence ? " Its 95% weekly block-bootstrap interval was " + fmt(final.paired.confidence.lower) + "R to " +
      fmt(final.paired.confidence.upper) + "R." : ""),
  "", "Dataset SHA-256 " + coverage.dataset + ".", "Configuration SHA-256 " + configurationHash + ".",
  "", "Run npm exec -- tsx scripts/quant-intraday-trend/swing.mts from frontend. The dates were already used for intraday experiments, so the swing results are exploratory.", "",
];
writeFileSync(resolve(root, "SWING.md"), lines.join("\n"));
console.log(JSON.stringify({ results: dashboard.results, stress: dashboard.stress, finalRisk: {
  worstTradeR: final.swing.worstTradeR, confidence: final.swing.confidence, paired: final.paired,
} }));

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ResearchSnapshot, TrialRow } from "../../src/components/quant-lab/types";
import type { Period } from "../../src/lib/quant-intraday-trend/backtest-engine";
import type { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";
import type { randomizedDirections } from "../../src/lib/quant-intraday-trend/randomization-testing";
import type { winnerDependency } from "../../src/lib/quant-intraday-trend/statistical-validation";

const root = resolve(process.argv[2] ?? "research-output/qite");
const read = <T,>(file: string) => JSON.parse(readFileSync(resolve(root, file + ".json"), "utf8")) as T;
const f = read<{
  verdict: string; dataset: string; configurationHash: string; at: string; seed: number;
  freeze: { dataset: string; protocol: string; at: string; trialCount: number };
  periods: { final: Period }; coverage: ReturnType<typeof loadOandaCache>["coverage"];
  metrics: ResearchSnapshot["metrics"]; confidence: ResearchSnapshot["confidence"];
  randomized: ReturnType<typeof randomizedDirections>;
  comparisons: TrialRow[];
  costs: { fixedPathBreakEvenScale: number | null; rows: TrialRow[]; overnight: TrialRow[] };
  dsr: { probability: number } | null;
  winnerDependency: ReturnType<typeof winnerDependency>;
}>("final");
const d = read<{
  protocol: string; tuningTrialCount: number; trialCount: number; validation: ResearchSnapshot["metrics"];
  sensitivity: { name: string; development: NonNullable<TrialRow["metrics"]>; validation: NonNullable<TrialRow["metrics"]> }[];
  walkForward: { name: string; trainExpectancy: number | null; test: { expectancy: number | null; trades: number } }[];
  pbo: { probability: number; partitions: number } | null;
  ablations: TrialRow[]; exitComparison: TrialRow[]; sessions: TrialRow[]; stops: TrialRow[]; risk: TrialRow[];
}>("development");
const b = read<{ dataset: string; metrics: ResearchSnapshot["metrics"] }>("baseline");
if (f.freeze.dataset !== b.dataset || f.freeze.protocol !== d.protocol) throw new Error("The run artifacts do not belong to one freeze.");
interface CostPoint { costScale: number; trades: number; netR: number; expectancy: number | null }
const extra = existsSync(resolve(root, "supplement.json")) ? read<{
  dataset: string; grid: CostPoint[]; lastProfitable?: CostPoint; comparisons: TrialRow[];
}>("supplement") : null;
if (extra && extra.dataset !== f.dataset) throw new Error("The supplemental diagnostics use a different dataset.");
type StopReplay = { metrics: NonNullable<TrialRow["metrics"]> & { maxDrawdownPct: number };
  confidence: ResearchSnapshot["confidence"]; worstTradeR: number };
const noStop = existsSync(resolve(root, "no-stop.json")) ? read<{
  dataset: string; baselineConfigurationHash: string;
  results: { name: string; stopped: StopReplay; noStop: StopReplay }[];
}>("no-stop") : null;
if (noStop && (noStop.dataset !== f.dataset || noStop.baselineConfigurationHash !== f.configurationHash)) {
  throw new Error("The session-close-only experiment uses a different baseline.");
}
const noStopFinal = noStop?.results.find(x => x.name === "final");

const labeled: Record<string, string> = {
  breakout: "Breakout · fixed stop and session close", "ema-crossover": "EMA 20/50 crossover",
  "previous-period": "Previous eight-bar direction", "market-control": "Market Control · H4", cash: "Cash",
};
const row = ({ name, metrics }: TrialRow): TrialRow => ({
  name: labeled[name] ?? name,
  metrics: metrics ? { trades: metrics.trades, netR: metrics.netR, expectancy: metrics.expectancy, profitFactor: metrics.profitFactor } : null,
});
const result: ResearchSnapshot = {
  verdict: f.verdict, dataset: f.dataset, configurationHash: f.configurationHash, at: f.at, final: f.periods.final,
  coverage: { first: f.coverage.first, last: f.coverage.last, rows: f.coverage.rows },
  metrics: f.metrics, confidence: f.confidence, randomized: f.randomized,
  comparison: f.comparisons.map(row), costs: f.costs.rows.map(row), ablations: d.ablations.map(row),
  noStop: noStopFinal ? {
    comparisons: [
      row({ name: "Original protective stop", metrics: noStopFinal.stopped.metrics }),
      row({ name: "Session-close only", metrics: noStopFinal.noStop.metrics }),
    ],
    confidence: noStopFinal.noStop.confidence,
    worstTradeR: noStopFinal.noStop.worstTradeR,
    maxDrawdownPct: noStopFinal.noStop.metrics.maxDrawdownPct,
  } : undefined,
  validationBenchmarks: extra?.comparisons.map(row) ?? [],
  exits: d.exitComparison.map(row), validation: d.sensitivity.map(x => row({ name: x.name, metrics: x.validation })),
  sensitivity: d.sensitivity.map(x =>
    ({ name: x.name, development: x.development.expectancy, validation: x.validation.expectancy })),
};
writeFileSync("src/lib/quant-intraday-trend/results.json", JSON.stringify(result) + "\n");

const n = (value: number | null, digits = 3) => value == null ? "—" : value.toFixed(digits);
const formatRows = (rows: TrialRow[]) => rows.map(({ name, metrics }) => metrics ?
  "| " + name + " | " + metrics.trades + " | " + n(metrics.netR, 1) + " | " + n(metrics.expectancy) + " | " + n(metrics.profitFactor) + " |" :
  "| " + name + " | — | — | — | — |").join("\n");
const table = (rows: TrialRow[]) => [
  "", "| Strategy or scenario | Trades | Net R | R/trade | Profit factor |", "| --- | ---: | ---: | ---: | ---: |", formatRows(rows), "",
].join("\n");
const gap = f.coverage;
const folds = d.walkForward.map((x, i) =>
  "| " + (i + 1) + " | " + x.name + " | " + x.test.trades + " | " + n(x.trainExpectancy) + " | " + n(x.test.expectancy) + " |").join("\n");
const r = f.randomized, ci = f.confidence;
const supplementaryCost = extra?.lastProfitable;
const nextCost = extra?.grid.find(x => x.costScale > (supplementaryCost?.costScale ?? 0));
const interpretation = f.verdict === "FAIL" ? "The predetermined EUR/USD strategy did not demonstrate positive expectancy after realistic trading costs." :
  f.verdict === "PASS" ? "The predetermined EUR/USD strategy met the research thresholds on the frozen holdout." :
  "The evidence did not meet the thresholds for a conclusive verdict.";
const parts = [
  "# QITE-FX research results", "",
  "**" + f.verdict + "**. " + interpretation, "",
  "## Data and protocol", "",
  "- OANDA EUR/USD M1 midpoint, bid and ask. " + gap.rows.toLocaleString("en-US") + " complete candles across " + gap.windows + " cached windows.",
  "- Observed open timestamps " + gap.first + " through " + gap.last + ".",
  "- Calendar intervals with nine or more missing minutes numbered " + gap.gapsOfNineMinutesOrMore + ", including " + gap.subDayGapsOfNineMinutesOrMore + " shorter than a day. Holiday, weekend, broker maintenance and omitted low-activity bars may contribute. The coverage file lists the largest gaps.",
  "- " + d.tuningTrialCount + " sensitivity configurations and " + d.trialCount + " distinct declared configurations overall. No variant qualified on development and validation. The predetermined baseline was assessed on the frozen final holdout.",
  "- Dataset SHA-256 " + f.dataset + ".",
  "- Baseline configuration SHA-256 " + f.configurationHash + ".",
  "- Frozen " + f.freeze.at + ". Simulated " + f.at + ". Seed " + f.seed + ".", "",
  "## Main result",
  table([{ name: "Development", metrics: b.metrics }, { name: "Validation", metrics: d.validation }, { name: "Final holdout", metrics: f.metrics }]),
  ...(ci ? ["The holdout's 95% weekly block-bootstrap expectancy interval was " + n(ci.lower) + "R to " + n(ci.upper) + "R per trade."] : []),
  "Modeled realized-equity drawdown was " + n(f.metrics.maxDrawdownPct * 100, 1) + "% at 0.5% risk per trade subject to margin and minimum size.",
  "", "## Holdout transaction cost stress", table(result.costs),
  "Zero costs are a diagnostic.",
  ...(f.costs.fixedPathBreakEvenScale === null ? [] : ["On the actual baseline trade paths the break-even estimate was " + n(f.costs.fixedPathBreakEvenScale * 100, 1) + "% of the full attributed cost. Changing costs also changes stop triggers and which signals can be executed, so this linear estimate is conditional on the original fills and exits."]),
  ...(supplementaryCost && nextCost ? [
    "",
    "In the supplemental " + extra!.grid.length + "-point replay, " + n(supplementaryCost.costScale * 100, 1) +
      "% was the highest tested cost scale with positive expectancy (" + n(supplementaryCost.expectancy, 4) +
      "R). At " + n(nextCost.costScale * 100, 1) + "% of normal cost, expectancy was " + n(nextCost.expectancy, 4) +
      "R. This bounds the observed transition on the grid. Stop and target changes can make the cost response nonmonotonic.",
  ] : []),
  "", "### Overnight financing stress", table(f.costs.overnight.map(row)),
  "## Final holdout benchmarks", table(result.comparison),
  "The breakout benchmark uses the same fixed stop and session-close exit. Market Control uses its H4 decision times, buyer/seller control threshold 55 and risk suppression. It is replayed with the same M1-derived prices and execution policy. Tick-volume weighting is inactive because this cache does not retain tick volume. Cash has a zero total return and undefined per-trade expectancy.",
  ...(extra ? ["", "### Validation-only breakout benchmarks", table(extra.comparisons.map(row)),
    "The simple breakout exits at the first confirmed opposing breakout or its protective stop. The comparison was added as a validation-only diagnostic after the holdout was evaluated."] : []),
  "", "## Randomized direction", "",
  r ? r.runs + " paired simulations on " + r.matched + " matched final entry times. Actual " + n(r.actual, 1) + "R, random median " + n(r.median, 1) + "R, 95th percentile " + n(r.p95, 1) + "R, best " + n(r.best, 1) + "R. " +
    n(r.outperformed * 100, 1) + "% beat the actual direction. Upper-tail empirical p-value " + n(r.pValue) + ". This is a paired directional diagnostic with fixed times, including trades whose counterfactual exits overlap." :
    "The final sample did not have paired executable long and short entries.",
  "", "## Validation ablation", table(result.ablations),
  "The unrestricted setting permits off-session entry but still applies noise, spread and rollover filters. The resulting validation trades matched the session-restricted baseline.",
  "", "## Validation sessions", table(d.sessions.map(row)),
  "## Exit comparison", table(result.exits),
  "The portfolio replays share candidate signals and fixed initial risk. Different holding times change which later entries can be taken. The development artifact also includes a matched-entry diagnostic.",
  "", "## Stop and risk experiments", table(d.stops.map(row)), table(d.risk.map(row)),
  "## Parameter sensitivity", table(result.validation),
  "## Walk-forward", "",
  "| Fold | Best development setting | Test trades | Train R/trade | Test R/trade |",
  "| --- | --- | ---: | ---: | ---: |", folds, "",
  "CSCV estimated PBO " + n(d.pbo?.probability ?? null) + " across " + (d.pbo?.partitions ?? 0) + " partitions. This ranks configurations relative to each other. The best-ranked strategies can still lose consistently.",
  "Deflated Sharpe statistic on final daily returns " + (f.dsr?.probability == null ? "—" : f.dsr.probability.toExponential(2)) +
    " with " + f.freeze.trialCount + " declared trials. Serial dependence is handled separately by the weekly bootstrap.",
  "", "## Large-winner dependency", "",
  ...f.winnerDependency.trimmed.map(x => "- Remove top " + n(x.fraction * 100, 0) + "% of trades, net " + n(x.netR, 1) + "R."),
  ...f.winnerDependency.missed.map(x =>
    "- Miss " + n(x.fraction * 100, 0) + "% at random, median " + n(x.medianR, 1) + "R and fifth percentile " + n(x.fifthPercentileR, 1) + "R."),
  "", "## Reproduction and limitations", "",
  "See docs/quant-intraday-trend.md for assumptions and commands. Machine-readable artifacts are coverage.json, baseline.json, development.json, freeze.json, final.json, and supplement.json.",
  "The reference rules are implemented. The original research transcript and suitable Nasdaq futures M1 bid/ask records were unavailable, so QITE-R has no performance verdict.",
  "", ...(f.verdict === "FAIL" ? ["Keep QITE-FX as a rejected research baseline. Preserve the holdout as the recorded test of this specification.", ""] : []),
];
writeFileSync(resolve(root, "REPORT.md"), parts.join("\n"));
console.log("Wrote the dashboard snapshot and research report.");

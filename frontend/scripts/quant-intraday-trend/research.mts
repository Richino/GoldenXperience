import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { replay, type Period } from "../../src/lib/quant-intraday-trend/backtest-engine";
import { aggregate } from "../../src/lib/quant-intraday-trend/candle-aggregation";
import { aggregateTradingDays } from "../../src/lib/quant-intraday-trend/daily-aggregation";
import { FX_BASELINE } from "../../src/lib/quant-intraday-trend/configuration";
import { ablations } from "../../src/lib/quant-intraday-trend/ablation-testing";
import { execute, lowerBound, type ExecutionInput } from "../../src/lib/quant-intraday-trend/execution-simulator";
import { compact, dailyR, performance } from "../../src/lib/quant-intraday-trend/performance-metrics";
import { sensitivity, type Trial } from "../../src/lib/quant-intraday-trend/parameter-search";
import { randomizedDirections } from "../../src/lib/quant-intraday-trend/randomization-testing";
import { bootstrap, winnerDependency } from "../../src/lib/quant-intraday-trend/statistical-validation";
import { deflatedSharpe, overfitting } from "../../src/lib/quant-intraday-trend/robustness";
import { buildCalendar, scan } from "../../src/lib/quant-intraday-trend/signal-engine";
import { benchmarks, exitTrials } from "../../src/lib/quant-intraday-trend/strategy-comparison";
import { DAY, type Bar, type Direction, type Signal, type StrategyConfig } from "../../src/lib/quant-intraday-trend/types";
import { chronological, EMBARGO, walkForward } from "../../src/lib/quant-intraday-trend/walk-forward";
import type { loadOandaCache } from "../../src/lib/quant-intraday-trend/market-data";

const SEED = 20261207;
const baselineConfig = FX_BASELINE;
const primary = { name: "Fixed baseline", config: FX_BASELINE };
const costCases = [
  ["Zero cost", { costScale: 0 }], ["Observed spread only", { slippagePips: 0, rolloverPips: 0 }],
  ["Observed spread + modeled slippage", {}], ["Double costs", { costScale: 2 }], ["Four times costs", { costScale: 4 }],
] as const;
interface Context {
  mode: string; root: string;
  coverage: ReturnType<typeof loadOandaCache>["coverage"];
  periods: ReturnType<typeof chronological>;
  execution: ExecutionInput;
  calendar: ReturnType<typeof buildCalendar>;
  sha: (value: unknown) => string;
  write: (file: string, value: unknown) => void;
  read: (file: string) => unknown;
}
interface Freeze {
  dataset: string; protocol: string; selected: Trial | null; at: string;
  configurationHash: string; periods: Context["periods"]; trialCount: number;
}
const selectionScore = (m: { expectancy: number | null; trades: number }) => m.trades >= 300 ? m.expectancy ?? -Infinity : -Infinity;
const byEnd = (bar: Bar) => bar.end;
const closeOnly = (rows: readonly Bar[], to: number) => rows.slice(0, lowerBound(rows, to, byEnd));

export async function research(ctx: Context) {
  const { candles, bars } = ctx.execution;
  const { periods, sha, write, root, coverage } = ctx;
  const runTo = ctx.mode === "develop" ? periods.validation.to : periods.final.to;
  const analysisBars = closeOnly(bars, runTo);
  const higher = { 15: aggregate(candles, 15), 60: aggregate(candles, 60), 240: aggregate(candles, 240), 1440: aggregateTradingDays(candles) };
  const byFrame = { 5: bars, 15: higher[15], 60: higher[60] };
  const calendars = { 5: ctx.calendar, 15: buildCalendar(higher[15], false), 60: buildCalendar(higher[60], false) };
  const tuning = sensitivity(baselineConfig);
  const sessionTrials: Trial[] = (["Tokyo", "London", "New York", "Overlap", "unrestricted"] as const).map(session => ({
    name: session, config: { ...baselineConfig, session },
  }));
  const stops = (["range", "atr", "swing"] as const).flatMap(stop => [1.5, 2, 2.5, 3].map(stopMultiplier => ({
    name: stop + " × " + stopMultiplier, config: { ...baselineConfig, stop, stopMultiplier },
  })));
  const risks = [0.0025, 0.005, 0.01, 0.02, 0.05].map(riskFraction => ({
    name: (riskFraction * 100) + "%", config: { ...baselineConfig, riskFraction },
  }));
  const costs = costCases.map(([name, delta]) => ({ name, config: { ...baselineConfig, ...delta } }));
  const exits = exitTrials(baselineConfig);
  const overnight = costCases.map(([name, delta]) => ({ name, config: { ...baselineConfig, exit: { kind: "timed" as const, hours: 24 }, ...delta } }));
  const financing = { name: "24h, spread plus slippage, financing disabled", config: {
    ...baselineConfig, exit: { kind: "timed" as const, hours: 24 }, rolloverPips: 0,
  } };
  const routeBenchmarks = benchmarks(baselineConfig);
  const ablation = ablations(baselineConfig);
  // Canonical configurations keep the declared trial count independent of repeated views of one trial.
  const all = [...tuning, ...sessionTrials, ...stops, ...risks, ...costs, ...exits, ...overnight, financing, ...routeBenchmarks, ...ablation];
  const unique = new Set(all.map(t => sha(t.config))).size;
  const protocol = sha({ version: 1, periods, seed: SEED, configs: [...new Set(all.map(t => sha(t.config)))], minimum: 300 });
  const getInput = (config: StrategyConfig): ExecutionInput => ({ ...ctx.execution, bars: byFrame[config.barMinutes] });
  let marketControl: ReadonlyMap<number, Direction> | undefined;
  let marketControlError: string | undefined;
  try {
    const adapter = await import("./market-control.mts");
    marketControl = adapter.marketControlDecisions({ M15: higher[15], H1: higher[60], H4: higher[240], D1: higher[1440] }, runTo);
  } catch (error) {
    marketControlError = error instanceof Error ? error.message : String(error);
  }

  const signalCache = new Map<string, Signal[]>();
  function signalsFor(config: StrategyConfig) {
    const { slippagePips, costScale, commissionPipsPerSide, rolloverPips, riskFraction, exit,
      initialEquity, minUnits, unitStep, marginRate, contractSize, quoteToAccount, ...settings } = config;
    const key = sha(settings);
    const cached = signalCache.get(key);
    if (cached) return cached;
    const selected = config.barMinutes === 5 ? analysisBars : closeOnly(byFrame[config.barMinutes], runTo);
    const signals = scan({ bars: selected, higher, calendar: calendars[config.barMinutes], marketControl }, config).signals;
    signalCache.set(key, signals);
    return signals;
  }
  const result = (trial: Trial, period: Period, candidates = signalsFor(trial.config)) => {
    const run = replay(getInput(trial.config), candidates, trial.config, period);
    return { ...run, metrics: performance(run.trades, period, run.eligible, trial.config.initialEquity) };
  };
  const interval = (trades: ReturnType<typeof replay>["trades"], period: Period) =>
    bootstrap(trades, period.from, period.to, SEED);
  const compare = (trials: readonly Trial[], period: Period) => trials.map(trial => {
    if (trial.config.benchmark === "market-control" && !marketControl) {
      return { name: trial.name, configurationHash: sha(trial.config), metrics: null, error: marketControlError };
    }
    const run = result(trial, period);
    return { name: trial.name, configurationHash: sha(trial.config), metrics: compact(run.metrics),
      confidence: interval(run.trades, period) };
  });
  function stress(period: Period) {
    const rows = compare(costs, period);
    const gross = result(primary, period).trades;
    const net = gross.reduce((r, t) => r + t.netR, 0), costsR = gross.reduce((r, t) => r + t.costsR, 0);
    const fixedPathBreakEvenScale = costsR > 0 ? (net + costsR) / costsR : null;
    return { rows, fixedPathBreakEvenScale, overnight: compare([...overnight, financing], period) };
  }
  function matchedExits(period: Period, times: Set<number>) {
    const candidates = signalsFor(baselineConfig).filter(s => times.has(s.time));
    return exits.map(trial => {
      const trades = candidates.flatMap(signal => {
        const trade = execute(getInput(trial.config), signal, trial.config, trial.config.initialEquity, period.to);
        return trade ? [trade] : [];
      });
      const netR = trades.reduce((sum, t) => sum + t.netR, 0);
      return { name: trial.name, matchedEntries: candidates.length, closedTrades: trades.length, netR, expectancy: trades.length ? netR / trades.length : null };
    });
  }
  function regime(period: Period, trades: ReturnType<typeof replay>["trades"]) {
    const h = higher[60];
    const groups: Record<string, { trades: number; netR: number }> = {};
    for (const trade of trades) {
      const index = lowerBound(h, trade.entry + 1, byEnd) - 1;
      if (index < 24 || trade.entry < period.from) continue;
      const values = h.slice(index - 24, index + 1).map(b => b.mid.close);
      let movement = 0;
      for (let i = 1; i < values.length; i++) movement += Math.abs(values[i] - values[i - 1]);
      const fraction = movement ? (values[24] - values[0]) / movement : 0;
      const label = fraction > 0.4 ? "Rising H1 trend" : fraction < -0.4 ? "Falling H1 trend" : "Mixed H1";
      const bucket = groups[label] ??= { trades: 0, netR: 0 };
      bucket.trades++;
      bucket.netR += trade.netR;
    }
    return groups;
  }

  if (ctx.mode === "develop") {
    if (existsSync(resolve(root, "freeze.json")) || existsSync(resolve(root, "final.json"))) {
      throw new Error("This dataset already has a freeze file in the output folder.");
    }
    const baseline = ctx.read("baseline.json") as { dataset: string; configurationHash: string };
    if (baseline.dataset !== coverage.dataset || baseline.configurationHash !== sha(FX_BASELINE)) throw new Error("Run the baseline for this dataset first.");
    const reference = result(primary, periods.validation);
    const random = randomizedDirections(getInput(baselineConfig), signalsFor(baselineConfig), reference.trades, baselineConfig, periods.validation.to, SEED);
    const preliminary = {
      ablations: compare([primary, ...ablation], periods.validation),
      exitComparison: compare(exits, periods.validation),
      matchedExits: matchedExits(periods.validation, new Set(reference.trades.map(t => t.entry))),
      randomized: random,
    };
    write("diagnostics.json", preliminary);
    console.log("Validation ablations, exit comparisons and direction randomization finished.");
    const trialRuns = tuning.map((trial, i) => {
      console.log("Sensitivity " + (i + 1) + "/" + tuning.length + " " + trial.name);
      const development = result(trial, periods.development);
      const validation = result(trial, periods.validation);
      return { trial, development, validation };
    });
    const ordered = [...trialRuns].sort((a, b) => selectionScore(b.development.metrics) - selectionScore(a.development.metrics));
    const prospective = ordered[0];
    const selected = prospective !== undefined && prospective.development.metrics.expectancy! > 0 &&
      prospective.validation.metrics.expectancy! > 0 && prospective.validation.metrics.trades >= 300 ? prospective.trial : null;
    const folds = walkForward(periods.development, periods.validation).map(fold => {
      const ranked = tuning.map(trial => ({ trial, ...result(trial, fold.train) }))
        .sort((a, b) => selectionScore(b.metrics) - selectionScore(a.metrics));
      const winner = ranked[0];
      const test = result(winner.trial, fold.test);
      return { ...fold, name: winner.trial.name, trainExpectancy: winner.metrics.expectancy,
        test: compact(test.metrics), confidence: interval(test.trades, fold.test) };
    });
    const days = Math.floor((periods.validation.to - periods.development.from) / DAY);
    const blocks = Array.from({ length: 6 }, (_, i) => ({
      from: periods.development.from + Math.floor(days * i / 6) * DAY + (i ? EMBARGO : 0),
      to: periods.development.from + Math.floor(days * (i + 1) / 6) * DAY,
    }));
    const pbo = overfitting(tuning.map(trial => blocks.map(block => dailyR(result(trial, block).trades, block))));
    const sensitivityRows = trialRuns.map(({ trial, development, validation }) => ({
      name: trial.name, configuration: trial.config, configurationHash: sha(trial.config),
      development: compact(development.metrics), validation: compact(validation.metrics),
      validationConfidence: interval(validation.trades, periods.validation),
    }));
    write("development.json", {
      ...preliminary, protocol, seed: SEED, periods, trialCount: unique, tuningTrialCount: tuning.length, selected,
      validation: reference.metrics, sensitivity: sensitivityRows, sessions: compare(sessionTrials, periods.validation),
      stops: compare(stops, periods.validation), risk: compare(risks, periods.validation),
      costs: stress(periods.validation), walkForward: folds, pbo,
      comparisons: compare([primary, ...routeBenchmarks], periods.validation),
      confidence: bootstrap(reference.trades, periods.validation.from, periods.validation.to, SEED),
      winnerDependency: winnerDependency(reference.trades, SEED),
    });
    const freeze: Freeze = { dataset: coverage.dataset, protocol, at: new Date().toISOString(), selected, periods,
      configurationHash: sha([primary.config, selected?.config ?? null]), trialCount: unique };
    write("freeze.json", freeze);
    console.log("Saved freeze and development results. Selected: " + (selected?.name ?? "no variant qualified"));
    return;
  }

  if (existsSync(resolve(root, "final.json"))) throw new Error("This output folder already contains a final holdout result.");
  const freeze = ctx.read("freeze.json") as Freeze;
  if (freeze.dataset !== coverage.dataset || freeze.protocol !== protocol ||
    freeze.configurationHash !== sha([primary.config, freeze.selected?.config ?? null]) || sha(freeze.periods) !== sha(periods)) {
    throw new Error("Dataset or configuration differs from the recorded freeze.");
  }
  const period = periods.final;
  const baseline = result(primary, period);
  const costsFinal = stress(period);
  const comparisons = compare([primary, ...routeBenchmarks], period);
  const selectedFinal = freeze.selected ? result(freeze.selected, period).metrics : null;
  const random = randomizedDirections(getInput(baselineConfig), signalsFor(baselineConfig), baseline.trades, baselineConfig, period.to, SEED);
  const confidence = bootstrap(baseline.trades, period.from, period.to, SEED);
  const development = ctx.read("development.json") as {
    sensitivity: { development: { sharpe: number | null; expectancy: number | null; trades: number };
      validation: { expectancy: number | null; trades: number } }[];
    walkForward: { test: { expectancy: number | null } }[];
  };
  const sharpened = development.sensitivity.map(row => (row.development.sharpe ?? 0) / Math.sqrt(313));
  const dsr = deflatedSharpe(dailyR(baseline.trades, period), sharpened, unique);
  const doubled = costsFinal.rows.find(r => r.name === "Double costs")?.metrics?.expectancy ?? null;
  const simpleMax = Math.max(...comparisons.filter(r => !["market-control", "Fixed baseline", "cash"].includes(r.name))
    .map(r => r.metrics?.expectancy ?? -Infinity));
  const m = baseline.metrics;
  const sufficientTrials = development.sensitivity.filter(row => row.development.trades >= 300 && row.validation.trades >= 300);
  const stableTrials = sufficientTrials.filter(row => (row.development.expectancy ?? 0) > 0 && (row.validation.expectancy ?? 0) > 0);
  const positiveFolds = development.walkForward.filter(fold => (fold.test.expectancy ?? 0) > 0).length;
  const activeWeeks = new Set(baseline.trades.map(t => Math.floor((t.entry - period.from) / (7 * DAY)))).size;
  const stable = sufficientTrials.length > 1 && stableTrials.length * 2 >= sufficientTrials.length &&
    development.walkForward.length >= 3 && positiveFolds >= Math.ceil(0.75 * development.walkForward.length);
  const verdict = (m.trades < 300 || !confidence) ? "INCONCLUSIVE" :
    m.expectancy! <= 0 || doubled === null || doubled <= 0 || m.expectancy! <= simpleMax ? "FAIL" :
    confidence.lower! > 0 && m.profitFactor! >= 1.2 && m.expectancy! >= 0.1 &&
      m.maxDrawdownPct <= 0.25 && dsr !== null && dsr.probability >= 0.95 && stable && activeWeeks >= 26 &&
      freeze.selected !== null && selectedFinal !== null && selectedFinal.expectancy! > 0 ? "PASS" : "INCONCLUSIVE";
  write("final.json", {
    verdict, instrument: "EUR_USD", source: coverage.source, dataset: coverage.dataset, coverage,
    configuration: baselineConfig, configurationHash: sha(baselineConfig), freeze, at: new Date().toISOString(), seed: SEED, periods,
    metrics: baseline.metrics, selected: selectedFinal, costs: costsFinal, comparisons, randomized: random, confidence,
    dsr, stability: { sufficientTrials: sufficientTrials.length, positiveTrials: stableTrials.length,
      positiveFolds, folds: development.walkForward.length, activeWeeks },
    regime: regime(period, baseline.trades), winnerDependency: winnerDependency(baseline.trades, SEED),
  });
  console.log(JSON.stringify({ verdict, trades: m.trades, expectancy: m.expectancy, profitFactor: m.profitFactor, confidence }));
}

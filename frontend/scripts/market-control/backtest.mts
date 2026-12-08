// Market Control v1 — Phase 2 historical backtest (EUR/USD).
// Usage: tsx scripts/market-control/backtest.mts [cacheDir] [outDir] [INSTRUMENT]
// Reads the cache written by fetch-history.mts. Writes summary.json + REPORT.md to outDir
// and the per-decision rows (for history charts) to cacheDir.
import fs from "node:fs";

import {
  BidAskSeries,
  directionMetrics,
  inSplit,
  labelForward,
  seededSigns,
  tradeMetrics,
  type BARow,
  type Dir,
  type ForwardLabel,
  type Sample,
  type Split,
} from "../../src/lib/market-control/backtesting";
import { DEFAULT_MARKET_CONTROL_CONFIG as CFG } from "../../src/lib/market-control/configuration";
import { CandleSeriesIndex } from "../../src/lib/market-control/data-provider";
import { computeMarketControl } from "../../src/lib/market-control/engine";
import { ema, lastFinite } from "../../src/lib/market-control/math";
import { generateSetups, type TradeSetup } from "../../src/lib/market-control/trade-setup-generator";
import { setupStats, simulateOrder, type OrderOutcome } from "../../src/lib/market-control/backtesting";
import type { MCCandle, Timeframe } from "../../src/lib/market-control/types";

const CACHE = process.argv[2] ?? "../outputs/market-control-cache";
const OUT = process.argv[3] ?? "../api-server/research-v2/market-control-v1";
const INST = process.argv[4] ?? "EUR_USD";
const PIP = INST.includes("JPY") ? 0.01 : 0.0001;
const SLIP = 0.2;
const HORIZONS = [12, 24, 48, 72, 120];
const STEP_H = 4;
const START = Date.UTC(2020, 0, 6);
const SPLITS: Split[] = [
  { name: "train", from: START, to: Date.UTC(2023, 0, 1) },
  { name: "validation", from: Date.UTC(2023, 0, 1), to: Date.UTC(2024, 6, 1) },
  { name: "test", from: Date.UTC(2024, 6, 1), to: Date.UTC(2100, 0, 1) },
];
const H = 3_600_000;
const DUR: Record<Timeframe, number> = { D1: 24 * H, H4: 4 * H, H1: H, M15: H / 4 };
const FILE: Record<Timeframe, string> = { D1: "D", H4: "H4", H1: "H1", M15: "M15" };

const load = (tf: Timeframe): MCCandle[] =>
  (JSON.parse(fs.readFileSync(`${CACHE}/${INST}_${FILE[tf]}_M.json`, "utf8")) as number[][]).map((r) => ({ time: r[0]!, open: r[1]!, high: r[2]!, low: r[3]!, close: r[4]!, volume: r[5] ?? 0 }));

const idx = {} as Record<Timeframe, CandleSeriesIndex>;
for (const tf of ["D1", "H4", "H1", "M15"] as const) idx[tf] = new CandleSeriesIndex(load(tf), DUR[tf]);
const ba = new BidAskSeries(JSON.parse(fs.readFileSync(`${CACHE}/${INST}_M15_BA.json`, "utf8")) as BARow[]);

interface Row {
  t: number;
  buyer: number;
  score: number;
  cls: string;
  phase: string;
  session: string;
  suppressed: boolean;
  tf: Record<Timeframe, number | null>;
  h4c: Record<string, number> | null;
  emaTrend: Dir;
  structure: Dir;
  prev: Record<number, Dir>;
  labels: Record<number, ForwardLabel | null>;
}

const decisionTimes: number[] = [];
const h4 = idx.H4;
for (let i = 0; i < h4.candles.length; i += 1) if (h4.closeTimes[i]! >= START) decisionTimes.push(h4.closeTimes[i]!);

const rows: Row[] = [];
interface SetupEvent { t: number; kind: string; mirror: boolean; setup: TradeSetup }
const setupEvents: SetupEvent[] = [];
const started = Date.now();
for (const t of decisionTimes) {
  const candles = {} as Record<Timeframe, MCCandle[]>;
  for (const tf of ["D1", "H4", "H1", "M15"] as const) candles[tf] = idx[tf].closedAsOf(t, CFG.timeframes[tf].lookback);
  const q = ba.quoteAt(t);
  const r = computeMarketControl(
    { instrument: INST, asOf: t, pipSize: PIP, candles, spread: q ? { bid: q.mid - q.spread / 2, ask: q.mid + q.spread / 2 } : null, spreadHistory: ba.spreadsBefore(t - 15 * 60_000, 96 * 5) },
    CFG,
  );
  const h4Closes = candles.H4.map((c) => c.close);
  const e20 = lastFinite(ema(h4Closes, 20));
  const e50 = lastFinite(ema(h4Closes, 50));
  const st = r.timeframes.H4?.structure.state;
  const prev: Record<number, Dir> = {};
  const labels: Record<number, ForwardLabel | null> = {};
  for (const h of HORIZONS) {
    const past = ba.quoteAt(t - h * H);
    prev[h] = q && past ? (q.mid > past.mid ? 1 : q.mid < past.mid ? -1 : 0) : 0;
    labels[h] = labelForward(ba, t, h, PIP, SLIP);
  }
  // Setups as the panel would show them at this H4 close, plus the same
  // logic forced to the opposite side (mirror) as a direction placebo.
  const spreadNow = q?.spread ?? 0;
  const natural = generateSetups({ result: r, m15: candles.M15, spread: spreadNow });
  if (natural.side) {
    const mirror = generateSetups({ result: r, m15: candles.M15, spread: spreadNow, forceSide: natural.side === "long" ? "short" : "long" });
    for (const [read, isMirror] of [[natural, false], [mirror, true]] as const) {
      for (const s of read.entries) setupEvents.push({ t, kind: `${s.kind}_${s.reach}`, mirror: isMirror, setup: s });
    }
  }
  rows.push({
    t,
    buyer: r.buyerControl,
    score: r.marketScore,
    cls: r.classification,
    phase: r.regime.phase,
    session: r.risk.session,
    suppressed: r.risk.suppressEntries,
    tf: { D1: r.timeframes.D1?.score ?? null, H4: r.timeframes.H4?.score ?? null, H1: r.timeframes.H1?.score ?? null, M15: r.timeframes.M15?.score ?? null },
    h4c: r.timeframes.H4 ? { ...r.timeframes.H4.components } : null,
    emaTrend: Number.isFinite(e20) && Number.isFinite(e50) ? (e20 > e50 ? 1 : -1) : 0,
    structure: st === "bullish" ? 1 : st === "bearish" ? -1 : 0,
    prev,
    labels,
  });
}
console.log(`${rows.length} decisions in ${((Date.now() - started) / 1000).toFixed(1)}s`);

// ---------- predictors ----------
type Predictor = (r: Row, h: number) => Dir;
const byThreshold = (T: number, respectRisk = false): Predictor => (r) => (respectRisk && r.suppressed ? 0 : r.buyer >= T ? 1 : r.buyer <= 100 - T ? -1 : 0);
const randomSigns = seededSigns(rows.length, 20261207);
const randomIndex = new Map(rows.map((r, i) => [r.t, randomSigns[i]!]));
const majorityByH: Record<number, Dir> = {};
for (const h of HORIZONS) {
  const train = inSplit(rows, SPLITS[0]!, h).filter((r) => r.labels[h]);
  const up = train.filter((r) => r.labels[h]!.midMove > 0).length;
  majorityByH[h] = up >= train.length - up ? 1 : -1;
}

const PREDICTORS: Record<string, Predictor> = {
  "MarketControl >=55": byThreshold(55),
  "MarketControl >=65": byThreshold(65),
  "MarketControl >=55 +risk": byThreshold(55, true),
  "Random": (r) => randomIndex.get(r.t)!,
  "Majority class (train)": (_r, h) => majorityByH[h]!,
  "EMA20/50 H4 trend": (r) => r.emaTrend,
  "Previous-period direction": (r, h) => r.prev[h]!,
  "H4 market structure": (r) => r.structure,
};

const samples = (rs: Row[], h: number, p: Predictor): Sample[] =>
  rs.filter((r) => r.labels[h]).map((r) => ({ t: r.t, pred: p(r, h), label: r.labels[h]! }));
const costOf = (s: Sample) => (s.pred * s.label.midMove) / PIP - (s.pred === 1 ? s.label.longNetPips : s.label.shortNetPips);

const summary: Record<string, unknown> = {
  config: CFG,
  instrument: INST,
  decisions: rows.length,
  from: new Date(rows[0]!.t).toISOString(),
  to: new Date(rows.at(-1)!.t).toISOString(),
  slippagePipsPerSide: SLIP,
  splits: SPLITS.map((s) => ({ ...s, from: new Date(s.from).toISOString(), to: new Date(Math.min(s.to, rows.at(-1)!.t)).toISOString() })),
  majorityByH,
};

// ---------- per split, per horizon, per predictor ----------
const table: Record<string, Record<string, Record<string, unknown>>> = {};
for (const split of SPLITS) {
  table[split.name] = {};
  for (const h of HORIZONS) {
    const rs = inSplit(rows, split, h);
    const out: Record<string, unknown> = {};
    for (const [name, p] of Object.entries(PREDICTORS)) {
      const ss = samples(rs, h, p);
      out[name] = { ...directionMetrics(ss, h, STEP_H), ...tradeMetrics(ss, h, costOf) };
    }
    table[split.name]![`${h}h`] = out;
  }
}
summary.results = table;

// ---------- walk-forward threshold choice (expanding window, by year) ----------
const THRESHOLDS = [55, 60, 65, 70];
const WF_H = 24;
const years = [...new Set(rows.map((r) => new Date(r.t).getUTCFullYear()))].filter((y) => y >= 2021);
const wf: Array<Record<string, unknown>> = [];
const wfSamples: Sample[] = [];
for (const y of years) {
  const fitRows = inSplit(rows, { name: "train", from: START, to: Date.UTC(y, 0, 1) }, WF_H);
  let best = THRESHOLDS[0]!;
  let bestE = -Infinity;
  for (const T of THRESHOLDS) {
    const m = tradeMetrics(samples(fitRows, WF_H, byThreshold(T)), WF_H, costOf);
    if (m.trades >= 30 && m.expectancyPips > bestE) {
      bestE = m.expectancyPips;
      best = T;
    }
  }
  const yr = inSplit(rows, { name: "test", from: Date.UTC(y, 0, 1), to: Date.UTC(y + 1, 0, 1) }, WF_H);
  const ss = samples(yr, WF_H, byThreshold(best));
  wfSamples.push(...ss);
  wf.push({ year: y, chosenThreshold: best, inSampleExpectancy: bestE, ...directionMetrics(ss, WF_H, STEP_H), ...tradeMetrics(ss, WF_H, costOf) });
}
summary.walkForward = { horizonH: WF_H, folds: wf, combined: { ...directionMetrics(wfSamples, WF_H, STEP_H), ...tradeMetrics(wfSamples, WF_H, costOf) } };

// ---------- breakdowns (24h, all periods, engine >=55) ----------
const breakdown = (key: (r: Row) => string) => {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.labels[24]) continue;
    const k = key(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return Object.fromEntries([...groups].map(([k, rs]) => [k, directionMetrics(samples(rs, 24, byThreshold(55)), 24, STEP_H)]));
};
summary.bySession = breakdown((r) => r.session);
summary.byPhase = breakdown((r) => r.phase);
summary.byYear = breakdown((r) => String(new Date(r.t).getUTCFullYear()));
summary.byClass = breakdown((r) => r.cls);

// ---------- component diagnostics: sign of each piece, 24h, train+validation only ----------
const dev = rows.filter((r) => r.t + 24 * H <= SPLITS[1]!.to && r.labels[24]);
const diag: Record<string, unknown> = {};
for (const tf of ["D1", "H4", "H1", "M15"] as const) {
  diag[`${tf} score`] = directionMetrics(dev.map((r) => ({ t: r.t, pred: (Math.sign(r.tf[tf] ?? 0) as Dir), label: r.labels[24]! })), 24, STEP_H);
}
for (const c of ["structure", "momentum", "pressure", "trend", "levels"]) {
  diag[`H4 ${c}`] = directionMetrics(dev.map((r) => ({ t: r.t, pred: (Math.sign(r.h4c?.[c] ?? 0) as Dir), label: r.labels[24]! })), 24, STEP_H);
}
summary.componentDiagnosticsDev24h = diag;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
fs.writeFileSync(
  `${CACHE}/${INST}_market_control_rows.json`,
  JSON.stringify(rows.map((r) => ({ t: r.t, buyer: +r.buyer.toFixed(2), phase: r.phase, tf: r.tf }))),
);

// ---------- console table ----------
const pct = (v: number) => (v * 100).toFixed(1);
for (const split of SPLITS) {
  console.log(`\n=== ${split.name.toUpperCase()} ===`);
  for (const h of HORIZONS) {
    console.log(`-- ${h}h`);
    for (const [name, m] of Object.entries(table[split.name]![`${h}h`]!) as Array<[string, ReturnType<typeof directionMetrics> & ReturnType<typeof tradeMetrics>]>) {
      console.log(
        `${name.padEnd(28)} sig ${String(m.signals).padStart(5)} (${pct(m.signalFrequency).padStart(5)}%)  acc ${pct(m.accuracy)}  bal ${pct(m.balancedAccuracy)}  z ${m.z.toFixed(2).padStart(5)} | trades ${String(m.trades).padStart(4)} net ${m.expectancyPips.toFixed(2).padStart(6)}p gross ${m.grossExpectancyPips.toFixed(2).padStart(6)}p PF ${m.profitFactor.toFixed(2)} DD ${m.maxDrawdownPips.toFixed(0)}p`,
      );
    }
  }
}
console.log("\n=== WALK-FORWARD (24h, threshold chosen on prior years) ===");
for (const f of wf) console.log(JSON.stringify({ year: f.year, T: f.chosenThreshold, acc: f.accuracy, trades: f.trades, net: f.expectancyPips, pf: f.profitFactor }));
console.log("combined", JSON.stringify(summary.walkForward));
console.log("\n=== components (dev 24h) ===");
for (const [k, m] of Object.entries(diag) as Array<[string, ReturnType<typeof directionMetrics>]>) console.log(`${k.padEnd(16)} acc ${pct(m.accuracy)} bal ${pct(m.balancedAccuracy)} z ${m.z.toFixed(2)}`);
console.log("\nby phase", JSON.stringify(summary.byPhase, (_k, v) => (typeof v === "number" ? +v.toFixed(3) : v)));
console.log("by session", JSON.stringify(summary.bySession, (_k, v) => (typeof v === "number" ? +v.toFixed(3) : v)));
console.log("by year", JSON.stringify(summary.byYear, (_k, v) => (typeof v === "number" ? +v.toFixed(3) : v)));

// ---------- setup replay ----------
// One order at a time per setup type: a new one is placed only after the last
// expired or closed. Orders rest 24h; filled trades are held up to 5 days.
const ACTIVE = new Set(["WAITING_FOR_PULLBACK", "WAITING_FOR_BREAKOUT", "WAITING_FOR_CONFIRMATION", "ENTRY_CONFIRMED"]);
const setupResults: Record<string, Record<string, unknown>> = {};
console.log("\n=== SETUP REPLAY (TP1 / TP2, 24h order life, 5d max hold) ===");
for (const stopMode of ["none"] as const) {
console.log(`-- stop mode: ${stopMode}`);
for (const kind of ["PULLBACK_NEAR", "PULLBACK_FAR", "CONTINUATION_NEAR", "CONTINUATION_FAR"] as const) {
  for (const mirror of [false, true]) {
    for (const target of ["tp1", "tp2"] as const) {
      const bySplit: Record<string, OrderOutcome[]> = { train: [], validation: [], test: [], all: [] };
      let freeAt = -Infinity;
      for (const e of setupEvents) {
        if (e.kind !== kind || e.mirror !== mirror || e.t < freeAt || !ACTIVE.has(e.setup.status)) continue;
        const out = simulateOrder(ba, e.t, { side: e.setup.side, orderType: e.setup.orderType, entry: e.setup.entry, stop: e.setup.stop, target: e.setup[target] }, { expiryH: 24, maxHoldH: 120, pipSize: PIP, slippagePips: SLIP, stopMode });
        if (!out) continue;
        freeAt = out.endT;
        const split = SPLITS.find((sp) => e.t >= sp.from && e.t < sp.to)!;
        bySplit[split.name]!.push(out);
        bySplit.all!.push(out);
      }
      const name = `${stopMode} ${kind.toLowerCase()}${mirror ? " MIRROR" : ""} ${target}`;
      setupResults[name] = Object.fromEntries(Object.entries(bySplit).map(([k, v]) => [k, setupStats(v)]));
      const f = (st: ReturnType<typeof setupStats>) => `n ${String(st.fills).padStart(4)} fill ${(st.fillRate * 100).toFixed(0)}% win ${(st.winRate * 100).toFixed(1)}% ${st.avgPips.toFixed(1).padStart(5)}p ${st.avgR.toFixed(2)}R PF ${st.profitFactor.toFixed(2)}`;
      const all = setupStats(bySplit.all!);
      console.log(`${name.padEnd(30)} | train ${f(setupStats(bySplit.train!))} | val ${f(setupStats(bySplit.validation!))} | test ${f(setupStats(bySplit.test!))} | all ${f(all)} | avg loss ${all.avgLossPips.toFixed(0)}p, open loss p50 ${all.maeP50.toFixed(0)} p90 ${all.maeP90.toFixed(0)} max ${all.maeMax.toFixed(0)}p, DD ${all.maxDrawdownPips.toFixed(0)}p`);
    }
  }
}
}
summary.setupReplay = setupResults;
fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));

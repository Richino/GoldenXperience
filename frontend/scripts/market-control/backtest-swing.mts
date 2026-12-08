// Swing setup generator v2 vs the current generator, EUR/USD.
// Usage: tsx scripts/market-control/backtest-swing.mts [cacheDir] [outDir] [INSTRUMENT]
// Same H4 decision times, same M15 bid/ask execution, same costs for both.
import fs from "node:fs";

import { BidAskSeries, type BARow } from "../../src/lib/market-control/backtesting";
import { DEFAULT_MARKET_CONTROL_CONFIG as CFG } from "../../src/lib/market-control/configuration";
import { CandleSeriesIndex } from "../../src/lib/market-control/data-provider";
import { computeMarketControl } from "../../src/lib/market-control/engine";
import { simulateSwing, swingStats, sessionOf, type SwingPlan, type SwingSimOptions, type SwingTrade } from "../../src/lib/market-control/swing-backtesting";
import { DEFAULT_SWING_CONFIG, excursionProfile, generateSwingSetups, type SwingOptions, type SwingSetup, type SwingSetupConfig } from "../../src/lib/market-control/swing-setup-generator";
import { generateSetups } from "../../src/lib/market-control/trade-setup-generator";
import type { MCCandle, Timeframe } from "../../src/lib/market-control/types";

const CACHE = process.argv[2] ?? "../outputs/market-control-cache";
const OUT = process.argv[3] ?? "../api-server/research-v2/market-control-swing-v2";
const INST = process.argv[4] ?? "EUR_USD";
const PIP = INST.includes("JPY") ? 0.01 : 0.0001;
const DIGITS = INST.includes("JPY") ? 3 : 5;
const SLIP = 0.2;
const START = Date.UTC(2020, 0, 6);
const SPLITS = [
  { name: "train", from: START, to: Date.UTC(2023, 0, 1) },
  { name: "validation", from: Date.UTC(2023, 0, 1), to: Date.UTC(2024, 6, 1) },
  { name: "test", from: Date.UTC(2024, 6, 1), to: Date.UTC(2100, 0, 1) },
] as const;
const H = 3_600_000;
const DUR: Record<Timeframe, number> = { D1: 24 * H, H4: 4 * H, H1: H, M15: H / 4 };
const FILE: Record<Timeframe, string> = { D1: "D", H4: "H4", H1: "H1", M15: "M15" };
fs.mkdirSync(OUT, { recursive: true });

const load = (tf: Timeframe): MCCandle[] =>
  (JSON.parse(fs.readFileSync(`${CACHE}/${INST}_${FILE[tf]}_M.json`, "utf8")) as number[][]).map((r) => ({ time: r[0]!, open: r[1]!, high: r[2]!, low: r[3]!, close: r[4]!, volume: r[5] ?? 0 }));
const idx = {} as Record<Timeframe, CandleSeriesIndex>;
for (const tf of ["D1", "H4", "H1", "M15"] as const) idx[tf] = new CandleSeriesIndex(load(tf), DUR[tf]);
const ba = new BidAskSeries(JSON.parse(fs.readFileSync(`${CACHE}/${INST}_M15_BA.json`, "utf8")) as BARow[]);

// M15 ATR(14) on bid/ask mid, aligned to ba.rows (value at i uses bars <= i).
const m15AtrArr = new Float64Array(ba.rows.length);
{
  let a = 0;
  for (let i = 0; i < ba.rows.length; i += 1) {
    const r = ba.rows[i]!;
    const h = (r[2] + r[6]) / 2;
    const l = (r[3] + r[7]) / 2;
    const pc = i > 0 ? (ba.rows[i - 1]![4] + ba.rows[i - 1]![8]) / 2 : (r[1] + r[5]) / 2;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    a = i < 14 ? (a * i + tr) / (i + 1) : (a * 13 + tr) / 14;
    m15AtrArr[i] = a;
  }
}
const m15Atr = (i: number) => (i > 0 ? m15AtrArr[i - 1]! : 0);

// ---------- Events ----------
type Plan = SwingPlan & { status: string; touches?: number; cls?: string; strength?: string };
interface Ev { t: number; plans: Record<string, Plan | null> }
const events: Ev[] = [];
const OLD_ACTIVE = new Set(["WAITING_FOR_PULLBACK", "WAITING_FOR_BREAKOUT", "WAITING_FOR_CONFIRMATION", "ENTRY_CONFIRMED"]);
const NEW_ACTIVE = new Set(["WAITING_FOR_PRICE", "WAITING_FOR_CONFIRMATION", "READY"]);
const VARIANTS: Record<string, { cfg?: Partial<SwingSetupConfig>; opt?: SwingOptions }> = {
  base: {},
  h4: { opt: { alignment: "H4" } },
};
const toPlan = (s: SwingSetup): Plan | null =>
  NEW_ACTIVE.has(s.status) ? { side: s.side, kind: s.kind, entry: s.entry, zone: s.zone, level: s.level, stop: s.stop, tp1: s.tp1, tp2: s.tp2, status: s.status, touches: s.levelTouches, cls: s.distanceClass ?? "", strength: s.strength } : null;
const setupKey = (s: SwingSetup) => `${s.kind}_${s.reach}`.toLowerCase();
const strengthCount: Record<string, { OK: number; WEAK: number }> = {};
const generated = { oldPullbackNear: 0, oldPullbackFar: 0, oldContinuationNear: 0, oldContinuationFar: 0, decisions: 0 };

const started = Date.now();
const h4 = idx.H4;
for (let j = 0; j < h4.candles.length; j += 1) {
  const t = h4.closeTimes[j]!;
  if (t < START) continue;
  const candles = {} as Record<Timeframe, MCCandle[]>;
  for (const tf of ["D1", "H4", "H1", "M15"] as const) candles[tf] = idx[tf].closedAsOf(t, CFG.timeframes[tf].lookback);
  const q = ba.quoteAt(t);
  if (!q || candles.M15.length < 50) continue;
  const r = computeMarketControl(
    { instrument: INST, asOf: t, pipSize: PIP, candles, spread: { bid: q.mid - q.spread / 2, ask: q.mid + q.spread / 2 }, spreadHistory: ba.spreadsBefore(t - 15 * 60_000, 96 * 5) },
    CFG,
  );
  generated.decisions += 1;
  const plans: Record<string, Plan | null> = {};
  // Old generator (as on the card): all four entries, warned ones included.
  const old = generateSetups({ result: r, m15: candles.M15, spread: q.spread, digits: DIGITS });
  for (const s of old.entries) {
    const key = `old_${s.kind}_${s.reach}`.toLowerCase();
    if (!OLD_ACTIVE.has(s.status)) continue;
    plans[key] = { side: s.side, kind: s.kind, entry: s.entry, zone: s.zone, level: s.level, stop: s.stop, tp1: s.tp1, tp2: s.tp2, status: s.status };
    if (s.kind === "PULLBACK") generated[s.reach === "NEAR" ? "oldPullbackNear" : "oldPullbackFar"] += 1;
    else generated[s.reach === "NEAR" ? "oldContinuationNear" : "oldContinuationFar"] += 1;
  }
  // New generator variants, sharing one set of excursion profiles.
  const h1Long = idx.H1.closedAsOf(t, 24 * 62);
  const excursions = { day: excursionProfile(h1Long, DEFAULT_SWING_CONFIG.reachWindowH), fav3d: excursionProfile(h1Long, 72, 60) };
  for (const [name, v] of Object.entries(VARIANTS)) {
    const read = generateSwingSetups({ result: r, h1: h1Long, m15: candles.M15, spread: q.spread, digits: DIGITS, config: { ...DEFAULT_SWING_CONFIG, ...v.cfg }, options: v.opt, excursions });
    for (const x of read.setups) {
      plans[`new_${name}_${setupKey(x)}`] = toPlan(x);
      if (name === "base") {
        const c = (strengthCount[setupKey(x)] ??= { OK: 0, WEAK: 0 });
        c[x.strength] += 1;
      }
    }
    if (name === "base" && read.side) {
      const mirror = generateSwingSetups({ result: r, h1: h1Long, m15: candles.M15, spread: q.spread, digits: DIGITS, options: { forceSide: read.side === "long" ? "short" : "long" }, excursions });
      for (const x of mirror.setups) plans[`new_mirror_${setupKey(x)}`] = toPlan(x);
    }
  }
  events.push({ t, plans });
  if (events.length % 1000 === 0) console.error(`${events.length} decisions, ${((Date.now() - started) / 1000).toFixed(0)}s`);
}
console.error(`events ${events.length} in ${((Date.now() - started) / 1000).toFixed(0)}s`);

// ---------- Streams ----------
const BASE_SIM: Omit<SwingSimOptions, "m15Atr"> = { entryMode: "confirm", exit: "partial", stopMode: "hard", expiryH: 24, maxHoldH: 120, pipSize: PIP, slippagePips: SLIP, financingPipsPerNight: 0.5, minRr1: DEFAULT_SWING_CONFIG.minRr1 };
interface Stream { name: string; key: string; sim: Partial<SwingSimOptions>; group: "primary" | "grid" | "control" | "old"; only?: "OK" | "WEAK" }
const streams: Stream[] = [];
for (const k of ["pullback_near", "pullback_far", "continuation_near", "continuation_far"]) {
  streams.push({ name: `NEW ${k} ALL (confirm, partial, stop, 120h)`, key: `new_base_${k}`, sim: {}, group: "primary" });
  streams.push({ name: `NEW ${k} OK only`, key: `new_base_${k}`, sim: {}, group: "primary", only: "OK" });
  streams.push({ name: `NEW ${k} WEAK only`, key: `new_base_${k}`, sim: {}, group: "primary", only: "WEAK" });
  streams.push({ name: `NEW ${k} resting order`, key: `new_base_${k}`, sim: { entryMode: "resting" }, group: "grid" });
  streams.push({ name: `NEW ${k} H4-only alignment`, key: `new_h4_${k}`, sim: {}, group: "grid" });
  streams.push({ name: `NEW ${k} NO STOP (experimental)`, key: `new_base_${k}`, sim: { stopMode: "none" }, group: "control" });
  streams.push({ name: `NEW ${k} MIRROR (opposite side)`, key: `new_mirror_${k}`, sim: {}, group: "control" });
}
for (const [key, target] of [["old_pullback_near", "tp1"], ["old_pullback_far", "tp1"], ["old_continuation_near", "tp2"], ["old_continuation_far", "tp2"]] as const) {
  streams.push({ name: `OLD ${key.slice(4)} NO STOP (as on card)`, key, sim: { entryMode: "resting", exit: target, stopMode: "none" }, group: "old" });
  streams.push({ name: `OLD ${key.slice(4)} NO STOP, no financing`, key, sim: { entryMode: "resting", exit: target, stopMode: "none", financingPipsPerNight: 0 }, group: "old" });
  streams.push({ name: `OLD ${key.slice(4)} hard stop`, key, sim: { entryMode: "resting", exit: target, stopMode: "hard" }, group: "old" });
}

const splitOf = (t: number) => SPLITS.find((s) => t >= s.from && t < s.to)!.name;
interface Result { stream: Stream; trades: (SwingTrade & { touches?: number; cls?: string })[] }
const results: Result[] = [];
for (const st of streams) {
  const sim: SwingSimOptions = { ...BASE_SIM, ...st.sim, m15Atr };
  const trades: Result["trades"] = [];
  let freeAt = -Infinity;
  for (const e of events) {
    const p = e.plans[st.key];
    if (!p || e.t < freeAt || (st.only && p.strength !== st.only)) continue;
    const out = simulateSwing(ba, e.t, p, sim);
    if (out.missed === "no_data") continue;
    freeAt = out.endT;
    trades.push({ ...out, touches: p.touches, cls: p.cls });
  }
  results.push({ stream: st, trades });
}

// ---------- Report ----------
const fmt = (s: ReturnType<typeof swingStats>) =>
  `opp ${String(s.opportunities).padStart(4)} fill ${(s.fillRate * 100).toFixed(0).padStart(3)}% n ${String(s.fills).padStart(4)} win ${(s.winRate * 100).toFixed(0).padStart(3)}% exp ${s.expectancyPips.toFixed(1).padStart(5)}p ${s.expectancyR.toFixed(2).padStart(5)}R PF ${s.profitFactor.toFixed(2)} avgW ${s.avgWinPips.toFixed(0)} avgL ${s.avgLossPips.toFixed(0)} worst ${s.worstLossPips.toFixed(0)} DD ${s.maxDrawdownPips.toFixed(0)}p maxL ${s.maxConsecutiveLosses} hold ${s.avgHoldH.toFixed(0)}h TP1 ${(s.tp1Rate * 100).toFixed(0)}% TP2 ${(s.tp2Rate * 100).toFixed(0)}% stop ${(s.stopRate * 100).toFixed(0)}% tmo ${(s.timeoutRate * 100).toFixed(0)}% fin ${s.avgFinancingPips.toFixed(1)}`;
const bySplit = (trades: SwingTrade[]) => Object.fromEntries(SPLITS.map((s) => [s.name, swingStats(trades.filter((t) => splitOf(t.setupT) === s.name))]));
const summary: Record<string, unknown> = { instrument: INST, generated, strengthCount, assumptions: { slippagePips: SLIP, financingPipsPerNight: BASE_SIM.financingPipsPerNight, rollover: "21:00 UTC, Wednesday x3", sameBar: "stop first; fill bar checks stop only", config: DEFAULT_SWING_CONFIG }, streams: {} };
console.log(`decisions ${generated.decisions}`, JSON.stringify(generated));
console.log("Setup strength at each H4 close (base):", JSON.stringify(strengthCount));
for (const { stream, trades } of results) {
  const all = swingStats(trades);
  const sp = bySplit(trades);
  console.log(`\n[${stream.group}] ${stream.name}\n  all   ${fmt(all)}\n  train ${fmt(sp.train!)}\n  val   ${fmt(sp.validation!)}\n  test  ${fmt(sp.test!)}`);
  const years: Record<string, ReturnType<typeof swingStats>> = {};
  for (const y of [...new Set(trades.map((t) => new Date(t.setupT).getUTCFullYear()))]) years[y] = swingStats(trades.filter((t) => new Date(t.setupT).getUTCFullYear() === y));
  const sessions: Record<string, ReturnType<typeof swingStats>> = {};
  for (const s of ["Asia", "London", "Overlap", "New York"]) sessions[s] = swingStats(trades.filter((t) => t.filled && sessionOf(t.fillT) === s));
  if (stream.group === "primary" || stream.group === "old") {
    console.log("  years    " + Object.entries(years).map(([y, s]) => `${y}: n${s.fills} ${s.expectancyPips.toFixed(1)}p`).join(" | "));
    console.log("  sessions " + Object.entries(sessions).map(([y, s]) => `${y}: n${s.fills} ${s.expectancyPips.toFixed(1)}p`).join(" | "));
  }
  (summary.streams as Record<string, unknown>)[stream.name] = { group: stream.group, all, ...sp, years, sessions, within24h: trades.length ? trades.filter((t) => t.filled && t.fillT - t.setupT <= 24 * H).length / trades.length : 0 };
}

// Repeated touches: do more touches help or hurt filled primary pullbacks?
{
  const prim = results.find((r) => r.stream.name.startsWith("NEW pullback_near ALL"))!;
  const buckets: Record<string, SwingTrade[]> = { "0-1": [], "2-3": [], "4-6": [], "7+": [] };
  for (const t of prim.trades) {
    const n = t.touches ?? 0;
    buckets[n <= 1 ? "0-1" : n <= 3 ? "2-3" : n <= 6 ? "4-6" : "7+"]!.push(t);
  }
  console.log("\nTouches (primary pullback): " + Object.entries(buckets).map(([k, v]) => { const s = swingStats(v); return `${k}: n${s.fills} ${s.expectancyPips.toFixed(1)}p ${s.expectancyR.toFixed(2)}R`; }).join(" | "));
  summary.touches = Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, swingStats(v)]));
}

// Frozen selection: pick the best grid variant per kind on train+validation (n >= 80), then read its test once.
{
  const sel: Record<string, unknown> = {};
  for (const kind of ["pullback_near", "pullback_far", "continuation_near", "continuation_far"]) {
    const cands = results.filter((r) => (r.stream.group === "grid" || r.stream.group === "primary") && r.stream.name.startsWith(`NEW ${kind}`));
    const scored = cands.map((r) => {
      const dev = swingStats(r.trades.filter((t) => splitOf(t.setupT) !== "test"));
      return { r, dev, test: swingStats(r.trades.filter((t) => splitOf(t.setupT) === "test")) };
    }).filter((x) => x.dev.fills >= 80).sort((a, b) => b.dev.expectancyR - a.dev.expectancyR);
    const best = scored[0];
    if (best) {
      console.log(`\nSELECTED ${kind} on 2020–mid 2024: ${best.r.stream.name}\n  dev  ${fmt(best.dev)}\n  test ${fmt(best.test)}`);
      sel[kind] = { name: best.r.stream.name, dev: best.dev, test: best.test };
    }
  }
  summary.selection = sel;
}

// Audit of the card's old near-pullback figures.
{
  const r = results.find((x) => x.stream.name === "OLD pullback_near NO STOP, no financing")!;
  const f = r.trades.filter((t) => t.filled);
  const s = swingStats(r.trades);
  const targetExits = f.filter((t) => t.exit === "tp1").length / f.length;
  const avgTargetWin = f.filter((t) => t.exit === "tp1").reduce((a, t) => a + t.pips, 0) / Math.max(1, f.filter((t) => t.exit === "tp1").length);
  const recon = s.winRate * s.avgWinPips + (1 - s.winRate) * s.avgLossPips;
  console.log(`\nAUDIT old near pullback (no stop, TP1, no financing): n ${s.fills}, net-positive ${(s.winRate * 100).toFixed(1)}%, exited at target ${(targetExits * 100).toFixed(1)}%, avg win ${s.avgWinPips.toFixed(1)}p, avg target-exit win ${avgTargetWin.toFixed(1)}p, avg loss ${s.avgLossPips.toFixed(1)}p, expectancy ${s.expectancyPips.toFixed(2)}p, reconstructed ${recon.toFixed(2)}p`);
  summary.audit = { fills: s.fills, netPositiveRate: s.winRate, targetExitRate: targetExits, avgWinPips: s.avgWinPips, avgTargetWinPips: avgTargetWin, avgLossPips: s.avgLossPips, expectancyPips: s.expectancyPips, reconstructed: recon };
}

fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, (_k, v) => (typeof v === "number" ? (Number.isFinite(v) ? +v.toFixed(4) : String(v)) : v), 2));
// Trade ledger for the primary streams and the old card setups.
const ledger = ["stream,setupT,filled,missed,fillT,endT,fillPrice,riskPips,pips,r,exit,touchedTp1,touchedTp2,maePips,holdH,financingPips"];
for (const { stream, trades } of results) {
  if (!stream.name.includes(" ALL ") && !stream.name.includes("as on card")) continue;
  for (const t of trades) ledger.push([JSON.stringify(stream.name), new Date(t.setupT).toISOString(), t.filled, t.missed ?? "", t.filled ? new Date(t.fillT).toISOString() : "", new Date(t.endT).toISOString(), t.fillPrice, t.riskPips.toFixed(1), t.pips.toFixed(2), t.r.toFixed(3), t.exit, t.touchedTp1, t.touchedTp2, t.maePips.toFixed(1), t.holdH.toFixed(1), t.financingPips.toFixed(2)].join(","));
}
fs.writeFileSync(`${CACHE}/swing-v2-ledger.csv`, ledger.join("\n"));
console.error(`done in ${((Date.now() - started) / 1000).toFixed(0)}s`);

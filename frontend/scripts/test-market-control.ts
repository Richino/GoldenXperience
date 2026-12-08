import assert from "node:assert/strict";

import { DEFAULT_MARKET_CONTROL_CONFIG as CFG } from "../src/lib/market-control/configuration";
import { CandleSeriesIndex, previousDayWeek } from "../src/lib/market-control/data-provider";
import { computeMarketControl, type MarketControlInput } from "../src/lib/market-control/engine";
import { confirmedSwings, structureEvents } from "../src/lib/market-control/market-structure";
import { analyzeTimeframe, classifyControl } from "../src/lib/market-control/timeframe-scoring";
import { analyzeTrendStrength } from "../src/lib/market-control/trend-strength";
import { generateSetups } from "../src/lib/market-control/trade-setup-generator";
import type { MCCandle, Timeframe } from "../src/lib/market-control/types";
import { DEFAULT_SWING_CONFIG, generateSwingSetups } from "../src/lib/market-control/swing-setup-generator";
import { simulateSwing, swingStats } from "../src/lib/market-control/swing-backtesting";
import { BidAskSeries, type BARow } from "../src/lib/market-control/backtesting";
import { zoneHistory } from "../src/lib/market-control/zone-history";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** Deterministic pseudo-random walk with drift (mulberry32). */
function walk(n: number, drift: number, seed: number, start = 1.1, stepMs = 3_600_000, t0 = Date.UTC(2024, 0, 1)): MCCandle[] {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: MCCandle[] = [];
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    const close = open + drift + (rnd() - 0.5) * 0.002;
    const high = Math.max(open, close) + rnd() * 0.0008;
    const low = Math.min(open, close) - rnd() * 0.0008;
    out.push({ time: t0 + i * stepMs, open, high, low, close, volume: 100 + Math.floor(rnd() * 50) });
    price = close;
  }
  return out;
}

const mirror = (cs: MCCandle[], pivot = 2.2): MCCandle[] =>
  cs.map((c) => ({ time: c.time, open: pivot - c.open, close: pivot - c.close, high: pivot - c.low, low: pivot - c.high, volume: c.volume }));

function input(drift: number, seed = 7): MarketControlInput {
  const H = 3_600_000;
  const end = Date.UTC(2024, 6, 1);
  const make = (tf: Timeframe, n: number, step: number, d: number) => walk(n, d, seed + n, 1.1, step, end - n * step);
  return {
    instrument: "EUR_USD",
    asOf: end,
    pipSize: 0.0001,
    candles: {
      D1: make("D1", 300, 24 * H, drift * 6),
      H4: make("H4", 400, 4 * H, drift * 2),
      H1: make("H1", 300, H, drift),
      M15: make("M15", 520, H / 4, drift / 2),
    },
  };
}

test("uptrend reads bullish, downtrend bearish", () => {
  const up = computeMarketControl(input(0.0004));
  const down = computeMarketControl(input(-0.0004));
  assert.ok(up.buyerControl > 60, `up buyer ${up.buyerControl}`);
  assert.ok(down.buyerControl < 40, `down buyer ${down.buyerControl}`);
  assert.equal(Math.round((up.buyerControl + up.sellerControl) * 1e9), 100e9);
});

test("mirrored prices give the mirrored score (no directional bias in the math)", () => {
  const candles = walk(400, 0.0001, 11);
  const a = analyzeTimeframe("H4", candles, CFG)!;
  const b = analyzeTimeframe("H4", mirror(candles), CFG)!;
  for (const k of ["structure", "momentum", "pressure", "trend", "levels"] as const) {
    assert.ok(Math.abs(a.components[k] + b.components[k]) < 1e-9, `${k}: ${a.components[k]} vs ${b.components[k]}`);
  }
});

test("deterministic: same input, same output", () => {
  const a = JSON.stringify(computeMarketControl(input(0.0002)));
  const b = JSON.stringify(computeMarketControl(input(0.0002)));
  assert.equal(a, b);
});

test("swing pivots need `reach` closed candles after them", () => {
  const candles = walk(200, 0, 3);
  const full = confirmedSwings(candles, 3);
  for (const s of full) assert.equal(s.confirmedIndex, s.index + 3);
  // Truncating the series never changes pivots confirmed before the cut.
  const cut = 150;
  const part = confirmedSwings(candles.slice(0, cut), 3);
  const expected = full.filter((s) => s.confirmedIndex < cut);
  assert.deepEqual(part, expected);
});

test("structure events do not repaint when future candles arrive", () => {
  const candles = walk(300, 0.0001, 5);
  const fullEvents = structureEvents(candles, confirmedSwings(candles, 3)).events;
  const cut = 200;
  const partial = structureEvents(candles.slice(0, cut), confirmedSwings(candles.slice(0, cut), 3)).events;
  assert.deepEqual(partial, fullEvents.filter((e) => e.index < cut));
});

test("point-in-time slicing excludes candles that have not closed", () => {
  const candles = walk(50, 0, 1, 1.1, 4 * 3_600_000);
  const idx = new CandleSeriesIndex(candles, 4 * 3_600_000);
  const t = candles[10]!.time + 2 * 3_600_000; // middle of candle 10
  assert.equal(idx.closedAsOf(t, 100).length, 10);
  assert.equal(idx.closedAsOf(candles[11]!.time, 100).length, 11);
});

test("adding future data does not change a past read", () => {
  const inp = input(0.0002, 21);
  const before = computeMarketControl(inp);
  const H = 3_600_000;
  // Append 50 future H1 bars, then slice every series back to "as of" through the index.
  const futureH1 = walk(50, 0.01, 99, inp.candles.H1.at(-1)!.close, H, inp.asOf);
  const sliced = {} as MarketControlInput["candles"];
  const dur: Record<Timeframe, number> = { D1: 24 * H, H4: 4 * H, H1: H, M15: H / 4 };
  for (const tf of ["D1", "H4", "H1", "M15"] as const) {
    const series = tf === "H1" ? [...inp.candles.H1, ...futureH1] : inp.candles[tf];
    sliced[tf] = new CandleSeriesIndex(series, dur[tf]).closedAsOf(inp.asOf, 10_000);
  }
  const again = computeMarketControl({ ...inp, candles: sliced });
  assert.equal(before.marketScore, again.marketScore);
  const withLive = computeMarketControl({ ...inp, forming: { H1: { time: inp.asOf, open: 1, high: 1.2, low: 0.9, close: 1.2, volume: 1 } } });
  assert.equal(withLive.provisional, true);
  assert.equal(before.provisional, false);
  void H;
});

test("classification boundaries are symmetric and consistent", () => {
  const t = CFG.thresholds;
  assert.equal(classifyControl(80, t), "STRONG_BULLISH");
  assert.equal(classifyControl(79.99, t), "BULLISH");
  assert.equal(classifyControl(65, t), "BULLISH");
  assert.equal(classifyControl(55, t), "SLIGHTLY_BULLISH");
  assert.equal(classifyControl(54.99, t), "NEUTRAL");
  assert.equal(classifyControl(50, t), "NEUTRAL");
  assert.equal(classifyControl(45.01, t), "NEUTRAL");
  assert.equal(classifyControl(45, t), "SLIGHTLY_BEARISH");
  assert.equal(classifyControl(35, t), "BEARISH");
  assert.equal(classifyControl(20, t), "STRONG_BEARISH");
  assert.equal(classifyControl(0, t), "STRONG_BEARISH");
  assert.equal(classifyControl(100, t), "STRONG_BULLISH");
});

test("ADX strength alone does not set direction", () => {
  const up = analyzeTrendStrength(walk(300, 0.0005, 9), CFG);
  const down = analyzeTrendStrength(mirror(walk(300, 0.0005, 9)), CFG);
  assert.ok(Math.abs((up.adx ?? 0) - (down.adx ?? 0)) < 1e-9, "ADX is direction-free");
  assert.ok(up.score > 0 && down.score < 0);
  assert.ok(Math.abs(up.strength - down.strength) < 1e-9);
});

test("insufficient data drops the timeframe and redistributes weight", () => {
  const inp = input(0.0003);
  const r = computeMarketControl({ ...inp, candles: { ...inp.candles, D1: inp.candles.D1.slice(-20) } });
  assert.equal(r.timeframes.D1, undefined);
  const sum = r.weightsUsed.H4 + r.weightsUsed.H1 + r.weightsUsed.M15;
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.equal(r.weightsUsed.D1, 0);
});

test("previous day/week levels come from closed D1 candles", () => {
  const d1 = walk(30, 0, 2, 1.1, 24 * 3_600_000, Date.UTC(2024, 0, 7, 22));
  const { prevDay, prevWeek } = previousDayWeek(d1);
  assert.equal(prevDay!.high, d1.at(-1)!.high);
  assert.ok(prevWeek && prevWeek.high >= prevWeek.low);
});

test("setups follow the control side with stops behind entries and targets ahead", () => {
  for (const drift of [0.0004, -0.0004]) {
    const inp = input(drift, 31);
    const result = computeMarketControl(inp);
    const read = generateSetups({ result, m15: inp.candles.M15, spread: 0.00012 });
    assert.equal(read.side, drift > 0 ? "long" : "short");
    const d = drift > 0 ? 1 : -1;
    for (const s of read.entries) {
      assert.ok((s.entry - s.stop) * d > 0, `${s.kind} stop on the wrong side`);
      assert.ok((s.tp1 - s.entry) * d > 0 && (s.tp2 - s.tp1) * d >= 0, `${s.kind} targets out of order`);
      assert.equal(s.orderType.startsWith(d > 0 ? "BUY" : "SELL"), true);
      assert.ok(s.status !== "NO_TRADE" || s.confirmation.startsWith("Conditions"), "only abnormal conditions block a setup; near levels are warnings");
    }
  }
});

test("setups are deterministic", () => {
  const inp = input(0.0003, 41);
  const a = generateSetups({ result: computeMarketControl(inp), m15: inp.candles.M15, spread: 0 });
  const b = generateSetups({ result: computeMarketControl(inp), m15: inp.candles.M15, spread: 0 });
  assert.deepEqual(a, b);
});

test("far setups sit further from price than near ones", () => {
  for (const drift of [0.0004, -0.0004]) {
    const inp = input(drift, 53);
    const read = generateSetups({ result: computeMarketControl(inp), m15: inp.candles.M15, spread: 0.00012 });
    for (const kind of ["PULLBACK", "CONTINUATION"] as const) {
      const near = read.entries.find((s) => s.kind === kind && s.reach === "NEAR");
      const far = read.entries.find((s) => s.kind === kind && s.reach === "FAR");
      if (far) assert.ok(near && far.distance > near.distance, `${kind} far is not further than near`);
    }
  }
});

test("swing setups: always four, stop behind, targets ahead; rule breaks become warnings", () => {
  for (const drift of [0.0004, -0.0004, 0.0002, -0.0002, 0]) {
    for (const seed of [3, 11, 29]) {
      const inp = input(drift, seed);
      const result = computeMarketControl(inp);
      const read = generateSwingSetups({ result, h1: inp.candles.H1, m15: inp.candles.M15, spread: 0.00012 });
      assert.deepEqual(read.setups.map((s) => `${s.kind}_${s.reach}`), ["PULLBACK_NEAR", "PULLBACK_FAR", "CONTINUATION_NEAR", "CONTINUATION_FAR"], "not the four setups in order");
      for (const s of read.setups) {
        const d = s.side === "long" ? 1 : -1;
        assert.ok((s.entry - s.stop) * d > 0, `${s.kind} stop on the wrong side`);
        assert.ok((s.tp1 - s.entry) * d > 0, `${s.kind} TP1 on the wrong side`);
        assert.ok((s.tp2 - s.tp1) * d > 0, `${s.kind} TP2 not past TP1`);
        if (s.strength === "OK") {
          assert.ok(s.rr1 >= DEFAULT_SWING_CONFIG.minRr1, `${s.kind} OK but reward/risk ${s.rr1} below minimum`);
          assert.ok(s.risk <= DEFAULT_SWING_CONFIG.maxRiskAdr * read.adr + 1e-9, `${s.kind} OK but stop too wide`);
        } else {
          assert.ok(s.warnings.length > 0, `${s.kind} WEAK without a warning`);
        }
        if (s.status === "READY") assert.ok(s.readyEntry !== null, "READY without a recalculated entry");
      }
      const [pn, pf, cn, cf] = read.setups;
      assert.ok(pf.distance > pn.distance, "far pullback is not further than the close one");
      assert.ok(cf.distance > cn.distance, "far continuation is not further than the close one");
    }
  }
});

test("swing setups are deterministic", () => {
  const inp = input(-0.0003, 17);
  const r = computeMarketControl(inp);
  const a = generateSwingSetups({ result: r, h1: inp.candles.H1, m15: inp.candles.M15, spread: 0.0001 });
  const b = generateSwingSetups({ result: r, h1: inp.candles.H1, m15: inp.candles.M15, spread: 0.0001 });
  assert.deepEqual(a, b);
});

// Bid/ask bars: [t, bo, bh, bl, bc, ao, ah, al, ac] with a 1-pip spread.
const bar = (t: number, o: number, h: number, l: number, c: number): BARow => [t, o, h, l, c, o + 0.0001, h + 0.0001, l + 0.0001, c + 0.0001];
const T0 = Date.UTC(2024, 2, 4, 0, 0); // a Monday
const M15MS = 15 * 60_000;
const SIM = { exit: "tp1" as const, stopMode: "hard" as const, expiryH: 24, maxHoldH: 120, pipSize: 0.0001, slippagePips: 0, financingPipsPerNight: 0, minRr1: 1.5, m15Atr: () => 0.0005 };
const SHORT_PLAN = { side: "short" as const, kind: "PULLBACK" as const, entry: 1.101, zone: { low: 1.101, high: 1.1015 }, level: 1.1012, stop: 1.103, tp1: 1.095, tp2: null };

test("swing sim: when the stop and target share a bar, the stop is taken", () => {
  const rows = [bar(T0, 1.1, 1.1005, 1.0995, 1.1), bar(T0 + M15MS, 1.1, 1.1012, 1.0999, 1.101), bar(T0 + 2 * M15MS, 1.101, 1.104, 1.094, 1.1)];
  const out = simulateSwing(new BidAskSeries(rows), T0, SHORT_PLAN, { ...SIM, entryMode: "resting" });
  assert.equal(out.filled, true);
  assert.equal(out.exit, "stop");
  assert.ok(out.pips < 0);
});

test("swing sim: a confirmed entry fills at the next bar's open, never back at the zone", () => {
  const rows = [
    bar(T0, 1.1, 1.1005, 1.0995, 1.1),
    bar(T0 + M15MS, 1.1, 1.1013, 1.0999, 1.1008),
    bar(T0 + 2 * M15MS, 1.1009, 1.1014, 1.0998, 1.1),
    bar(T0 + 3 * M15MS, 1.0997, 1.0998, 1.094, 1.0945),
    bar(T0 + 4 * M15MS, 1.0945, 1.095, 1.0915, 1.092),
  ];
  const out = simulateSwing(new BidAskSeries(rows), T0, { ...SHORT_PLAN, tp1: 1.092 }, { ...SIM, entryMode: "confirm" });
  assert.equal(out.filled, true);
  assert.equal(out.fillPrice, 1.0997, "sell at the next bar's bid open");
  assert.equal(out.exit, "tp1");
});

test("swing sim: financing counts rollovers, Wednesday triple", () => {
  const rows: BARow[] = [];
  for (let i = 0; i < 96 * 4; i += 1) rows.push(bar(T0 + i * M15MS, 1.1, 1.1003, 1.0997, 1.1));
  const out = simulateSwing(new BidAskSeries(rows), T0, { side: "long", kind: "PULLBACK", entry: 1.1001, zone: null, level: 1.1, stop: 1.09, tp1: 1.12, tp2: null }, { ...SIM, entryMode: "resting", maxHoldH: 72, financingPipsPerNight: 1 });
  assert.equal(out.exit, "timeout");
  assert.equal(out.financingPips, 5, "Mon + Tue + Wed x3");
  assert.equal(swingStats([out]).fills, 1);
});


test("zone history: finds a visit from below, reads the prior trend, measures the move after", () => {
  const DAY = 86_400_000, HR = 3_600_000, T = Date.UTC(2024, 0, 1);
  // 40 daily candles rising steadily from 1.0500 to about 1.0890: an uptrend.
  const d1: MCCandle[] = Array.from({ length: 40 }, (_, k) => ({ time: T + k * DAY, open: 1.05 + k * 0.001, high: 1.0508 + k * 0.001, low: 1.0498 + k * 0.001, close: 1.0505 + k * 0.001, volume: 0 }));
  // Hourly path after day 40: 1.0850 (well below the zone), up into 1.0900–1.0905, then down to 1.0840.
  const start = T + 40 * DAY;
  const path = [...Array(24).fill(1.085), ...Array.from({ length: 10 }, (_, k) => 1.085 + (k + 1) * 0.0005), ...Array.from({ length: 150 }, (_, k) => Math.max(1.084, 1.09 - (k + 1) * 0.0002))];
  const bars: MCCandle[] = path.map((p, k) => ({ time: start + k * HR, open: p, high: p + 0.0002, low: p - 0.0002, close: p, volume: 0 }));
  const h = zoneHistory({ d1, bars, low: 1.09, high: 1.0905, side: "short", approach: "below", entry: 1.09, pipSize: 1e-4, now: start + path.length * HR });
  assert.equal(h.visits.length, 1, "one visit");
  const v = h.visits[0]!;
  assert.equal(v.trend, "up", "the 20 days before were rising");
  assert.ok(v.complete, "5 days of data after the visit");
  assert.ok(v.best >= 58 && v.best <= 62, `best move about 60 pips, got ${v.best}`);
  assert.ok(v.after5d > 0, "price ended below the sell entry");
  assert.equal(h.byTrend.up.visits, 1);
  // The same zone as a buy from above never fills: price never came down into it from above.
  const buy = zoneHistory({ d1, bars, low: 1.09, high: 1.0905, side: "long", approach: "above", entry: 1.0905, pipSize: 1e-4, now: start + path.length * HR });
  assert.equal(buy.visits.length, 0);
});
console.log(`\n${passed} market-control tests passed`);

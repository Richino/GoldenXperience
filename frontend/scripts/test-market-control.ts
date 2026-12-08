import assert from "node:assert/strict";

import { DEFAULT_MARKET_CONTROL_CONFIG as CFG } from "../src/lib/market-control/configuration";
import { CandleSeriesIndex, previousDayWeek } from "../src/lib/market-control/data-provider";
import { computeMarketControl, type MarketControlInput } from "../src/lib/market-control/engine";
import { confirmedSwings, structureEvents } from "../src/lib/market-control/market-structure";
import { analyzeTimeframe, classifyControl } from "../src/lib/market-control/timeframe-scoring";
import { analyzeTrendStrength } from "../src/lib/market-control/trend-strength";
import { generateSetups } from "../src/lib/market-control/trade-setup-generator";
import type { MCCandle, Timeframe } from "../src/lib/market-control/types";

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
    for (const s of [read.pullback, read.continuation]) {
      if (!s) continue;
      assert.ok((s.entry - s.stop) * d > 0, `${s.kind} stop on the wrong side`);
      assert.ok((s.tp1 - s.entry) * d > 0 && (s.tp2 - s.tp1) * d >= 0, `${s.kind} targets out of order`);
      assert.equal(s.orderType.startsWith(d > 0 ? "BUY" : "SELL"), true);
    }
  }
});

test("setups are deterministic", () => {
  const inp = input(0.0003, 41);
  const a = generateSetups({ result: computeMarketControl(inp), m15: inp.candles.M15, spread: 0 });
  const b = generateSetups({ result: computeMarketControl(inp), m15: inp.candles.M15, spread: 0 });
  assert.deepEqual(a, b);
});

console.log(`\n${passed} market-control tests passed`);

import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregate } from "../../../src/lib/quant-intraday-trend/candle-aggregation";
import { breakoutLevels } from "../../../src/lib/quant-intraday-trend/breakout-detector";
import { FX_BASELINE, FX_SWING } from "../../../src/lib/quant-intraday-trend/configuration";
import { efficiencyRatio } from "../../../src/lib/quant-intraday-trend/efficiency-ratio";
import { execute, financingTimes, swingCloseAt, type ExecutionInput } from "../../../src/lib/quant-intraday-trend/execution-simulator";
import { NoiseBands } from "../../../src/lib/quant-intraday-trend/noise-band";
import { sizePosition } from "../../../src/lib/quant-intraday-trend/position-sizing";
import { scan } from "../../../src/lib/quant-intraday-trend/signal-engine";
import { marketSessions, eligibleAt } from "../../../src/lib/quant-intraday-trend/session-manager";
import { seeded } from "../../../src/lib/quant-intraday-trend/statistical-validation";
import { MINUTE, type Bar, type Candle, type Signal } from "../../../src/lib/quant-intraday-trend/types";
import { chronological, EMBARGO } from "../../../src/lib/quant-intraday-trend/walk-forward";

const candle = (minute: number, open = 1.1, low = open, high = open): Candle => {
  const mid = { open, high, low, close: open };
  const shift = (delta: number) => ({
    open: open + delta, low: low + delta, high: high + delta, close: open + delta,
  });
  return { time: minute * MINUTE, mid, bid: shift(-0.00005), ask: shift(0.00005) };
};
function fixture(replacement: Candle[]) {
  const all = [...Array.from({ length: 5 }, (_, minute) => candle(minute)), ...replacement];
  const bars = aggregate(all, 5);
  const input: ExecutionInput = { candles: all, bars, financingTimes: [] };
  const signal: Signal = { time: 5 * MINUTE, bar: 0, direction: 1,
    session: { name: "London", start: 0, end: 8 * MINUTE },
    range: 0.001, stopDistance: 0.001, limitSpread: 0.0002 };
  return { input, signal };
}

test("efficiency is symmetric, bounded and zero for a flat path", () => {
  assert.equal(efficiencyRatio([1, 2, 3], 2, 2), 1);
  assert.equal(efficiencyRatio([3, 2, 1], 2, 2), 1);
  assert.equal(efficiencyRatio([2, 2, 2], 2, 2), 0);
  assert.equal(efficiencyRatio([1, 4, 1], 2, 2), 0);
  assert.ok(Number.isNaN(efficiencyRatio([1, 2], 1, 2)));
});

test("aggregation discards incomplete buckets and a breakout excludes its own candle", () => {
  const data = Array.from({ length: 15 }, (_, minute) => candle(minute, 1, 0.9, minute < 5 ? 1.2 : 1.4));
  data.splice(11, 1);
  const bars = aggregate(data, 5);
  assert.equal(bars.length, 2);
  assert.equal(bars[1].end, 10 * MINUTE);
  assert.deepEqual(breakoutLevels(bars, 1, 1), { high: 1.2, low: 0.9 });
});

test("noise uses the same minute slot in previous completed sessions only", () => {
  const bands = new NoiseBands();
  const s = (start: number) => ({ name: "London" as const, start, end: start + 60 * MINUTE });
  const b = (start: number, close: number): Bar => {
    const bar = candle(start / MINUTE, 100);
    return { ...bar, mid: { ...bar.mid, close }, end: start + 5 * MINUTE, firstMinute: 0, lastMinute: 4 };
  };
  assert.equal(bands.observe(s(0), b(0, 102), 1, 1, null), null);
  assert.equal(bands.observe(s(60 * MINUTE), b(60 * MINUTE, 140), 1, 1, null)?.upper, 102);
});

test("New York and London shift on their own DST calendars", () => {
  const start = (iso: string, name: string) => marketSessions(Date.parse(iso)).find(s => s.name === name)?.start;
  assert.equal(start("2026-03-06T15:00:00Z", "New York"), Date.parse("2026-03-06T13:00:00Z"));
  assert.equal(start("2026-03-09T15:00:00Z", "Overlap"), Date.parse("2026-03-09T12:00:00Z"));
  assert.equal(start("2026-03-09T15:00:00Z", "London"), Date.parse("2026-03-09T08:00:00Z"));
  assert.equal(start("2026-03-30T15:00:00Z", "London"), Date.parse("2026-03-30T07:00:00Z"));
  assert.equal(eligibleAt(Date.parse("2026-03-09T21:00:00Z"), false), false);
  assert.equal(eligibleAt(Date.parse("2026-03-09T13:40:00Z"), true), true);
});

test("a missing next minute rejects entry and a holdout boundary purges open trades", () => {
  const missing = fixture([candle(6), candle(7), candle(8)]);
  assert.equal(execute(missing.input, missing.signal, FX_BASELINE, 100_000, 9 * MINUTE), null);
  const open = fixture([candle(5), candle(6), candle(7), candle(8)]);
  assert.equal(execute(open.input, open.signal, FX_BASELINE, 100_000, 8 * MINUTE), null);
  const trade = execute(open.input, open.signal, FX_BASELINE, 100_000, 9 * MINUTE);
  assert.equal(trade?.exit, 8 * MINUTE);
  assert.ok(Math.abs(trade!.netR - -0.14) < 1e-8);
});

test("the stop wins ambiguous minutes and a gap fills at the executable opening quote", () => {
  const ambiguous = fixture([candle(5, 1.1, 1.095, 1.105), candle(8)]);
  const stop = execute(ambiguous.input, ambiguous.signal, { ...FX_BASELINE, exit: { kind: "target", multiple: 1 } }, 100_000, 9 * MINUTE);
  assert.equal(stop?.reason, "stop");
  const gap = fixture([candle(5), candle(6, 1.096), candle(8)]);
  const exited = execute(gap.input, gap.signal, FX_BASELINE, 100_000, 9 * MINUTE);
  assert.equal(exited?.reason, "stop");
  assert.ok(exited!.netR < -4);
});

test("an M1 trailing update cannot stop out in the same candle that set it", () => {
  const { input, signal } = fixture([candle(5, 1.1, 1.0998, 1.105), candle(6, 1.101), candle(8)]);
  const trade = execute(input, signal, { ...FX_BASELINE, exit: { kind: "trailing", multiplier: 3.5 } }, 100_000, 9 * MINUTE);
  assert.equal(trade?.reason, "stop");
  assert.equal(trade?.exit, 6 * MINUTE);
});

test("session-close-only rides through the original stop and can realize losses greater than 1R", () => {
  const { input, signal } = fixture([candle(5), candle(6, 1.096), candle(7, 1.098), candle(8, 1.097)]);
  const config = { ...FX_BASELINE, exit: { kind: "session-close-no-stop" as const } };
  const original = execute(input, signal, FX_BASELINE, 100_000, 9 * MINUTE);
  const noStop = execute(input, signal, config, 100_000, 9 * MINUTE);
  assert.equal(original?.reason, "stop");
  assert.equal(noStop?.reason, "close");
  assert.equal(noStop?.exit, 8 * MINUTE);
  assert.equal(noStop?.units, original?.units);
  assert.ok(noStop!.netR < -3);
  assert.ok(noStop!.maeR < noStop!.netR);
  assert.equal(execute(input, signal, config, 100_000, 8 * MINUTE), null);
});

test("the swing exit counts subsequent New York weekdays across the weekend and DST change", () => {
  const entry = Date.parse("2026-03-06T14:00:00Z");
  const time = Date.parse("2026-03-13T22:00:00Z");
  const marks = financingTimes([candle(entry / MINUTE), candle(time / MINUTE)]);
  assert.equal(swingCloseAt(marks, entry, 5), Date.parse("2026-03-13T20:55:00Z"));
  assert.equal(swingCloseAt(marks, Date.parse("2026-03-08T23:00:00Z"), 5), Date.parse("2026-03-13T20:55:00Z"));
  assert.equal(swingCloseAt(marks, entry, 6), Infinity);
});

test("the swing exit waits for a quote, carries financing to the fill and ignores stop levels", () => {
  const entry = Date.parse("2026-03-06T14:00:00Z");
  const exit = Date.parse("2026-03-09T21:05:00Z");
  const candles = [
    candle(entry / MINUTE, 1.1, 1.08), candle(exit / MINUTE),
  ];
  const bars: Bar[] = [{ ...candle(entry / MINUTE - 60), end: entry, firstMinute: -60, lastMinute: -1 }];
  const input = { bars, candles, financingTimes: financingTimes(candles) };
  const signal: Signal = { time: entry, bar: 0, direction: 1,
    session: { name: "New York", start: entry - 60 * MINUTE, end: entry + 60 * MINUTE },
    range: 0.001, stopDistance: 0.002, limitSpread: 0.0002 };
  const trade = execute(input, signal, { ...FX_SWING, exit: { kind: "swing-close", days: 1 }, slippagePips: 0 }, 100_000, exit + MINUTE);
  assert.equal(trade?.reason, "timed");
  assert.equal(trade?.exit, exit);
  assert.ok(trade!.maeR < -9);
  assert.ok(Math.abs(trade!.costsPips - 2) < 1e-8);
  assert.equal(execute(input, signal, FX_SWING, 100_000, exit + MINUTE), null);
});

test("sizing respects risk, margin, account currency and minimum lots", () => {
  const config = { ...FX_BASELINE, contractSize: 10, quoteToAccount: 2, unitStep: 1, minUnits: 1, marginRate: 0.2 };
  assert.equal(sizePosition(10_000, 1, 0.01, config), 250);
  assert.equal(sizePosition(10_000, 1, 0.0001, config), 2500);
  assert.equal(sizePosition(10_000, 1, 0.01, { ...config, minUnits: 251 }), 0);
});

test("chronological splits enforce embargoes and seeded draws reproduce", () => {
  const splits = chronological(Date.UTC(2021, 0, 1), Date.UTC(2026, 0, 1));
  assert.equal(splits.validation.from - splits.development.to, EMBARGO);
  assert.equal(splits.final.from - splits.validation.to, EMBARGO);
  const a = seeded(42), b = seeded(42);
  assert.deepEqual(Array.from({ length: 12 }, a), Array.from({ length: 12 }, b));
});

test("future candles cannot change previously emitted signals", () => {
  const from = Date.parse("2026-01-06T08:00:00Z") / MINUTE;
  const data = Array.from({ length: 240 }, (_, i) => candle(from + i, 1.1 + i * 0.00003));
  const config = { ...FX_BASELINE, omit: ["noise"] as const, breakout: 4 };
  const history = aggregate(data.slice(0, 160), 5);
  const first = scan({ bars: history }, config).signals;
  assert.ok(first.length > 0);
  const all = scan({ bars: aggregate(data, 5) }, config).signals;
  assert.deepEqual(all.slice(0, first.length), first);
});

import { clamp, mean } from "./math";
import type { MCCandle, StructureEvent, StructureResult, SwingPoint } from "./types";

/**
 * Confirmed swing pivots. A pivot at index i needs `reach` candles on each
 * side, so it only exists once candle i + reach has CLOSED. Nothing here reads
 * a candle after the last one passed in: no lookahead, no repainting.
 */
export function confirmedSwings(candles: MCCandle[], reach: number): SwingPoint[] {
  const out: SwingPoint[] = [];
  for (let i = reach; i < candles.length - reach; i += 1) {
    const c = candles[i]!;
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= reach && (isHigh || isLow); k += 1) {
      const before = candles[i - k]!;
      const after = candles[i + k]!;
      if (!(c.high > before.high && c.high >= after.high)) isHigh = false;
      if (!(c.low < before.low && c.low <= after.low)) isLow = false;
    }
    if (isHigh) out.push({ kind: "high", price: c.high, index: i, confirmedIndex: i + reach });
    if (isLow) out.push({ kind: "low", price: c.low, index: i, confirmedIndex: i + reach });
  }
  return out;
}

/**
 * Walk the candles once, tracking the latest swing high/low that was already
 * CONFIRMED at each bar. A close beyond it is a break: a break in the current
 * direction is a BOS, a break against it is a CHoCH. Each swing can be broken
 * once.
 */
export function structureEvents(candles: MCCandle[], swings: SwingPoint[]): { events: StructureEvent[]; state: "bullish" | "bearish" | "none" } {
  const events: StructureEvent[] = [];
  const byConfirm = [...swings].sort((a, b) => a.confirmedIndex - b.confirmedIndex);
  let cursor = 0;
  let activeHigh: SwingPoint | null = null;
  let activeLow: SwingPoint | null = null;
  let state: "bullish" | "bearish" | "none" = "none";
  for (let i = 0; i < candles.length; i += 1) {
    while (cursor < byConfirm.length && byConfirm[cursor]!.confirmedIndex <= i - 1) {
      const s = byConfirm[cursor]!;
      if (s.kind === "high") activeHigh = s;
      else activeLow = s;
      cursor += 1;
    }
    const close = candles[i]!.close;
    if (activeHigh && close > activeHigh.price) {
      events.push({ kind: state === "bearish" ? "CHOCH" : "BOS", direction: "bullish", index: i, level: activeHigh.price });
      state = "bullish";
      activeHigh = null;
    } else if (activeLow && close < activeLow.price) {
      events.push({ kind: state === "bullish" ? "CHOCH" : "BOS", direction: "bearish", index: i, level: activeLow.price });
      state = "bearish";
      activeLow = null;
    }
  }
  return { events, state };
}

/** (HH + HL - LH - LL) / comparisons over the last `count` swings of each kind. */
export function swingSequence(highs: SwingPoint[], lows: SwingPoint[], count = 4): number {
  const votes: number[] = [];
  const h = highs.slice(-count);
  const l = lows.slice(-count);
  for (let i = 1; i < h.length; i += 1) votes.push(h[i]!.price > h[i - 1]!.price ? 1 : h[i]!.price < h[i - 1]!.price ? -1 : 0);
  for (let i = 1; i < l.length; i += 1) votes.push(l[i]!.price > l[i - 1]!.price ? 1 : l[i]!.price < l[i - 1]!.price ? -1 : 0);
  return votes.length ? mean(votes) : 0;
}

export function analyzeStructure(candles: MCCandle[], reach: number, halfLife: number): StructureResult {
  const swings = confirmedSwings(candles, reach);
  const highs = swings.filter((s) => s.kind === "high");
  const lows = swings.filter((s) => s.kind === "low");
  const { events, state } = structureEvents(candles, swings);
  const last = events.at(-1) ?? null;
  const lastIndex = candles.length - 1;
  const barsSince = last ? lastIndex - last.index : null;

  const stateSign = state === "bullish" ? 1 : state === "bearish" ? -1 : 0;
  // A fresh break counts fully; it fades toward half weight as it ages,
  // because an old state is still the state until something breaks it.
  const recency = barsSince === null ? 0 : 0.5 + 0.5 * Math.pow(0.5, barsSince / Math.max(1, halfLife));

  const recent = events.slice(-6);
  const consistency = stateSign === 0 || !recent.length ? 0 : recent.filter((e) => (e.direction === "bullish" ? 1 : -1) === stateSign).length / recent.length;

  const sequence = swingSequence(highs, lows);
  const lastHigh = highs.at(-1);
  const lastLow = lows.at(-1);
  const close = candles[lastIndex]?.close ?? 0;
  let rangePosition = 0;
  if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
    rangePosition = clamp(((close - lastLow.price) / (lastHigh.price - lastLow.price)) * 2 - 1, -1.5, 1.5) / 1.5;
  }

  const statePart = stateSign * recency * (0.6 + 0.4 * consistency);
  const score = clamp(0.5 * statePart + 0.3 * sequence + 0.2 * rangePosition);
  return {
    score,
    state,
    lastEvent: last,
    barsSinceEvent: barsSince,
    swingHighs: highs,
    swingLows: lows,
    sequence,
    rangePosition,
    consistency,
    parts: { state: statePart, sequence, rangePosition, recency },
  };
}

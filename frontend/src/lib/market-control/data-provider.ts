import type { MarketControlConfig } from "./configuration";
import { upperIndex } from "./math";
import type { MCCandle, Timeframe } from "./types";

/** OANDA granularity for each engine timeframe. */
export const GRANULARITY: Record<Timeframe, string> = { D1: "D", H4: "H4", H1: "H1", M15: "M15" };

/** Count to request from the existing candle service: lookback plus warm-up. */
export function requestCount(config: MarketControlConfig, tf: Timeframe): number {
  return config.timeframes[tf].lookback + 30;
}

/** Adapt the app's candle shape (`time` ISO string) to the engine's. */
export function fromAppCandles(candles: Array<{ time: string; open: number; high: number; low: number; close: number; volume: number; complete?: boolean }>): { candles: MCCandle[]; forming: MCCandle | null } {
  const out: MCCandle[] = [];
  let forming: MCCandle | null = null;
  for (const c of candles) {
    const row = { time: Date.parse(c.time), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 };
    if (c.complete === false) forming = row;
    else out.push(row);
  }
  return { candles: out, forming };
}

/**
 * Time-indexed series for point-in-time slicing. `closeTimes[i]` is when
 * candle i stops changing; slicing "as of t" keeps only candles closed by t,
 * so no timeframe can leak a future bar into another.
 */
export class CandleSeriesIndex {
  readonly closeTimes: Float64Array;
  constructor(readonly candles: MCCandle[], durationMs: number) {
    this.closeTimes = new Float64Array(candles.length);
    for (let i = 0; i < candles.length; i += 1) {
      const next = candles[i + 1]?.time;
      // A D1 candle opening Sunday 17:00 NY closes at the next open at most;
      // using min(open + duration, next open) also handles weekend-shortened bars.
      this.closeTimes[i] = next !== undefined ? Math.min(candles[i]!.time + durationMs, next) : candles[i]!.time + durationMs;
    }
  }

  /** Index of the last candle closed at or before `t`, or -1. */
  lastClosedIndex(t: number): number {
    return upperIndex(this.closeTimes, t);
  }

  /** Up to `count` candles closed at or before `t`, oldest first. */
  closedAsOf(t: number, count: number): MCCandle[] {
    const end = this.lastClosedIndex(t);
    if (end < 0) return [];
    return this.candles.slice(Math.max(0, end - count + 1), end + 1);
  }
}

/** Previous completed day's and week's high/low from D1 candles (oldest first, all closed). */
export function previousDayWeek(d1: MCCandle[]): { prevDay: { high: number; low: number } | null; prevWeek: { high: number; low: number } | null } {
  const prevDay = d1.length ? { high: d1.at(-1)!.high, low: d1.at(-1)!.low } : null;
  // Week buckets keyed by the NY trading week (Sunday 17:00 NY opens it).
  // D1 opens are 17:00 NY = 21:00 or 22:00 UTC; shifting +7h lands every
  // trading day inside its UTC calendar day, then group by ISO-ish week start (Monday).
  const weekKey = (t: number) => {
    const d = new Date(t + 7 * 3_600_000);
    const day = (d.getUTCDay() + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  };
  if (!d1.length) return { prevDay, prevWeek: null };
  const currentWeek = weekKey(d1.at(-1)!.time + 24 * 3_600_000);
  let lastWeek = -1;
  let high = -Infinity;
  let low = Infinity;
  for (let i = d1.length - 1; i >= 0; i -= 1) {
    const k = weekKey(d1[i]!.time);
    if (k === currentWeek) continue;
    if (lastWeek === -1) lastWeek = k;
    if (k !== lastWeek) break;
    high = Math.max(high, d1[i]!.high);
    low = Math.min(low, d1[i]!.low);
  }
  return { prevDay, prevWeek: Number.isFinite(high) ? { high, low } : null };
}

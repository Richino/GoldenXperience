/**
 * Zone history: every past visit to a price zone, the trend going into each
 * visit, and how far price moved afterwards.
 *
 * A visit is price coming into the zone from the side a resting order fills
 * from (`approach`), after first being away by at least 0.4 × the daily range.
 * The trend at a visit uses only the 20 daily candles closed before it:
 * smoothness = |net move| / sum of daily moves; under 0.2 is sideways,
 * otherwise up or down by the net move. Moves are measured from `entry` in
 * pips, positive when price went the trade's way (`side`). Mid prices; no
 * spread, stop or financing: this describes price, not a trade's result.
 */
import type { MCCandle } from "./types";

export type ZoneTrend = "up" | "down" | "sideways";

export interface ZoneHistoryInput {
  d1: MCCandle[];
  /** Intraday candles to find visits and measure moves (H1 is enough). */
  bars: MCCandle[];
  low: number;
  high: number;
  /** Direction of the trade: "short" counts moves down as your way. */
  side: "long" | "short";
  /** Where price comes from to fill the order: below for a sell limit or buy stop. */
  approach: "below" | "above";
  /** Price the moves are measured from. */
  entry: number;
  pipSize: number;
  /** Time of the read; also the "now" trend. */
  now: number;
}

export interface ZoneVisit {
  time: number;
  trend: ZoneTrend;
  /** Net move over the 20 days before, in pips. */
  move20: number;
  /** Best move your way and worst move against you within 5 days, in pips (both ≥ 0). */
  best: number;
  worst: number;
  after1d: number;
  after3d: number;
  after5d: number;
  /** False when fewer than 5 days have passed since the visit. */
  complete: boolean;
}

export interface ZoneTrendStats {
  visits: number;
  /** Share of visits where price was your way after 5 days. */
  yourWay5d: number;
  avgBest: number;
  avgWorst: number;
  avgAfter1d: number;
  avgAfter5d: number;
  medianAfter5d: number;
}

export interface ZoneHistory {
  from: number;
  to: number;
  visits: ZoneVisit[];
  /** Over visits with a full 5 days after them. */
  all: ZoneTrendStats;
  byTrend: Record<ZoneTrend, ZoneTrendStats>;
  now: { trend: ZoneTrend; move20: number };
}

const H = 3_600_000;
const DAY = 24 * H;
const TREND_DAYS = 20;
const SIDEWAYS_BELOW = 0.2;
const AWAY_ADR = 0.4;
const AWAY_MIN_PIPS = 15;

/** Trend and daily range from the daily candles closed before `t`. */
function makeTrendReader(d1: MCCandle[], pipSize: number) {
  const closes = d1.map((d) => d.time + DAY);
  return (t: number): { trend: ZoneTrend; move20: number; adr: number } | null => {
    // Last daily candle closed at or before t (binary search).
    let lo = 0, hi = closes.length - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (closes[mid]! <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx < TREND_DAYS) return null;
    const first = d1[idx - TREND_DAYS]!, last = d1[idx]!;
    const net = last.close - first.close;
    let path = 0;
    for (let k = idx - TREND_DAYS + 1; k <= idx; k++) path += Math.abs(d1[k]!.close - d1[k - 1]!.close);
    const eff = path > 0 ? Math.abs(net) / path : 0;
    let range = 0;
    for (let k = idx - 13; k <= idx; k++) range += d1[k]!.high - d1[k]!.low;
    return { trend: eff < SIDEWAYS_BELOW ? "sideways" : net > 0 ? "up" : "down", move20: Math.round(net / pipSize), adr: range / 14 };
  };
}

function stats(list: ZoneVisit[]): ZoneTrendStats {
  if (!list.length) return { visits: 0, yourWay5d: 0, avgBest: 0, avgWorst: 0, avgAfter1d: 0, avgAfter5d: 0, medianAfter5d: 0 };
  const avg = (k: keyof ZoneVisit) => Math.round(list.reduce((s, v) => s + (v[k] as number), 0) / list.length);
  const sorted = list.map((v) => v.after5d).sort((a, b) => a - b);
  return {
    visits: list.length,
    yourWay5d: list.filter((v) => v.after5d > 0).length / list.length,
    avgBest: avg("best"),
    avgWorst: avg("worst"),
    avgAfter1d: avg("after1d"),
    avgAfter5d: avg("after5d"),
    medianAfter5d: sorted[sorted.length >> 1]!,
  };
}

export function zoneHistory(input: ZoneHistoryInput): ZoneHistory {
  const { d1, bars, low, high, side, approach, entry, pipSize, now } = input;
  const read = makeTrendReader(d1, pipSize);
  const dir = side === "long" ? 1 : -1;
  const pips = (x: number) => Math.round(x / pipSize);
  const past = bars.filter((b) => b.time < now);

  const visits: ZoneVisit[] = [];
  let armed = false;
  for (let i = 0; i < past.length; i++) {
    const b = past[i]!;
    if (!armed) {
      const away = approach === "below" ? low - b.high : b.low - high;
      if (away > AWAY_MIN_PIPS * pipSize) {
        const ctx = read(b.time);
        if (ctx && away >= AWAY_ADR * ctx.adr) armed = true;
      }
      continue;
    }
    if (b.high < low || b.low > high) continue;
    armed = false;
    const ctx = read(b.time);
    if (!ctx) continue;
    let best = 0, worst = 0, a1 = 0, a3 = 0, a5 = 0;
    for (let k = i; k < past.length && past[k]!.time < b.time + 5 * DAY; k++) {
      const c = past[k]!;
      best = Math.max(best, dir * ((dir > 0 ? c.high : c.low) - entry));
      worst = Math.max(worst, -dir * ((dir > 0 ? c.low : c.high) - entry));
      const move = dir * (c.close - entry);
      if (c.time < b.time + DAY) a1 = move;
      if (c.time < b.time + 3 * DAY) a3 = move;
      a5 = move;
    }
    visits.push({
      time: b.time, trend: ctx.trend, move20: ctx.move20,
      best: pips(best), worst: pips(worst), after1d: pips(a1), after3d: pips(a3), after5d: pips(a5),
      // The data runs past the 5-day window (a window ending on a weekend is still complete).
      complete: past.at(-1)!.time >= b.time + 5 * DAY,
    });
  }

  const done = visits.filter((v) => v.complete);
  const current = read(now);
  return {
    from: past[0]?.time ?? now,
    to: past.at(-1)?.time ?? now,
    visits,
    all: stats(done),
    byTrend: { up: stats(done.filter((v) => v.trend === "up")), down: stats(done.filter((v) => v.trend === "down")), sideways: stats(done.filter((v) => v.trend === "sideways")) },
    now: current ? { trend: current.trend, move20: current.move20 } : { trend: "sideways", move20: 0 },
  };
}

import type { BidAskSeries } from "./backtesting";

/**
 * Swing trade simulation on M15 bid/ask bars. Pure; no I/O.
 *
 * Execution assumptions (all conservative):
 * - Orders start on the first bar opening after the decision time t.
 * - Buys fill and exit on the ask/bid as a broker would; stop orders and
 *   market entries pay slippage, limit orders fill at the limit or better.
 * - When the stop and a target are both touched inside one bar, the stop
 *   is taken first. On the fill bar, only the stop is checked.
 * - A confirmation entry waits for a CLOSED M15 candle and enters at the
 *   NEXT bar's open, then recalculates reward/risk from the real fill and
 *   skips the trade if it no longer meets the minimum.
 * - Financing: a flat cost per position per rollover (21:00 UTC),
 *   tripled on Wednesday, charged on whatever size is still open.
 */

export interface SwingPlan {
  side: "long" | "short";
  kind: "PULLBACK" | "CONTINUATION";
  /** Resting order price (limit for pullbacks, stop for breakouts). */
  entry: number;
  zone: { low: number; high: number } | null;
  /** Level a breakout must close beyond (continuations). */
  level: number;
  stop: number;
  tp1: number;
  tp2: number | null;
}

export interface SwingSimOptions {
  entryMode: "resting" | "confirm";
  exit: "tp1" | "tp2" | "partial";
  stopMode: "hard" | "none";
  expiryH: number;
  maxHoldH: number;
  pipSize: number;
  slippagePips: number;
  financingPipsPerNight: number;
  /** Confirmation entries are skipped below this reward/risk to TP1 from the real fill. */
  minRr1: number;
  /** M15 ATR (price units) at a bar index, for the "strong candle" test. */
  m15Atr: (i: number) => number;
}

export interface SwingTrade {
  filled: boolean;
  /** Why an unfilled order ended. */
  missed?: "expired" | "cancelled" | "rr_too_low" | "no_data";
  setupT: number;
  fillT: number;
  endT: number;
  fillPrice: number;
  /** Net result after spread, slippage and financing. */
  pips: number;
  /** Net result in units of the initial risk (|fill - stop|). */
  r: number;
  riskPips: number;
  financingPips: number;
  exit: "stop" | "tp1" | "tp2" | "timeout" | "breakeven" | "none";
  touchedTp1: boolean;
  touchedTp2: boolean;
  maePips: number;
  holdH: number;
}

const ROLL_HOUR_UTC = 21;

function rollovers(from: number, to: number): number {
  let n = 0;
  const first = new Date(from);
  first.setUTCHours(ROLL_HOUR_UTC, 0, 0, 0);
  let t = first.getTime() <= from ? first.getTime() + 86_400_000 : first.getTime();
  for (; t <= to; t += 86_400_000) {
    const day = new Date(t).getUTCDay();
    if (day === 6 || day === 0) continue;
    n += day === 3 ? 3 : 1;
  }
  return n;
}

export function simulateSwing(ba: BidAskSeries, t: number, plan: SwingPlan, o: SwingSimOptions): SwingTrade {
  const long = plan.side === "long";
  const d = long ? 1 : -1;
  const pip = o.pipSize;
  const slip = o.slippagePips * pip;
  const base: SwingTrade = { filled: false, setupT: t, fillT: 0, endT: t, fillPrice: 0, pips: 0, r: 0, riskPips: 0, financingPips: 0, exit: "none", touchedTp1: false, touchedTp2: false, maePips: 0, holdH: 0 };
  const start = ba.firstAtOrAfter(t);
  if (start >= ba.rows.length) return { ...base, missed: "no_data" };
  const expiry = t + o.expiryH * 3_600_000;

  // ---------- Entry ----------
  let fill = Number.NaN;
  let i = start;
  let touched = false;
  for (; i < ba.rows.length; i += 1) {
    const r = ba.rows[i]!;
    if (r[0] >= expiry) return { ...base, endT: r[0], missed: "expired" };
    const [, bo, bh, bl, bc, ao, ah, al, ac] = r;
    const mo = (bo + ao) / 2;
    const mh = (bh + ah) / 2;
    const ml = (bl + al) / 2;
    const mc = (bc + ac) / 2;
    if (o.entryMode === "resting") {
      if (plan.kind === "PULLBACK") {
        if (long && al <= plan.entry) fill = Math.min(plan.entry, ao);
        else if (!long && bh >= plan.entry) fill = Math.max(plan.entry, bo);
      } else if (long && ah >= plan.entry) fill = Math.max(plan.entry, ao) + slip;
      else if (!long && bl <= plan.entry) fill = Math.min(plan.entry, bo) - slip;
      if (Number.isFinite(fill)) break;
      continue;
    }
    // Confirmation: cancel on a close past the stop before entry.
    if ((mc - plan.stop) * d <= 0) return { ...base, endT: r[0], missed: "cancelled" };
    let confirmed = false;
    const body = (mc - mo) * d;
    const range = mh - ml;
    const atrNow = o.m15Atr(i);
    if (plan.kind === "PULLBACK" && plan.zone) {
      if (ml <= plan.zone.high && mh >= plan.zone.low) touched = true;
      if (touched && body > 0) {
        const wick = long ? Math.min(mo, mc) - ml : mh - Math.max(mo, mc);
        const prev = ba.rows[i - 1];
        const prevExtreme = prev ? (long ? (prev[2] + prev[6]) / 2 : (prev[3] + prev[7]) / 2) : Number.NaN;
        confirmed = (range > 0 && wick / range >= 0.4) || (atrNow > 0 && body >= 0.6 * atrNow) || (Number.isFinite(prevExtreme) && (mc - prevExtreme) * d > 0);
      }
    } else if (plan.kind === "CONTINUATION") {
      confirmed = (mc - plan.level) * d > 0 && body > 0 && atrNow > 0 && body >= 0.6 * atrNow;
    }
    if (!confirmed) continue;
    const next = ba.rows[i + 1];
    if (!next) return { ...base, missed: "no_data" };
    const px = long ? next[5] + slip : next[1] - slip;
    const riskNow = Math.abs(px - plan.stop);
    const spreadNow = next[5] - next[1];
    const rr = (Math.abs(plan.tp1 - px) - spreadNow - 2 * slip) / (riskNow + spreadNow);
    if ((plan.tp1 - px) * d <= 0 || (px - plan.stop) * d <= 0 || rr < o.minRr1) {
      // Price ran away from the plan: no retroactive fill at the original level.
      if (plan.kind === "CONTINUATION") return { ...base, endT: next[0], missed: "rr_too_low" };
      touched = false;
      continue;
    }
    fill = px;
    i += 1;
    break;
  }
  if (!Number.isFinite(fill)) return { ...base, missed: "expired" };

  // ---------- Management ----------
  const fillT = ba.rows[i]![0];
  const riskPips = Math.abs(fill - plan.stop) / pip;
  const until = fillT + o.maxHoldH * 3_600_000;
  const tp2 = plan.tp2;
  const wantTp2 = o.exit !== "tp1" && tp2 !== null;
  let size = 1;
  let realized = 0;
  let stop = plan.stop;
  let worst = 0;
  let touchedTp1 = false;
  let touchedTp2 = false;
  let financing = 0;
  let lastT = fillT;
  const move = (px: number) => (long ? px - fill : fill - px) / pip;
  const finish = (px: number, exit: SwingTrade["exit"], endT: number): SwingTrade => {
    realized += size * move(px);
    financing += size * rollovers(lastT, endT) * o.financingPipsPerNight;
    const pips = realized - financing;
    return { ...base, filled: true, fillT, endT, fillPrice: fill, pips, r: riskPips > 0 ? pips / riskPips : 0, riskPips, financingPips: financing, exit, touchedTp1, touchedTp2, maePips: worst / pip, holdH: (endT - fillT) / 3_600_000 };
  };
  for (let k = i; k < ba.rows.length; k += 1) {
    const r = ba.rows[k]!;
    const [, bo, bh, bl, bc, ao, ah, al, ac] = r;
    worst = Math.max(worst, long ? fill - bl : ah - fill);
    const stopHit = o.stopMode === "hard" && (long ? bl <= stop : ah >= stop);
    if (stopHit) {
      const px = long ? Math.min(stop, k > i ? bo : stop) - slip : Math.max(stop, k > i ? ao : stop) + slip;
      return finish(px, size < 1 ? "breakeven" : "stop", r[0]);
    }
    if (k === i) continue;
    const hit = (lvl: number) => (long ? bh >= lvl : al <= lvl);
    if (hit(plan.tp1)) touchedTp1 = true;
    if (tp2 !== null && hit(tp2)) touchedTp2 = true;
    if (o.exit === "tp1" || !wantTp2) {
      if (touchedTp1) return finish(plan.tp1, "tp1", r[0]);
    } else if (o.exit === "tp2") {
      if (touchedTp2) return finish(tp2!, "tp2", r[0]);
    } else {
      if (touchedTp2) {
        if (size === 1) {
          realized += 0.5 * move(plan.tp1);
          size = 0.5;
        }
        return finish(tp2!, "tp2", r[0]);
      }
      if (touchedTp1 && size === 1) {
        // Half off at TP1; the rest moves its stop to the entry.
        financing += size * rollovers(lastT, r[0]) * o.financingPipsPerNight;
        lastT = r[0];
        realized += 0.5 * move(plan.tp1);
        size = 0.5;
        stop = fill;
      }
    }
    if (r[0] + 15 * 60_000 >= until) return finish(long ? bc - slip : ac + slip, "timeout", r[0]);
  }
  return { ...base, missed: "no_data" };
}

export interface SwingStats {
  opportunities: number;
  fills: number;
  fillRate: number;
  winRate: number;
  expectancyPips: number;
  expectancyR: number;
  profitFactor: number;
  avgWinPips: number;
  avgLossPips: number;
  maxDrawdownPips: number;
  maxDrawdownR: number;
  worstLossPips: number;
  maxConsecutiveLosses: number;
  avgHoldH: number;
  tp1Rate: number;
  tp2Rate: number;
  stopRate: number;
  timeoutRate: number;
  maeP50: number;
  maeP90: number;
  maeMax: number;
  avgFinancingPips: number;
}

const q = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : 0);

/** Every percentage's denominator: fillRate over orders placed; all others over filled trades. */
export function swingStats(trades: SwingTrade[]): SwingStats {
  const f = trades.filter((t) => t.filled);
  const n = f.length;
  const pips = f.map((t) => t.pips);
  const wins = pips.filter((p) => p > 0);
  const losses = pips.filter((p) => p <= 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const dd = (xs: number[]) => {
    let eq = 0;
    let peak = 0;
    let m = 0;
    for (const x of xs) {
      eq += x;
      peak = Math.max(peak, eq);
      m = Math.max(m, peak - eq);
    }
    return m;
  };
  let streak = 0;
  let maxStreak = 0;
  for (const p of pips) {
    streak = p <= 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const mae = f.map((t) => t.maePips).sort((a, b) => a - b);
  return {
    opportunities: trades.length,
    fills: n,
    fillRate: trades.length ? n / trades.length : 0,
    winRate: n ? wins.length / n : 0,
    expectancyPips: n ? sum(pips) / n : 0,
    expectancyR: n ? sum(f.map((t) => t.r)) / n : 0,
    profitFactor: losses.length ? sum(wins) / -sum(losses) : wins.length ? Infinity : 0,
    avgWinPips: wins.length ? sum(wins) / wins.length : 0,
    avgLossPips: losses.length ? sum(losses) / losses.length : 0,
    maxDrawdownPips: dd(pips),
    maxDrawdownR: dd(f.map((t) => t.r)),
    worstLossPips: losses.length ? Math.min(...losses) : 0,
    maxConsecutiveLosses: maxStreak,
    avgHoldH: n ? sum(f.map((t) => t.holdH)) / n : 0,
    tp1Rate: n ? f.filter((t) => t.touchedTp1).length / n : 0,
    tp2Rate: n ? f.filter((t) => t.touchedTp2).length / n : 0,
    stopRate: n ? f.filter((t) => t.exit === "stop").length / n : 0,
    timeoutRate: n ? f.filter((t) => t.exit === "timeout").length / n : 0,
    maeP50: q(mae, 0.5),
    maeP90: q(mae, 0.9),
    maeMax: mae.at(-1) ?? 0,
    avgFinancingPips: n ? sum(f.map((t) => t.financingPips)) / n : 0,
  };
}

export function sessionOf(t: number): "Asia" | "London" | "Overlap" | "New York" {
  const h = new Date(t).getUTCHours();
  if (h >= 7 && h < 12) return "London";
  if (h >= 12 && h < 16) return "Overlap";
  if (h >= 16 && h < 21) return "New York";
  return "Asia";
}

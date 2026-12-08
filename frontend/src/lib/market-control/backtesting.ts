import { upperIndex } from "./math";

/**
 * Pure backtest helpers: forward labels on executable bid/ask, metrics,
 * chronological splits and walk-forward selection. No I/O.
 *
 * Timing contract: a decision at time t only uses candles closed by t
 * (CandleSeriesIndex.closedAsOf). Execution is the NEXT M15 bar's open on
 * the executable side (ask to buy, bid to sell). Exit is the M15 close at
 * t + horizon on the opposite side. Slippage is charged on both legs.
 */

/** M15 bid/ask rows: [openTime, bo, bh, bl, bc, ao, ah, al, ac]. */
export type BARow = [number, number, number, number, number, number, number, number, number];

export interface ForwardLabel {
  horizonH: number;
  /** Mid move from decision to horizon (price units); sign = actual direction. */
  midMove: number;
  /** Net pips for a long / short held to the horizon after spread + slippage. */
  longNetPips: number;
  shortNetPips: number;
  /** Excursions in pips on the executable side. */
  longMfe: number;
  longMae: number;
  shortMfe: number;
  shortMae: number;
}

const M15 = 15 * 60_000;

export class BidAskSeries {
  readonly opens: Float64Array;
  constructor(readonly rows: BARow[]) {
    this.opens = Float64Array.from(rows.map((r) => r[0]));
  }
  /** Index of the first bar opening at or after t. */
  firstAtOrAfter(t: number): number {
    const i = upperIndex(this.opens, t - 1);
    return i + 1;
  }
  /** Last closed bar's mid and spread at t. */
  quoteAt(t: number): { mid: number; spread: number } | null {
    const i = upperIndex(this.opens, t - M15);
    if (i < 0) return null;
    const r = this.rows[i]!;
    return { mid: (r[4] + r[8]) / 2, spread: r[8] - r[4] };
  }
  spreadsBefore(t: number, count: number): number[] {
    const i = upperIndex(this.opens, t - M15);
    const out: number[] = [];
    for (let k = Math.max(0, i - count + 1); k <= i; k += 1) out.push(this.rows[k]![8] - this.rows[k]![4]);
    return out;
  }
}

export function labelForward(ba: BidAskSeries, t: number, horizonH: number, pipSize: number, slippagePips: number): ForwardLabel | null {
  const entryI = ba.firstAtOrAfter(t);
  const start = ba.rows[entryI];
  // Entry bar must open within 3 days (weekend gaps allowed, data holes not).
  if (!start || start[0] - t > 3 * 86_400_000) return null;
  const exitT = t + horizonH * 3_600_000;
  const exitI = upperIndex(ba.opens, exitT - M15);
  if (exitI < entryI) return null;
  const exitRow = ba.rows[exitI]!;
  // The exit bar must close within 3 days of the target (no silent long holes).
  if (exitT - (exitRow[0] + M15) > 3 * 86_400_000) return null;
  if (exitI === ba.rows.length - 1 && exitRow[0] + M15 < exitT) return null;

  const slip = slippagePips * pipSize;
  const askIn = start[5] + slip;
  const bidIn = start[1] - slip;
  const bidOut = exitRow[4] - slip;
  const askOut = exitRow[8] + slip;
  const before = ba.quoteAt(t);
  const midNow = before?.mid ?? (start[1] + start[5]) / 2;
  const midMove = (exitRow[4] + exitRow[8]) / 2 - midNow;

  let maxBidHigh = -Infinity;
  let minBidLow = Infinity;
  let maxAskHigh = -Infinity;
  let minAskLow = Infinity;
  for (let i = entryI; i <= exitI; i += 1) {
    const r = ba.rows[i]!;
    if (r[2] > maxBidHigh) maxBidHigh = r[2];
    if (r[3] < minBidLow) minBidLow = r[3];
    if (r[6] > maxAskHigh) maxAskHigh = r[6];
    if (r[7] < minAskLow) minAskLow = r[7];
  }
  return {
    horizonH,
    midMove,
    longNetPips: (bidOut - askIn) / pipSize,
    shortNetPips: (bidIn - askOut) / pipSize,
    longMfe: (maxBidHigh - askIn) / pipSize,
    longMae: (askIn - minBidLow) / pipSize,
    shortMfe: (bidIn - minAskLow) / pipSize,
    shortMae: (maxAskHigh - bidIn) / pipSize,
  };
}

export type Dir = 1 | -1 | 0;

export interface Sample {
  t: number;
  pred: Dir;
  label: ForwardLabel;
}

export interface DirectionMetrics {
  n: number;
  signals: number;
  signalFrequency: number;
  accuracy: number;
  balancedAccuracy: number;
  /** z of accuracy vs 50%, using an overlap-adjusted effective sample size. */
  z: number;
  longShare: number;
}

/**
 * Accuracy over rows with a prediction and a non-zero move. Consecutive
 * decisions every `stepH` hours with an `horizonH` horizon overlap, so the
 * effective n is divided by horizon/step for the z-score.
 */
export function directionMetrics(samples: Sample[], horizonH: number, stepH: number): DirectionMetrics {
  let signals = 0;
  let correct = 0;
  let upN = 0;
  let upHit = 0;
  let downN = 0;
  let downHit = 0;
  let longs = 0;
  for (const s of samples) {
    if (s.pred === 0 || s.label.midMove === 0) continue;
    signals += 1;
    const actual = s.label.midMove > 0 ? 1 : -1;
    if (s.pred === 1) longs += 1;
    if (actual === 1) {
      upN += 1;
      if (s.pred === 1) upHit += 1;
    } else {
      downN += 1;
      if (s.pred === -1) downHit += 1;
    }
    if (s.pred === actual) correct += 1;
  }
  const accuracy = signals ? correct / signals : 0;
  const balancedAccuracy = upN && downN ? 0.5 * (upHit / upN + downHit / downN) : 0;
  const effN = signals / Math.max(1, horizonH / stepH);
  const z = effN > 0 ? (accuracy - 0.5) / Math.sqrt(0.25 / effN) : 0;
  return { n: samples.length, signals, signalFrequency: samples.length ? signals / samples.length : 0, accuracy, balancedAccuracy, z, longShare: signals ? longs / signals : 0 };
}

export interface TradeMetrics {
  trades: number;
  winRate: number;
  expectancyPips: number;
  grossExpectancyPips: number;
  profitFactor: number;
  maxDrawdownPips: number;
  totalPips: number;
  avgMfe: number;
  avgMae: number;
}

/**
 * Non-overlapping hold-to-horizon trades: after entering, the next signal is
 * only taken once the previous trade has exited. `spreadPips` per row lets the
 * gross expectancy (before costs) be reported next to the net.
 */
export function tradeMetrics(samples: Sample[], horizonH: number, costPips: (s: Sample) => number): TradeMetrics {
  let freeAt = -Infinity;
  const pnl: number[] = [];
  const gross: number[] = [];
  let mfe = 0;
  let mae = 0;
  for (const s of samples) {
    if (s.pred === 0 || s.t < freeAt) continue;
    const net = s.pred === 1 ? s.label.longNetPips : s.label.shortNetPips;
    pnl.push(net);
    gross.push(net + costPips(s));
    mfe += s.pred === 1 ? s.label.longMfe : s.label.shortMfe;
    mae += s.pred === 1 ? s.label.longMae : s.label.shortMae;
    freeAt = s.t + horizonH * 3_600_000;
  }
  const wins = pnl.filter((p) => p > 0);
  const losses = pnl.filter((p) => p <= 0);
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = -losses.reduce((a, b) => a + b, 0);
  let equity = 0;
  let peak = 0;
  let dd = 0;
  for (const p of pnl) {
    equity += p;
    peak = Math.max(peak, equity);
    dd = Math.max(dd, peak - equity);
  }
  const n = pnl.length;
  return {
    trades: n,
    winRate: n ? wins.length / n : 0,
    expectancyPips: n ? equity / n : 0,
    grossExpectancyPips: n ? gross.reduce((a, b) => a + b, 0) / n : 0,
    profitFactor: sumL > 0 ? sumW / sumL : sumW > 0 ? Infinity : 0,
    maxDrawdownPips: dd,
    totalPips: equity,
    avgMfe: n ? mfe / n : 0,
    avgMae: n ? mae / n : 0,
  };
}

export interface Split {
  name: "train" | "validation" | "test";
  from: number;
  to: number;
}

/** Rows whose decision AND horizon end fall inside the split (purged boundaries). */
export function inSplit<T extends { t: number }>(rows: T[], split: Split, horizonH: number): T[] {
  return rows.filter((r) => r.t >= split.from && r.t + horizonH * 3_600_000 <= split.to);
}

export interface OrderPlan {
  side: "long" | "short";
  orderType: "BUY_LIMIT" | "SELL_LIMIT" | "BUY_STOP" | "SELL_STOP";
  entry: number;
  /** The structural invalidation level. Used as a stop only when stopMode is "hard" or "close". */
  stop: number;
  target: number;
}

/**
 * hard: a resting stop order at `stop`.
 * close: no stop order; exit at the 15m close if it closes beyond `stop` (a mental stop).
 * none: no stop at all; exit at the target or when the hold time runs out.
 */
export type StopMode = "hard" | "close" | "none";

export interface OrderOutcome {
  filled: boolean;
  /** Result in units of |entry - stop| (the structural risk), after spread and slippage. */
  r: number;
  /** Result in pips after spread and slippage. */
  pips: number;
  /** Worst open loss while the trade was on, in pips (>= 0). */
  maePips: number;
  exit: "target" | "stop" | "timeout" | "expired";
  /** When the order filled or expired (ms). */
  endT: number;
}

/**
 * Pending order on executable prices from the next M15 bar after `t`.
 * Buys fill and exit on the ask/bid as a broker would. If a hard stop and the
 * target are both touched inside one bar, the stop is assumed first.
 */
export function simulateOrder(
  ba: BidAskSeries,
  t: number,
  plan: OrderPlan,
  opts: { expiryH: number; maxHoldH: number; pipSize: number; slippagePips: number; stopMode?: StopMode },
): OrderOutcome | null {
  const mode = opts.stopMode ?? "hard";
  const start = ba.firstAtOrAfter(t);
  if (start >= ba.rows.length) return null;
  const long = plan.side === "long";
  const slip = opts.slippagePips * opts.pipSize;
  const risk = Math.abs(plan.entry - plan.stop);
  if (!(risk > 0)) return null;
  const expiry = t + opts.expiryH * 3_600_000;
  let fill = Number.NaN;
  let fillT = 0;
  let i = start;
  for (; i < ba.rows.length; i += 1) {
    const r = ba.rows[i]!;
    if (r[0] >= expiry) return { filled: false, r: 0, pips: 0, maePips: 0, exit: "expired", endT: r[0] };
    const [, bo, bh, bl, , ao, ah, al] = r;
    if (plan.orderType === "BUY_LIMIT" && al <= plan.entry) fill = Math.min(plan.entry, ao);
    else if (plan.orderType === "BUY_STOP" && ah >= plan.entry) fill = Math.max(plan.entry, ao) + slip;
    else if (plan.orderType === "SELL_LIMIT" && bh >= plan.entry) fill = Math.max(plan.entry, bo);
    else if (plan.orderType === "SELL_STOP" && bl <= plan.entry) fill = Math.min(plan.entry, bo) - slip;
    if (Number.isFinite(fill)) {
      fillT = r[0];
      break;
    }
  }
  if (!Number.isFinite(fill)) return null;
  const until = fillT + opts.maxHoldH * 3_600_000;
  let worst = 0;
  const done = (px: number, exit: OrderOutcome["exit"], endT: number): OrderOutcome => {
    const move = long ? px - fill : fill - px;
    return { filled: true, r: move / risk, pips: move / opts.pipSize, maePips: worst / opts.pipSize, exit, endT };
  };
  for (let k = i; k < ba.rows.length; k += 1) {
    const r = ba.rows[k]!;
    const [, bo, bh, bl, bc, ao, ah, al, ac] = r;
    // Open loss is marked on the side the trade would close on.
    worst = Math.max(worst, long ? fill - bl : ah - fill);
    if (mode === "hard" && (long ? bl <= plan.stop : ah >= plan.stop)) {
      // A bar that opens beyond the stop (gap) fills at its open, not the stop.
      const px = long ? Math.min(plan.stop, k > i ? bo : plan.stop) - slip : Math.max(plan.stop, k > i ? ao : plan.stop) + slip;
      return done(px, "stop", r[0]);
    }
    if (long ? bh >= plan.target : al <= plan.target) return done(plan.target, "target", r[0]);
    if (mode === "close" && (long ? bc < plan.stop : ac > plan.stop)) return done(long ? bc - slip : ac + slip, "stop", r[0]);
    if (r[0] + 15 * 60_000 >= until) return done(long ? bc - slip : ac + slip, "timeout", r[0]);
  }
  return null;
}

export interface SetupStats {
  orders: number;
  fills: number;
  fillRate: number;
  winRate: number;
  avgR: number;
  profitFactor: number;
  totalR: number;
  maxDrawdownR: number;
  avgPips: number;
  totalPips: number;
  maxDrawdownPips: number;
  /** Median, 90th percentile and worst open loss per trade, in pips. */
  maeP50: number;
  maeP90: number;
  maeMax: number;
  /** Average loss of the losing trades, in pips. */
  avgLossPips: number;
}

const quantile = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0);

export function setupStats(outcomes: OrderOutcome[]): SetupStats {
  const filled = outcomes.filter((o) => o.filled);
  const rs = filled.map((o) => o.r);
  const pips = filled.map((o) => o.pips);
  const winSum = pips.filter((p) => p > 0).reduce((a, b) => a + b, 0);
  const losses = pips.filter((p) => p <= 0);
  const lossSum = -losses.reduce((a, b) => a + b, 0);
  const drawdown = (xs: number[]) => {
    let eq = 0;
    let peak = 0;
    let dd = 0;
    for (const x of xs) {
      eq += x;
      peak = Math.max(peak, eq);
      dd = Math.max(dd, peak - eq);
    }
    return { eq, dd };
  };
  const rd = drawdown(rs);
  const pd = drawdown(pips);
  const mae = filled.map((o) => o.maePips).sort((a, b) => a - b);
  const n = filled.length;
  return {
    orders: outcomes.length,
    fills: n,
    fillRate: outcomes.length ? n / outcomes.length : 0,
    winRate: n ? pips.filter((p) => p > 0).length / n : 0,
    avgR: n ? rd.eq / n : 0,
    profitFactor: lossSum > 0 ? winSum / lossSum : winSum > 0 ? Infinity : 0,
    totalR: rd.eq,
    maxDrawdownR: rd.dd,
    avgPips: n ? pd.eq / n : 0,
    totalPips: pd.eq,
    maxDrawdownPips: pd.dd,
    maeP50: quantile(mae, 0.5),
    maeP90: quantile(mae, 0.9),
    maeMax: mae.at(-1) ?? 0,
    avgLossPips: losses.length ? -lossSum / losses.length : 0,
  };
}

/** Deterministic PRNG for the random baseline. */
export function seededSigns(n: number, seed: number): Dir[] {
  let s = seed >>> 0;
  const out: Dir[] = [];
  for (let i = 0; i < n; i += 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(s & 0x8000_0000 ? 1 : -1);
  }
  return out;
}

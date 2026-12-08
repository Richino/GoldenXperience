import { analyzeStructure } from "./market-structure";
import { atr } from "./math";
import type { MarketControlResult, MarketPhase, MCCandle, PriceLevel, Timeframe } from "./types";

/**
 * Swing setups (v2): always four ideas, sized for a 12-hour to 5-day hold
 * and built only from closed candles. A pullback close to price and one
 * further away, and the same for a continuation (breakout).
 *
 * - Direction comes from D1+H4. When they disagree it falls back to the
 *   H4 score, then to buyer/seller control, and every setup says so.
 * - Distances scale with the average daily range (D1 ATR).
 * - Every setup has a structural protective stop and targets at the next
 *   opposing levels (or typical recent moves when none are in range).
 * - Nothing is hidden: anything the rules dislike (no room to the target,
 *   low reward/risk, a wide stop, sideways market, a level price rarely
 *   reaches, no chart level at all) becomes a warning and the setup is
 *   marked WEAK. The backtest reports WEAK and OK setups separately.
 *
 * Nothing here places orders.
 */

export type SwingStatus = "WAITING_FOR_PRICE" | "WAITING_FOR_CONFIRMATION" | "READY" | "OVEREXTENDED" | "INVALIDATED" | "EXPIRED" | "NO_TRADE";
export type SwingKind = "PULLBACK" | "CONTINUATION";
export type SwingReach = "NEAR" | "FAR";
export type DistanceClass = "NEAR" | "STANDARD" | "EXTENDED";
export type Side = "long" | "short";

export interface SwingSetupConfig {
  version: string;
  /** Entry distance bands from the current price, in fractions of the average daily range. */
  distanceAdr: Record<DistanceClass, [number, number]>;
  /** The close setup is looked for within this distance (ADR). */
  nearMaxAdr: number;
  /** The far setup sits at least this much further than the close one (ADR). */
  farGapAdr: number;
  /** Levels beyond this distance (ADR) are ignored. */
  maxDistanceAdr: number;
  /** Half-width of a pullback zone, in H1 ATR. */
  zoneHalfH1Atr: number;
  /** Extra room past the invalidating structure for the protective stop, in H1 ATR (spread is added on top). */
  stopBufferH1Atr: number;
  /** A stop further than this from the entry is flagged as wide. In ADR. */
  maxRiskAdr: number;
  /** Minimum target distances from the entry, in ADR. */
  tp1MinAdr: number;
  tp2MinAdr: number;
  /** Reward/risk to TP1 after costs below this is flagged. */
  minRr1: number;
  /** Pullback levels the last 30 days reached less often than this within reachWindowH are flagged. */
  minReachProb: number;
  reachWindowH: number;
  /** Breakout entry beyond the trigger, in H1 ATR. */
  breakBufferH1Atr: number;
  /** Targets sit this far in front of the level, in H1 ATR. */
  frontRunH1Atr: number;
  /** A level this close (ADR) to a higher-timeframe level is merged into it. */
  mergeAdr: number;
  /** Continuation stop: this far back past the broken level, in H1 ATR (plus the buffer and spread). */
  continuationStopH1Atr: number;
}

export const DEFAULT_SWING_CONFIG: SwingSetupConfig = {
  version: "swing-setups-v2.1",
  distanceAdr: { NEAR: [0.2, 0.35], STANDARD: [0.35, 0.55], EXTENDED: [0.55, 0.85] },
  nearMaxAdr: 0.45,
  farGapAdr: 0.25,
  maxDistanceAdr: 1.5,
  zoneHalfH1Atr: 0.25,
  stopBufferH1Atr: 0.5,
  maxRiskAdr: 0.6,
  tp1MinAdr: 0.4,
  tp2MinAdr: 0.8,
  minRr1: 1.5,
  minReachProb: 0.2,
  reachWindowH: 24,
  breakBufferH1Atr: 0.1,
  frontRunH1Atr: 0.1,
  mergeAdr: 0.08,
  continuationStopH1Atr: 1.5,
};

export interface SwingSetup {
  kind: SwingKind;
  reach: SwingReach;
  side: Side;
  orderType: "BUY_LIMIT" | "SELL_LIMIT" | "BUY_STOP" | "SELL_STOP";
  /** Stable identity of the structure the setup is built on. */
  key: string;
  distanceClass: DistanceClass | null;
  /** The chart level: the pullback level or the level to break. */
  level: number;
  /** Timeframe of the level; null when no chart level was in range (placed by typical daily range). */
  levelTimeframe: Timeframe | null;
  /** Touches of the level counted by the level detector (not used for ranking). */
  levelTouches: number;
  zone: { low: number; high: number } | null;
  /** Resting-order price (near edge of the zone, or trigger + buffer). */
  entry: number;
  stop: number;
  tp1: number;
  tp2: number;
  /** Set when TP2 lies past a major opposing level that would have to break first. */
  tp2Needs: string | null;
  /** True when targets come from typical recent moves because no level was in range. */
  projectedTargets: boolean;
  /** Distances in price units. */
  distance: number;
  risk: number;
  reward1: number;
  reward2: number;
  /** Reward/risk after spread and slippage. */
  rr1: number;
  rr2: number;
  /** Share of the last 30 days' 24h windows that moved at least this far (pullbacks; null for breakouts). */
  reachProb: number | null;
  status: SwingStatus;
  /** OK: passes every rule. WEAK: shown anyway, with the reasons in `warnings`. */
  strength: "OK" | "WEAK";
  warnings: string[];
  /** What the setup is waiting for, or why it is ready. */
  waitingFor: string;
  confirmation: string;
  reason: string;
  /** Cancel the idea before entry. */
  preEntryInvalidation: string;
  /** Thesis broken after entry, even if the stop is not hit. */
  postEntryInvalidation: string;
  /** Set when READY: the entry, risk and reward/risk recalculated at the current price. */
  readyEntry: { price: number; risk: number; rr1: number } | null;
  /** 0..1 structural quality used for picking levels; not a probability. */
  quality: number;
}

export interface SwingRead {
  version: string;
  side: Side | null;
  phase: MarketPhase;
  dominantTrend: "bullish" | "bearish" | "neutral";
  /** Where the side came from. */
  sideSource: "D1H4" | "H4" | "CONTROL" | "FORCED" | null;
  /** Average daily range used for sizing, in price units. */
  adr: number;
  reason: string;
  /** Market-wide cautions that apply to every setup. */
  notes: string[];
  /** Pullback close, pullback far, continuation close, continuation far (empty only without data). */
  setups: SwingSetup[];
}

interface Zone {
  price: number;
  tf: Timeframe;
  kind: "support" | "resistance";
  strength: number;
  rejection: number;
  age: number;
  touches: number;
  sources: string[];
  flipped: boolean;
}

const TF_WEIGHT: Record<Timeframe, number> = { D1: 1, H4: 0.8, H1: 0.6, M15: 0.3 };
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const TF_WORD: Record<Timeframe, string> = { D1: "daily", H4: "4-hour", H1: "1-hour", M15: "15-min" };

/** Levels from D1, H4 and H1, merged across timeframes: the higher timeframe keeps the cluster. */
function mergedZones(result: MarketControlResult, adr: number, mergeAdr: number): Zone[] {
  const all: Zone[] = [];
  for (const tf of ["D1", "H4", "H1"] as const) {
    for (const l of (result.timeframes[tf]?.levels.levels ?? []) as PriceLevel[]) {
      all.push({ price: l.price, tf, kind: l.kind, strength: l.strength, rejection: l.rejection, age: l.age, touches: l.touches, sources: [...l.sources], flipped: l.flipped });
    }
  }
  all.sort((a, b) => TF_WEIGHT[b.tf] - TF_WEIGHT[a.tf]);
  const out: Zone[] = [];
  for (const z of all) {
    const twin = out.find((o) => Math.abs(o.price - z.price) <= mergeAdr * adr);
    if (twin) {
      twin.sources = [...new Set([...twin.sources, ...z.sources])];
      twin.rejection = Math.max(twin.rejection, z.rejection);
      twin.flipped ||= z.flipped;
    } else out.push({ ...z });
  }
  return out;
}

/**
 * Empirical 24h excursions from the last `days` days of H1 candles: for each
 * start hour, the furthest the price went up and down over the next window.
 * Only fully observed windows are used.
 */
export function excursionProfile(h1: MCCandle[], windowH: number, days = 30): { up: number[]; down: number[] } {
  const n = h1.length;
  const from = Math.max(0, n - days * 24 - windowH);
  const up: number[] = [];
  const down: number[] = [];
  for (let i = from; i + windowH < n; i += 1) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i + 1; k <= i + windowH; k += 1) {
      hi = Math.max(hi, h1[k]!.high);
      lo = Math.min(lo, h1[k]!.low);
    }
    up.push(hi - h1[i]!.close);
    down.push(h1[i]!.close - lo);
  }
  up.sort((a, b) => a - b);
  down.sort((a, b) => a - b);
  return { up, down };
}

const shareAtLeast = (sorted: number[], x: number) => {
  if (!sorted.length) return 0;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return (sorted.length - lo) / sorted.length;
};
const quantileOf = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0);


export function classify(distance: number, adr: number, cfg: SwingSetupConfig): DistanceClass | null {
  const x = distance / adr;
  for (const c of ["NEAR", "STANDARD", "EXTENDED"] as const) {
    const [a, b] = cfg.distanceAdr[c];
    if (x >= a && x < b) return c;
  }
  return null;
}

export interface SwingOptions {
  /** "D1H4": D1+H4 bias with fallbacks (default). "H4": H4 score alone. */
  alignment?: "D1H4" | "H4";
  forceSide?: Side;
}

interface Pick { price: number; tf: Timeframe | null; touches: number; flipped: boolean; kind: string; quality: number; reach: number | null }

export function generateSwingSetups(args: {
  result: MarketControlResult;
  h1: MCCandle[];
  m15: MCCandle[];
  /** Spread in price units. */
  spread: number;
  digits?: number;
  config?: SwingSetupConfig;
  options?: SwingOptions;
  /** Precomputed excursion profiles (backtests reuse them across variants). */
  excursions?: { day: { up: number[]; down: number[] }; fav3d: { up: number[]; down: number[] } };
}): SwingRead {
  const cfg = args.config ?? DEFAULT_SWING_CONFIG;
  const opt = args.options ?? {};
  const dg = args.digits ?? 5;
  const pip = 10 ** -(dg - 1);
  const { result, h1: h1c, m15, spread } = args;
  const d1 = result.timeframes.D1;
  const h4 = result.timeframes.H4;
  const h1 = result.timeframes.H1;
  const phase = result.regime.phase;
  const dominantTrend = result.regime.higherBias;
  const price = m15.at(-1)?.close;
  if (!d1 || !h4 || !h1 || price === undefined || !(d1.atr > 0) || !(h1.atr > 0)) {
    return { version: cfg.version, side: null, phase, dominantTrend, sideSource: null, adr: 0, reason: "Not enough closed candles to read the daily, 4-hour and 1-hour charts.", notes: [], setups: [] };
  }
  const adr = d1.atr;
  const a1 = h1.atr;
  const px = (v: number) => v.toFixed(dg);
  const pips = (v: number) => `${(Math.abs(v) / pip).toFixed(0)} pips`;

  // ---------- Direction ----------
  let side: Side;
  let sideSource: SwingRead["sideSource"];
  const notes: string[] = [];
  if (opt.forceSide) {
    side = opt.forceSide;
    sideSource = "FORCED";
  } else if ((opt.alignment ?? "D1H4") === "H4") {
    side = h4.score >= 0 ? "long" : "short";
    sideSource = "H4";
  } else if (dominantTrend !== "neutral") {
    side = dominantTrend === "bullish" ? "long" : "short";
    sideSource = "D1H4";
  } else if (Math.abs(h4.score) >= 0.1) {
    side = h4.score > 0 ? "long" : "short";
    sideSource = "H4";
    notes.push("The daily and 4-hour charts disagree; the direction comes from the 4-hour chart alone.");
  } else {
    side = result.buyerControl >= 50 ? "long" : "short";
    sideSource = "CONTROL";
    notes.push(`No clear trend on the daily or 4-hour chart; the direction comes from who is slightly in control (${side === "long" ? "buyers" : "sellers"}).`);
  }
  const against = side === "long" ? "bearish" : "bullish";
  if (!opt.forceSide) {
    if (phase === "CONSOLIDATION") notes.push("The 4-hour trend is weak and price is moving sideways.");
    if (phase === "ABNORMAL_VOLATILITY") notes.push("Price is moving far more than normal.");
    if (phase === `POTENTIAL_${against.toUpperCase()}_REVERSAL`) notes.push(`The 4-hour chart broke structure against this direction (a possible ${against} turn).`);
  }
  if (result.risk.suppressEntries) notes.push(`${result.risk.flags[0] ?? "Abnormal market conditions"}.`);

  const d = side === "long" ? 1 : -1;
  const zones = mergedZones(result, adr, cfg.mergeAdr);
  const exc = args.excursions?.day ?? excursionProfile(h1c, cfg.reachWindowH);
  // Moves in the trade direction over 3 days, for targets when no level is in range.
  const fav = args.excursions?.fav3d ?? excursionProfile(h1c, 72, 60);
  const favMoves = side === "long" ? fav.up : fav.down;
  const counterMoves = side === "long" ? exc.down : exc.up;
  const costs = spread + 2 * 0.2 * pip;
  const rrOf = (risk: number, reward: number) => (risk > 0 ? (reward - costs) / (risk + spread) : 0);
  const front = (p: number) => p - d * cfg.frontRunH1Atr * a1;

  // Opposing structure in the trade direction from a price: levels and H4/D1 swings.
  const structureAhead = (from: number) => {
    // Major = daily structure or a previous-week extreme; 4-hour structure is an ordinary target.
    const sw = [h4, d1].flatMap((tf) => (side === "long" ? tf.structure.swingHighs : tf.structure.swingLows).map((s) => ({ price: s.price, tf: tf.timeframe, major: tf.timeframe === "D1" })));
    const lv = zones.map((z) => ({ price: z.price, tf: z.tf, major: z.tf === "D1" || z.sources.includes("prev-week") }));
    return [...lv, ...sw].filter((x) => (x.price - from) * d > 0.1 * adr).sort((x, y) => (x.price - y.price) * d);
  };
  const targetsFrom = (entry: number, warnings: string[]) => {
    const ahead = structureAhead(entry);
    const major = ahead.find((x) => x.major);
    const majorDist = major ? Math.abs(major.price - entry) : Infinity;
    let projected = false;
    let tp1: number;
    if (major && majorDist < cfg.tp1MinAdr * adr) {
      tp1 = front(major.price);
      warnings.push(`Only ${pips(majorDist)} of room before the ${TF_WORD[major.tf]} level at ${px(major.price)}.`);
    } else {
      const inRange = ahead.find((x) => Math.abs(x.price - entry) >= cfg.tp1MinAdr * adr && Math.abs(x.price - entry) <= majorDist + 1e-12);
      if (inRange) tp1 = front(inRange.price);
      else {
        const typical = quantileOf(favMoves, 0.5);
        tp1 = entry + d * Math.max(typical, cfg.tp1MinAdr * adr);
        projected = true;
        if (typical < cfg.tp1MinAdr * adr) warnings.push("Recent moves have been small; the first target may be a stretch.");
      }
    }
    const tp1Dist = Math.abs(tp1 - entry);
    const minTp2 = Math.max(cfg.tp2MinAdr * adr, tp1Dist + 0.25 * adr);
    const next = ahead.find((x) => Math.abs(x.price - entry) >= minTp2);
    let tp2: number;
    if (next) tp2 = front(next.price);
    else {
      tp2 = entry + d * Math.max(quantileOf(favMoves, 0.75), minTp2);
      projected = true;
    }
    const tp2Needs = major && Math.abs(tp2 - entry) > majorDist && Math.abs(tp1 - entry) <= majorDist ? `a break of the ${TF_WORD[major.tf]} level at ${px(major.price)} first` : null;
    return { tp1, tp2, tp2Needs, projected };
  };

  // M15 confirmation on the last closed candles.
  const m15Atr = atr(m15, 14).at(-1) ?? 0;
  const last = m15.at(-1)!;
  const prev = m15.at(-2) ?? last;
  const range = last.high - last.low;
  const m15s = analyzeStructure(m15.slice(-120), 2, 20);
  const turnedWithTrend = m15s.lastEvent !== null && (m15s.lastEvent.direction === "bullish" ? 1 : -1) === d && (m15s.barsSinceEvent ?? 99) <= 4;
  const body = Math.abs(last.close - last.open);
  const withTrendCandle = (last.close - last.open) * d > 0;
  const wickAgainst = side === "long" ? Math.min(last.open, last.close) - last.low : last.high - Math.max(last.open, last.close);
  const rejection = range > 0 && withTrendCandle && wickAgainst / range >= 0.4;
  const displacement = withTrendCandle && m15Atr > 0 && body >= 0.6 * m15Atr;
  const closedPastPrev = (last.close - (side === "long" ? prev.high : prev.low)) * d > 0;
  const trendWords = sideSource === "D1H4" ? `the ${dominantTrend} daily and 4-hour trend` : sideSource === "H4" ? "the 4-hour chart" : "who is in control";

  /** Close = best level within nearMaxAdr (else the closest); far = best level at least farGapAdr further. */
  const chooseTwo = (cands: Pick[], synth: (dist: number) => Pick): [Pick, Pick] => {
    const dist = (p: Pick) => Math.abs(p.price - price);
    const inNear = cands.filter((c) => dist(c) <= cfg.nearMaxAdr * adr).sort((a, b) => b.quality - a.quality);
    const byDist = [...cands].sort((a, b) => dist(a) - dist(b));
    const near = inNear[0] ?? (byDist[0] && dist(byDist[0]) <= 0.8 * adr ? byDist[0] : synth(0.3 * adr));
    const nd = dist(near);
    const further = cands.filter((c) => dist(c) >= nd + cfg.farGapAdr * adr).sort((a, b) => b.quality - a.quality);
    const far = further[0] ?? synth(Math.max(nd + 0.3 * adr, 0.6 * adr));
    return [near, far];
  };

  // ---------- Pullbacks ----------
  const pbCands: Pick[] = zones
    .filter((z) => (price - z.price) * d > 0.1 * adr && (price - z.price) * d <= cfg.maxDistanceAdr * adr)
    .map((z) => {
      const dist = Math.abs(price - z.price);
      const reach = shareAtLeast(counterMoves, Math.max(0, dist - cfg.zoneHalfH1Atr * a1));
      const recency = Math.exp(-z.age / 100);
      const special = z.flipped || z.sources.includes("prev-week") || z.sources.includes("prev-day") ? 1 : 0;
      // Touches are deliberately not rewarded: the backtest found more touches did worse.
      const quality = TF_WEIGHT[z.tf] * 0.45 + Math.min(z.rejection, 1) * 0.15 + recency * 0.15 + special * 0.1 + reach * 0.15;
      return { price: z.price, tf: z.tf, touches: z.touches, flipped: z.flipped, kind: z.kind, quality, reach };
    });
  const pbSynth = (dist: number): Pick => ({ price: price - d * dist, tf: null, touches: 0, flipped: false, kind: side === "long" ? "support" : "resistance", quality: 0, reach: shareAtLeast(counterMoves, dist) });

  const buildPullback = (pick: Pick, reach: SwingReach): SwingSetup => {
    const warnings = [...notes];
    const half = cfg.zoneHalfH1Atr * a1;
    const zone = { low: pick.price - half, high: pick.price + half };
    const entry = side === "long" ? zone.high : zone.low;
    const farEdge = side === "long" ? zone.low : zone.high;
    const guard = (side === "long" ? h1.structure.swingLows : h1.structure.swingHighs)
      .map((s) => s.price)
      .filter((p) => (farEdge - p) * d >= 0 && Math.abs(farEdge - p) <= 0.3 * adr)
      .sort((a, b) => (a - b) * d)[0];
    const stop = (guard ?? farEdge) - d * (cfg.stopBufferH1Atr * a1 + spread);
    const risk = Math.abs(entry - stop);
    if (pick.tf === null) warnings.push("No chart level here; the zone is placed at a typical pullback distance.");
    if (pick.reach !== null && pick.reach < cfg.minReachProb) warnings.push(`Price got this far within a day only ${Math.round(pick.reach * 100)}% of the time lately.`);
    if (risk > cfg.maxRiskAdr * adr) warnings.push(`The stop is wide: ${pips(risk)}.`);
    const t = targetsFrom(entry, warnings);
    const reward1 = Math.abs(t.tp1 - entry);
    const reward2 = Math.abs(t.tp2 - entry);
    const rr1 = rrOf(risk, reward1);
    if (rr1 < cfg.minRr1) warnings.push(`Reward/risk to the first target is only 1:${rr1.toFixed(2)}, under the 1:1.5 minimum.`);
    let status: SwingStatus;
    let waitingFor: string;
    let readyEntry: SwingSetup["readyEntry"] = null;
    const inZone = m15.slice(-4).some((c) => c.low <= zone.high && c.high >= zone.low);
    if ((last.close - stop) * d <= 0) {
      status = "INVALIDATED";
      waitingFor = "Price closed past the stop level; the zone failed.";
    } else if (!inZone) {
      status = "WAITING_FOR_PRICE";
      waitingFor = `Price to ${side === "long" ? "dip" : "rise"} ${pips(price - entry)} to ${px(zone.low)}–${px(zone.high)}.`;
    } else if (rejection || displacement || turnedWithTrend || closedPastPrev) {
      const execRisk = Math.abs(price - stop);
      const execRr = rrOf(execRisk, Math.abs(t.tp1 - price));
      readyEntry = { price, risk: execRisk, rr1: execRr };
      if ((price - t.tp1) * d >= 0 || execRr < Math.min(cfg.minRr1, rr1)) {
        status = "OVEREXTENDED";
        waitingFor = `Confirmed, but price has moved away: reward/risk from here is 1:${execRr.toFixed(1)}. Wait for another test of the zone.`;
      } else {
        status = "READY";
        waitingFor = `Confirmed by ${rejection ? "a rejection candle" : displacement ? "a strong candle" : turnedWithTrend ? "a 15-min break of structure" : "a close past the previous candle"}. Entry now ${px(price)}, reward/risk 1:${execRr.toFixed(1)}.`;
      }
    } else {
      status = "WAITING_FOR_CONFIRMATION";
      waitingFor = `Price is in the zone; wait for a 15-min ${side === "long" ? "bullish" : "bearish"} rejection or strong candle.`;
    }
    return {
      kind: "PULLBACK",
      reach,
      side,
      orderType: side === "long" ? "BUY_LIMIT" : "SELL_LIMIT",
      key: `PB:${reach}:${pick.tf ?? "ADR"}:${px(pick.price)}`,
      distanceClass: classify(Math.abs(price - entry), adr, cfg),
      level: pick.price,
      levelTimeframe: pick.tf,
      levelTouches: pick.touches,
      zone,
      entry,
      stop,
      tp1: t.tp1,
      tp2: t.tp2,
      tp2Needs: t.tp2Needs,
      projectedTargets: t.projected,
      distance: Math.abs(price - entry),
      risk,
      reward1,
      reward2,
      rr1,
      rr2: rrOf(risk, reward2),
      reachProb: pick.reach,
      status,
      strength: warnings.length ? "WEAK" : "OK",
      warnings,
      waitingFor,
      confirmation: `A 15-min candle inside the zone that rejects it (long ${side === "long" ? "lower" : "upper"} wick), a strong ${side === "long" ? "bullish" : "bearish"} candle, or a 15-min break of structure ${side === "long" ? "up" : "down"}.`,
      reason: pick.tf === null
        ? `A typical-size pullback against ${trendWords}.`
        : `${cap(TF_WORD[pick.tf])} ${pick.kind}${pick.flipped ? " (an old level price broke through)" : ""} in line with ${trendWords}.`,
      preEntryInvalidation: `A 1-hour close ${side === "long" ? "below" : "above"} ${px(stop)} before entry.`,
      postEntryInvalidation: `A 4-hour close ${side === "long" ? "below" : "above"} ${px(farEdge)}: the level failed.`,
      readyEntry,
      quality: pick.quality,
    };
  };

  // ---------- Continuations ----------
  const swingLevels = [h1, h4].flatMap((tf) => (side === "long" ? tf.structure.swingHighs : tf.structure.swingLows).slice(-6).map((s) => ({ price: s.price, tf: tf.timeframe, touches: 0, flipped: false, kind: side === "long" ? "resistance" : "support", quality: TF_WEIGHT[tf.timeframe] * 0.6 + 0.2, reach: null })));
  const cbCands: Pick[] = [
    ...zones.map((z) => ({ price: z.price, tf: z.tf, touches: z.touches, flipped: z.flipped, kind: z.kind, quality: TF_WEIGHT[z.tf] * 0.6 + Math.min(z.rejection, 1) * 0.2 + Math.exp(-z.age / 100) * 0.2, reach: null })),
    ...swingLevels,
  ].filter((c) => (c.price - price) * d > 0.05 * adr && (c.price - price) * d <= cfg.maxDistanceAdr * adr);
  const cbSynth = (dist: number): Pick => ({ price: price + d * dist, tf: null, touches: 0, flipped: false, kind: side === "long" ? "resistance" : "support", quality: 0, reach: null });

  const buildContinuation = (pick: Pick, reach: SwingReach): SwingSetup => {
    const warnings = [...notes];
    if (phase === "OVEREXTENDED" && !opt.forceSide) warnings.push("Price is already stretched in this direction; a breakout entry chases the move.");
    if (pick.tf === null) warnings.push("No chart level here; the trigger is placed at a typical daily-range distance.");
    const entry = pick.price + d * (cfg.breakBufferH1Atr * a1 + spread / 2);
    // Wrong once price is back well past the broken level, or behind a confirmed H1 swing in between.
    const back = pick.price - d * (cfg.continuationStopH1Atr * a1);
    const guard = (side === "long" ? h1.structure.swingLows : h1.structure.swingHighs)
      .map((sw) => sw.price)
      .filter((p) => (pick.price - p) * d > 0 && (p - back) * d > 0)
      .sort((a, b) => (b - a) * d)[0];
    const stop = (guard ?? back) - d * (cfg.stopBufferH1Atr * a1 + spread);
    const risk = Math.abs(entry - stop);
    if (risk > cfg.maxRiskAdr * adr) warnings.push(`The stop is wide: ${pips(risk)}.`);
    const t = targetsFrom(entry, warnings);
    const reward1 = Math.abs(t.tp1 - entry);
    const reward2 = Math.abs(t.tp2 - entry);
    const rr1 = rrOf(risk, reward1);
    if (rr1 < cfg.minRr1) warnings.push(`Reward/risk to the first target is only 1:${rr1.toFixed(2)}, under the 1:1.5 minimum.`);
    const swingName = pick.tf === null ? "the trigger" : `the ${TF_WORD[pick.tf]} ${pick.kind}`;
    let status: SwingStatus;
    let waitingFor: string;
    let readyEntry: SwingSetup["readyEntry"] = null;
    const broke = (last.close - pick.price) * d > 0;
    if (!broke) {
      status = phase === "OVEREXTENDED" && !opt.forceSide ? "OVEREXTENDED" : "WAITING_FOR_PRICE";
      waitingFor = `A 15-min close ${side === "long" ? "above" : "below"} ${px(pick.price)}, ${pips(pick.price - price)} away.`;
    } else {
      const execRisk = Math.abs(price - stop);
      const execRr = rrOf(execRisk, Math.abs(t.tp1 - price));
      readyEntry = { price, risk: execRisk, rr1: execRr };
      if ((price - t.tp1) * d >= 0 || execRr < Math.min(cfg.minRr1, rr1)) {
        status = "OVEREXTENDED";
        waitingFor = `The break already ran: reward/risk from here is 1:${execRr.toFixed(1)}.`;
      } else if (displacement) {
        status = "READY";
        waitingFor = `Broke with a strong 15-min candle. Entry now ${px(price)}, reward/risk 1:${execRr.toFixed(1)}.`;
      } else {
        status = "WAITING_FOR_CONFIRMATION";
        waitingFor = "Price closed through the level without a strong candle; wait for one.";
      }
    }
    return {
      kind: "CONTINUATION",
      reach,
      side,
      orderType: side === "long" ? "BUY_STOP" : "SELL_STOP",
      key: `CB:${reach}:${pick.tf ?? "ADR"}:${px(pick.price)}`,
      distanceClass: classify(Math.abs(entry - price), adr, cfg),
      level: pick.price,
      levelTimeframe: pick.tf,
      levelTouches: pick.touches,
      zone: null,
      entry,
      stop,
      tp1: t.tp1,
      tp2: t.tp2,
      tp2Needs: t.tp2Needs,
      projectedTargets: t.projected,
      distance: Math.abs(entry - price),
      risk,
      reward1,
      reward2,
      rr1,
      rr2: rrOf(risk, reward2),
      reachProb: null,
      status,
      strength: warnings.length ? "WEAK" : "OK",
      warnings,
      waitingFor,
      confirmation: `A completed 15-min candle closing ${side === "long" ? "above" : "below"} ${px(pick.price)} with a strong body.`,
      reason: `Break of ${swingName} in the direction of ${trendWords}.`,
      preEntryInvalidation: `A 1-hour close ${side === "long" ? "below" : "above"} ${px(stop)} before the break.`,
      postEntryInvalidation: `A 1-hour close back ${side === "long" ? "below" : "above"} ${px(pick.price)}: the breakout failed.`,
      readyEntry,
      quality: pick.quality,
    };
  };

  const [pbNear, pbFar] = chooseTwo(pbCands, pbSynth);
  const [cbNear, cbFar] = chooseTwo(cbCands, cbSynth);
  const setups = [buildPullback(pbNear, "NEAR"), buildPullback(pbFar, "FAR"), buildContinuation(cbNear, "NEAR"), buildContinuation(cbFar, "FAR")];
  const reason = sideSource === "D1H4" ? `Daily and 4-hour trend ${dominantTrend}; looking to ${side === "long" ? "buy" : "sell"}.` : `Looking to ${side === "long" ? "buy" : "sell"} (${sideSource === "H4" ? "4-hour chart" : sideSource === "CONTROL" ? "buyer/seller control" : "forced"}).`;
  return { version: cfg.version, side, phase, dominantTrend, sideSource, adr, reason, notes, setups };
}

/** Why a setup was replaced by a new one between two reads. */
export function describeReplacement(prev: SwingSetup, next: SwingSetup | undefined, lastClose: number, adr: number, digits = 5): string | null {
  if (next && next.key === prev.key) return null;
  const px = (v: number) => v.toFixed(digits);
  const d = prev.side === "long" ? 1 : -1;
  if (next && next.side !== prev.side) return "The direction changed.";
  if ((lastClose - prev.stop) * d <= 0) return `The previous level at ${px(prev.level)} broke.`;
  if (!next) return null;
  if (Math.abs(lastClose - prev.entry) > 0.85 * adr) return `The previous level at ${px(prev.level)} is now too far from price.`;
  return `A better-ranked level formed at ${px(next.level)}.`;
}

import { analyzeStructure } from "./market-structure";
import type { MarketControlResult, MCCandle, PriceLevel, Timeframe } from "./types";

/**
 * Pullback and continuation setups from chart structure. Every level comes
 * from confirmed swings and detected support/resistance, sized with ATR, so
 * an entry only moves when structure changes, not when price ticks.
 * Prices are mid; spread is added to the risk and taken off the reward.
 * Nothing here places orders.
 */

export type SetupStatus =
  | "WAITING_FOR_PULLBACK"
  | "WAITING_FOR_BREAKOUT"
  | "WAITING_FOR_CONFIRMATION"
  | "ENTRY_CONFIRMED"
  | "OVEREXTENDED"
  | "INVALIDATED"
  | "NO_TRADE";

export type Side = "long" | "short";

export type SetupKind = "PULLBACK" | "CONTINUATION";
/** NEAR: the closest level or swing to price. FAR: a stronger or later one further out. */
export type SetupReach = "NEAR" | "FAR";

export interface TradeSetup {
  kind: SetupKind;
  reach: SetupReach;
  /** Distance from the current price to the entry, in price units. */
  distance: number;
  /** The chart level the setup is built on: the pullback level or the swing to break. */
  level: number;
  side: Side;
  orderType: "BUY_LIMIT" | "SELL_LIMIT" | "BUY_STOP" | "SELL_STOP";
  entry: number;
  zone: { low: number; high: number } | null;
  stop: number;
  tp1: number;
  tp2: number;
  /** Reward/risk to each target after spread. */
  rr1: number;
  rr2: number;
  status: SetupStatus;
  /** What is still needed before entering. */
  confirmation: string;
  /** Something that makes the setup weaker without cancelling it. */
  warning: string | null;
  invalidation: string;
  basis: string;
}

export interface SetupRead {
  side: Side | null;
  reason: string;
  /** Up to four: pullback near/far, continuation near/far. */
  entries: TradeSetup[];
}

const LEVEL_TFS: Timeframe[] = ["H4", "H1"];

function levelsOf(result: MarketControlResult): Array<PriceLevel & { tf: Timeframe }> {
  return LEVEL_TFS.flatMap((tf) => (result.timeframes[tf]?.levels.levels ?? []).map((l) => ({ ...l, tf })));
}

/** Signed helpers: for a short, "up" means down. */
const dirOf = (side: Side) => (side === "long" ? 1 : -1);

export function generateSetups(args: {
  result: MarketControlResult;
  m15: MCCandle[];
  /** Spread in price units (0 when unknown). */
  spread: number;
  /** Force a side (used by the mirror test); defaults to the higher-timeframe bias. */
  forceSide?: Side;
  /** Price decimals for the text. */
  digits?: number;
}): SetupRead {
  const dg = args.digits ?? 5;
  const { result, m15, spread } = args;
  const h4 = result.timeframes.H4;
  const h1 = result.timeframes.H1;
  const price = m15.at(-1)?.close;
  if (!h4 || !h1 || price === undefined || !(h1.atr > 0) || !(h4.atr > 0)) {
    return { side: null, reason: "Not enough closed candles to read structure.", entries: [] };
  }

  let side: Side | null = args.forceSide ?? null;
  if (!side) {
    const bias = result.regime.higherBias;
    if (bias === "bullish" && result.buyerControl >= 50) side = "long";
    else if (bias === "bearish" && result.buyerControl <= 50) side = "short";
  }
  if (!side) {
    return { side: null, reason: "Daily and 4-hour charts do not agree on a side, so there is no setup.", entries: [] };
  }

  const d = dirOf(side);
  const a1 = h1.atr;
  const a4 = h4.atr;
  const levels = levelsOf(result);
  // Levels ahead of price in the trade direction (targets) and behind it (pullback zones).
  const ahead = (from: number) => levels.filter((l) => (l.price - from) * d > 0.25 * a1).sort((x, y) => (x.price - y.price) * d);
  const behind = levels
    .filter((l) => (price - l.price) * d > 0.3 * a1 && (price - l.price) * d < 3 * a4)
    .map((l) => ({ l, score: l.strength * (l.tf === "H4" ? 1.2 : 1) * (l.flipped ? 1.15 : 1) }))
    .sort((x, y) => y.score - x.score);

  const rr = (entry: number, stop: number, tp: number) => {
    const risk = Math.abs(entry - stop) + spread;
    const reward = Math.abs(tp - entry) - spread;
    return risk > 0 ? reward / risk : 0;
  };
  const targets = (entry: number, stop: number) => {
    const risk = Math.abs(entry - stop);
    const next = ahead(entry);
    const tp1 = next[0] && Math.abs(next[0].price - entry) >= 0.8 * risk ? next[0].price - d * 0.05 * a1 : entry + d * 1.5 * risk;
    const beyond = next.find((l) => (l.price - tp1) * d > 0.5 * a1);
    const tp2 = beyond && Math.abs(beyond.price - entry) <= 4 * risk ? beyond.price - d * 0.05 * a1 : entry + d * Math.max(2.5 * risk, Math.abs(tp1 - entry) * 1.5);
    return { tp1, tp2 };
  };

  // M15 confirmation reads on the last CLOSED 15m candle.
  const last = m15.at(-1)!;
  const range = last.high - last.low;
  const m15Structure = analyzeStructure(m15.slice(-120), 2, 20);
  const m15Turn =
    m15Structure.lastEvent !== null &&
    (m15Structure.lastEvent.direction === "bullish" ? 1 : -1) === d &&
    (m15Structure.barsSinceEvent ?? 99) <= 4;
  const rejection =
    range > 0 &&
    (side === "long"
      ? (Math.min(last.open, last.close) - last.low) / range >= 0.4 && last.close > last.open
      : (last.high - Math.max(last.open, last.close)) / range >= 0.4 && last.close < last.open);
  const blocked = result.risk.suppressEntries ? `Conditions: ${result.risk.flags[0] ?? "abnormal market"}` : null;
  const word = side === "long" ? "buy" : "sell";

  const pip = 10 ** -(dg - 1);
  const entries: TradeSetup[] = [];

  const tfName: Record<Timeframe, string> = { D1: "daily", H4: "4-hour", H1: "1-hour", M15: "15-min" };
  // ---------- Pullback: near = closest level behind price, far = the strongest one further back ----------
  const byDistance = [...behind].sort((x, y) => Math.abs(price - x.l.price) - Math.abs(price - y.l.price));
  const nearLevel = byDistance[0]?.l;
  const farLevel = nearLevel ? behind.find((x) => (nearLevel.price - x.l.price) * d >= 0.75 * a1)?.l : undefined;
  const pullback = (pick: (typeof levels)[number], reach: SetupReach): TradeSetup => {
    const half = 0.15 * a1;
    const zone = { low: pick.price - half, high: pick.price + half };
    const entry = side === "long" ? zone.high : zone.low;
    const stop = side === "long" ? zone.low - Math.max(0.25 * a1, 2 * spread) : zone.high + Math.max(0.25 * a1, 2 * spread);
    const { tp1, tp2 } = targets(entry, stop);
    let status: SetupStatus;
    let confirmation: string;
    const closedThrough = (last.close - stop) * d < 0;
    if (closedThrough) {
      status = "INVALIDATED";
      confirmation = "Price closed through the zone; wait for structure to rebuild.";
    } else if ((price - entry) * d > 0.1 * a1) {
      status = "WAITING_FOR_PULLBACK";
      confirmation = `Wait for price to come back to ${zone.low.toFixed(dg)}–${zone.high.toFixed(dg)}, then a 15m ${side === "long" ? "bullish" : "bearish"} rejection candle or 15m break of structure.`;
    } else if (rejection || m15Turn) {
      status = "ENTRY_CONFIRMED";
      confirmation = rejection ? `15m ${side === "long" ? "bullish" : "bearish"} rejection candle in the zone.` : "15m break of structure in the trade direction inside the zone.";
    } else {
      status = "WAITING_FOR_CONFIRMATION";
      confirmation = `Price is in the zone; wait for a 15m ${side === "long" ? "bullish" : "bearish"} rejection candle or 15m break of structure.`;
    }
    if (blocked && status !== "INVALIDATED") {
      status = "NO_TRADE";
      confirmation = blocked;
    }
    return {
      kind: "PULLBACK",
      reach,
      distance: Math.abs(price - entry),
      level: pick.price,
      side,
      orderType: side === "long" ? "BUY_LIMIT" : "SELL_LIMIT",
      entry,
      zone,
      stop,
      tp1,
      tp2,
      rr1: rr(entry, stop, tp1),
      rr2: rr(entry, stop, tp2),
      status,
      confirmation,
      warning: null,
      invalidation: `A close ${side === "long" ? "below" : "above"} ${stop.toFixed(dg)} breaks the zone.`,
      basis: `${tfName[pick.tf]} ${pick.kind}${pick.flipped ? " (an old level price broke through)" : ""}, touched ${pick.touches} times`,
    };
  };
  if (nearLevel) entries.push(pullback(nearLevel, "NEAR"));
  if (farLevel) entries.push(pullback(farLevel, "FAR"));

  // ---------- Continuation: near = closest 15m/1h swing beyond price, far = the next 1h/4h swing past it ----------
  const beyond = (list: { price: number }[], tf: Timeframe) => list.filter((x) => (x.price - price) * d > 0.1 * a1).map((x) => ({ price: x.price, tf }));
  const pickSwings = (st: { swingHighs: { price: number }[]; swingLows: { price: number }[] }) => (side === "long" ? st.swingHighs : st.swingLows).slice(-8);
  const nearSwing = [...beyond(pickSwings(m15Structure), "M15"), ...beyond(pickSwings(h1.structure), "H1")]
    .sort((x, y) => (x.price - y.price) * d)[0];
  const farSwing = nearSwing
    ? [...beyond(pickSwings(h1.structure), "H1"), ...beyond(pickSwings(h4.structure), "H4")]
      .filter((x) => (x.price - nearSwing.price) * d >= 0.75 * a1)
      .sort((x, y) => (x.price - y.price) * d)[0]
    : undefined;
  const protective = (side === "long" ? h1.structure.swingLows : h1.structure.swingHighs).filter((s) => (price - s.price) * d > 0).at(-1)?.price;

  const continuation = (trigger: { price: number; tf: Timeframe }, reach: SetupReach): TradeSetup => {
    const entry = trigger.price + d * (0.1 * a1 + spread / 2);
    let stop = protective !== undefined ? protective - d * 0.1 * a1 : entry - d * 1.5 * a1;
    if (Math.abs(entry - stop) > 2 * a4) stop = entry - d * 2 * a4;
    if (Math.abs(entry - stop) < 0.6 * a1) stop = entry - d * 0.6 * a1;
    const { tp1, tp2 } = targets(entry, stop);
    const wall = ahead(entry)[0];
    const risk = Math.abs(entry - stop);
    const swingName = `the last ${tfName[trigger.tf]} swing ${side === "long" ? "high" : "low"}`;
    const warning = wall && Math.abs(wall.price - entry) < 0.5 * risk
      ? `Price may stall at ${wall.price.toFixed(dg)}, only ${(Math.abs(wall.price - entry) / pip).toFixed(0)} pips past your entry (${tfName[wall.tf]} ${wall.kind}).`
      : null;
    let status: SetupStatus;
    let confirmation: string;
    if (result.regime.phase === "OVEREXTENDED") {
      status = "OVEREXTENDED";
      confirmation = "Price is already stretched; wait for a pullback instead.";
    } else {
      status = "WAITING_FOR_BREAKOUT";
      confirmation = `Wait for a 15m close ${side === "long" ? "above" : "below"} ${trigger.price.toFixed(dg)} (${swingName}).`;
    }
    if (blocked && status !== "OVEREXTENDED") {
      status = "NO_TRADE";
      confirmation = blocked;
    }
    return {
      kind: "CONTINUATION",
      reach,
      distance: Math.abs(entry - price),
      level: trigger.price,
      side,
      orderType: side === "long" ? "BUY_STOP" : "SELL_STOP",
      entry,
      zone: null,
      stop,
      tp1,
      tp2,
      rr1: rr(entry, stop, tp1),
      rr2: rr(entry, stop, tp2),
      status,
      confirmation,
      warning,
      invalidation: `A close ${side === "long" ? "below" : "above"} ${stop.toFixed(dg)} (the last 1h swing ${side === "long" ? "low" : "high"}) ends the setup.`,
      basis: `${swingName} at ${trigger.price.toFixed(dg)}`,
    };
  };
  if (nearSwing) entries.push(continuation(nearSwing, "NEAR"));
  if (farSwing) entries.push(continuation(farSwing, "FAR"));

  const control = side === "long" ? `Buyers in control (${result.buyerControl.toFixed(0)}%)` : `Sellers in control (${result.sellerControl.toFixed(0)}%)`;
  return { side, reason: `${control}: daily and 4-hour lean ${side === "long" ? "up" : "down"}, so setups ${word} with them.`, entries };
}

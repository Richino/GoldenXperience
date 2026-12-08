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

export interface TradeSetup {
  kind: "PULLBACK" | "CONTINUATION";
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
  invalidation: string;
  basis: string;
}

export interface SetupRead {
  side: Side | null;
  reason: string;
  pullback: TradeSetup | null;
  continuation: TradeSetup | null;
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
    return { side: null, reason: "Not enough closed candles to read structure.", pullback: null, continuation: null };
  }

  let side: Side | null = args.forceSide ?? null;
  if (!side) {
    const bias = result.regime.higherBias;
    if (bias === "bullish" && result.buyerControl >= 50) side = "long";
    else if (bias === "bearish" && result.buyerControl <= 50) side = "short";
  }
  if (!side) {
    return { side: null, reason: "Daily and 4-hour charts do not agree on a side, so there is no setup.", pullback: null, continuation: null };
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

  // ---------- Pullback ----------
  let pullback: TradeSetup | null = null;
  const pick = behind[0]?.l;
  if (pick) {
    const half = 0.15 * a1;
    const zone = { low: pick.price - half, high: pick.price + half };
    const entry = side === "long" ? zone.high : zone.low;
    const stop = side === "long" ? zone.low - Math.max(0.25 * a1, 2 * spread) : zone.high + Math.max(0.25 * a1, 2 * spread);
    const { tp1, tp2 } = targets(entry, stop);
    let status: SetupStatus;
    let confirmation: string;
    if ((price - stop) * d <= 0) {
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
    pullback = {
      kind: "PULLBACK",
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
      invalidation: `A close ${side === "long" ? "below" : "above"} ${stop.toFixed(dg)} breaks the zone.`,
      basis: `${pick.tf} ${pick.kind}${pick.flipped ? " (broken level, retest)" : ""} · ${pick.touches} touches · ${pick.sources.join(", ")}`,
    };
  }

  // ---------- Continuation ----------
  let continuation: TradeSetup | null = null;
  const swingsAhead = (side === "long" ? h1.structure.swingHighs : h1.structure.swingLows).filter((s) => (s.price - price) * d > 0).slice(-6);
  // The most recent confirmed swing beyond price is the level a breakout must clear.
  const trigger = swingsAhead.at(-1)?.price;
  const protective = (side === "long" ? h1.structure.swingLows : h1.structure.swingHighs).filter((s) => (price - s.price) * d > 0).at(-1)?.price;
  if (trigger !== undefined) {
    const entry = trigger + d * (0.1 * a1 + spread / 2);
    let stop = protective !== undefined ? protective - d * 0.1 * a1 : entry - d * 1.5 * a1;
    if (Math.abs(entry - stop) > 2 * a4) stop = entry - d * 2 * a4;
    if (Math.abs(entry - stop) < 0.6 * a1) stop = entry - d * 0.6 * a1;
    const { tp1, tp2 } = targets(entry, stop);
    const wall = ahead(entry)[0];
    const risk = Math.abs(entry - stop);
    let status: SetupStatus;
    let confirmation: string;
    if (wall && Math.abs(wall.price - entry) < 0.5 * risk) {
      status = "NO_TRADE";
      confirmation = `${wall.tf} ${wall.kind} at ${wall.price.toFixed(dg)} is too close past the breakout.`;
    } else if (result.regime.phase === "OVEREXTENDED" || (price - entry) * d > a1) {
      status = "OVEREXTENDED";
      confirmation = "Price is already far past the breakout; wait for a pullback instead.";
    } else if ((price - trigger) * d <= 0) {
      status = "WAITING_FOR_BREAKOUT";
      confirmation = `Wait for a 15m close ${side === "long" ? "above" : "below"} ${trigger.toFixed(dg)} (the last 1h swing ${side === "long" ? "high" : "low"}).`;
    } else if ((last.close - trigger) * d > 0 && (last.close - last.open) * d > 0) {
      status = "ENTRY_CONFIRMED";
      confirmation = `15m candle closed ${side === "long" ? "above" : "below"} the swing ${side === "long" ? "high" : "low"} with direction.`;
    } else {
      status = "WAITING_FOR_CONFIRMATION";
      confirmation = `Price is through the level; wait for a 15m close ${side === "long" ? "above" : "below"} it.`;
    }
    if (blocked && status !== "OVEREXTENDED") {
      status = "NO_TRADE";
      confirmation = blocked;
    }
    continuation = {
      kind: "CONTINUATION",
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
      invalidation: `A close ${side === "long" ? "below" : "above"} ${stop.toFixed(dg)} (the last 1h swing ${side === "long" ? "low" : "high"}) ends the setup.`,
      basis: `Break of the last 1h swing ${side === "long" ? "high" : "low"} at ${trigger.toFixed(dg)}`,
    };
  }

  const control = side === "long" ? `Buyers in control (${result.buyerControl.toFixed(0)}%)` : `Sellers in control (${result.sellerControl.toFixed(0)}%)`;
  return { side, reason: `${control}: daily and 4-hour lean ${side === "long" ? "up" : "down"}, so setups ${word} with them.`, pullback, continuation };
}

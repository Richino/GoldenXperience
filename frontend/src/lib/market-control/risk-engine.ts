import type { MarketControlConfig } from "./configuration";
import { atr, lastFinite, mean } from "./math";
import type { MCCandle, RiskRead, SpreadSample, Timeframe, TimeframeAssessment } from "./types";

export const PRICE_ONLY_DISCLAIMER =
  "Price-only risk read: it cannot see scheduled economic releases or unexpected news until they show up in price and spread.";

const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23" });

/** Session label and liquidity flags from the NY clock (17:00 NY = rollover). */
export function sessionAt(ms: number): { session: string; lowLiquidity: boolean; rollover: boolean } {
  const parts = NY.formatToParts(new Date(ms));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const m = hour * 60 + minute;
  const rollover = m >= 16 * 60 + 45 && m < 17 * 60 + 30;
  let session = "Asia";
  if (m >= 3 * 60 && m < 8 * 60) session = "London";
  else if (m >= 8 * 60 && m < 12 * 60) session = "London/New York overlap";
  else if (m >= 12 * 60 && m < 17 * 60) session = "New York";
  const lowLiquidity = rollover || (m >= 17 * 60 && m < 19 * 60) || (weekday === "Fri" && m >= 15 * 60) || (weekday === "Sun");
  return { session, lowLiquidity, rollover };
}

/**
 * Market-derived risk only. `spreadHistory` is recent spreads (price units)
 * for the same pair, used as the "normal" baseline.
 */
export function assessRisk(args: {
  asOf: number;
  pipSize: number;
  m15: MCCandle[];
  h1: MCCandle[];
  tfs: Partial<Record<Timeframe, TimeframeAssessment>>;
  spread: SpreadSample | null;
  spreadHistory: number[];
  config: MarketControlConfig;
}): RiskRead {
  const { config } = args;
  const flags: string[] = [];
  let suppress = false;

  let spreadPips: number | null = null;
  let spreadRatio: number | null = null;
  if (args.spread) {
    const s = args.spread.ask - args.spread.bid;
    spreadPips = s / args.pipSize;
    const baseline = mean(args.spreadHistory.filter((v) => v > 0));
    if (baseline > 0) {
      spreadRatio = s / baseline;
      if (spreadRatio > config.risk.spreadRatioMax) {
        flags.push(`Spread is ${spreadRatio.toFixed(1)}x its recent average.`);
        suppress = true;
      }
    }
  }

  // ATR expansion: H1 ATR(14) against its average over the prior ~5 days.
  const h1Atr = atr(args.h1, config.atrPeriod);
  const nowAtr = lastFinite(h1Atr);
  const past = h1Atr.slice(-140, -20).filter(Number.isFinite);
  const atrExpansion = past.length && nowAtr > 0 ? nowAtr / mean(past) : 1;
  let volatility: RiskRead["volatility"] = atrExpansion < 0.6 ? "LOW" : "NORMAL";
  if (atrExpansion >= config.risk.atrExpansionElevated) volatility = "ELEVATED";
  if (atrExpansion >= config.risk.atrExpansionAbnormal) volatility = "ABNORMAL";

  const m15Atr = lastFinite(atr(args.m15, config.atrPeriod));
  const lastM15 = args.m15.at(-1);
  if (lastM15 && m15Atr > 0 && lastM15.high - lastM15.low > config.risk.candleAbnormalAtr * m15Atr) {
    flags.push("The last 15m candle is more than 3x its ATR: a volatility spike.");
    volatility = "ABNORMAL";
  }
  const prevM15 = args.m15.at(-2);
  if (lastM15 && prevM15 && m15Atr > 0 && Math.abs(lastM15.open - prevM15.close) > config.risk.gapAtr * m15Atr) {
    flags.push("Price gapped between the last two 15m candles.");
  }
  if (volatility === "ABNORMAL") suppress = true;

  const s = sessionAt(args.asOf);
  if (s.rollover) flags.push("Daily rollover window (around 17:00 New York): spreads widen.");
  if (s.lowLiquidity) {
    flags.push(`Low-liquidity period (${s.session}).`);
    suppress = true;
  }

  const d1 = args.tfs.D1?.score ?? 0;
  const h4 = args.tfs.H4?.score ?? 0;
  if (Math.sign(d1) !== Math.sign(h4) && Math.abs(d1) > 0.15 && Math.abs(h4) > 0.15) flags.push("D1 and H4 point in opposite directions.");

  return { suppressEntries: suppress, flags, spreadPips, spreadRatio, atrExpansion, volatility, session: s.session, disclaimer: PRICE_ONLY_DISCLAIMER };
}

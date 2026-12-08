import type { MarketControlConfig } from "./configuration";
import type { SetupRead } from "./trade-setup-generator";
import type { ComponentScores, ControlClass, MarketControlResult, MarketPhase, PriceLevel, Timeframe } from "./types";
import { TIMEFRAMES } from "./types";

/**
 * Compact, JSON-safe read for the API and the panel. Drops swing arrays and
 * other internals the UI does not draw.
 */
export interface MarketControlLevelView {
  price: number;
  kind: "support" | "resistance";
  strength: number;
  distanceAtr: number;
  touches: number;
  sources: string[];
  flipped: boolean;
}

export interface MarketControlTimeframeView {
  timeframe: Timeframe;
  weight: number;
  score: number;
  components: ComponentScores;
  contributions: ComponentScores;
  atr: number;
  structure: { state: string; lastEvent: string | null; barsSinceEvent: number | null; sequence: number; rangePosition: number; parts: Record<string, number> };
  momentum: { state: string; roc: Record<string, number>; emaSlope: number; candleConsistency: number; acceleration: number; parts: Record<string, number> };
  pressure: { volumeWeighted: boolean; parts: Record<string, number> };
  trend: { strength: number; adx: number | null; plusDi: number | null; minusDi: number | null; parts: Record<string, number> };
  levels: { support: MarketControlLevelView | null; resistance: MarketControlLevelView | null; parts: Record<string, number> };
}

export interface MarketControlView {
  instrument: string;
  asOf: string;
  provisional: boolean;
  buyerControl: number;
  sellerControl: number;
  marketScore: number;
  classification: ControlClass;
  phase: MarketPhase;
  phaseReasons: string[];
  reversalRisk: "LOW" | "ELEVATED" | "HIGH";
  trendStrength: number | null;
  momentum: { direction: "up" | "down" | "flat"; state: string } | null;
  risk: { suppressEntries: boolean; flags: string[]; spreadPips: number | null; spreadRatio: number | null; volatility: string; session: string; atrExpansion: number; disclaimer: string };
  timeframes: MarketControlTimeframeView[];
  /** Nearest levels on H4 and H1 above and below price, strongest first within each side. */
  keyLevels: Array<MarketControlLevelView & { timeframe: Timeframe }>;
  explanation: string[];
  configVersion: string;
  /** Pullback and continuation entries from structure (confirmed reads only). */
  setups: SetupRead | null;
}

const level = (l: PriceLevel | null): MarketControlLevelView | null =>
  l ? { price: l.price, kind: l.kind, strength: l.strength, distanceAtr: l.distanceAtr, touches: l.touches, sources: l.sources, flipped: l.flipped } : null;

export function toMarketControlView(result: MarketControlResult, config: MarketControlConfig, setups: SetupRead | null = null): MarketControlView {
  const timeframes: MarketControlTimeframeView[] = [];
  for (const tf of TIMEFRAMES) {
    const a = result.timeframes[tf];
    if (!a) continue;
    const ev = a.structure.lastEvent;
    timeframes.push({
      timeframe: tf,
      weight: result.weightsUsed[tf],
      score: a.score,
      components: a.components,
      contributions: a.contributions,
      atr: a.atr,
      structure: {
        state: a.structure.state,
        lastEvent: ev ? `${ev.direction} ${ev.kind === "CHOCH" ? "change of character" : "break of structure"}` : null,
        barsSinceEvent: a.structure.barsSinceEvent,
        sequence: a.structure.sequence,
        rangePosition: a.structure.rangePosition,
        parts: a.structure.parts,
      },
      momentum: { state: a.momentum.state, roc: a.momentum.roc, emaSlope: a.momentum.emaSlope, candleConsistency: a.momentum.candleConsistency, acceleration: a.momentum.acceleration, parts: a.momentum.parts },
      pressure: { volumeWeighted: a.pressure.volumeWeighted, parts: a.pressure.parts },
      trend: { strength: a.trend.strength, adx: a.trend.adx, plusDi: a.trend.plusDi, minusDi: a.trend.minusDi, parts: a.trend.parts },
      levels: { support: level(a.levels.nearestSupport), resistance: level(a.levels.nearestResistance), parts: a.levels.parts },
    });
  }

  const keyLevels: MarketControlView["keyLevels"] = [];
  for (const tf of ["H4", "H1"] as const) {
    const a = result.timeframes[tf];
    if (!a) continue;
    for (const kind of ["resistance", "support"] as const) {
      a.levels.levels
        .filter((l) => l.kind === kind && l.distanceAtr <= 4)
        .sort((x, y) => x.distanceAtr - y.distanceAtr)
        .slice(0, 2)
        .forEach((l) => keyLevels.push({ ...level(l)!, timeframe: tf }));
    }
  }
  keyLevels.sort((a, b) => b.price - a.price);

  const h1 = result.timeframes.H1;
  const h4 = result.timeframes.H4;
  return {
    instrument: result.instrument,
    asOf: new Date(result.asOf).toISOString(),
    provisional: result.provisional,
    buyerControl: result.buyerControl,
    sellerControl: result.sellerControl,
    marketScore: result.marketScore,
    classification: result.classification,
    phase: result.regime.phase,
    phaseReasons: result.regime.reasons,
    reversalRisk: result.regime.reversalRisk,
    trendStrength: h4 ? h4.trend.strength : null,
    momentum: h1 ? { direction: h1.momentum.score > 0.1 ? "up" : h1.momentum.score < -0.1 ? "down" : "flat", state: h1.momentum.state } : null,
    risk: {
      suppressEntries: result.risk.suppressEntries,
      flags: result.risk.flags,
      spreadPips: result.risk.spreadPips,
      spreadRatio: result.risk.spreadRatio,
      volatility: result.risk.volatility,
      session: result.risk.session,
      atrExpansion: result.risk.atrExpansion,
      disclaimer: result.risk.disclaimer,
    },
    timeframes,
    keyLevels,
    explanation: result.explanation,
    configVersion: config.version,
    setups,
  };
}

export interface MarketControlHistoryPoint {
  /** H4 close time, ISO. */
  t: string;
  buyer: number;
  phase: MarketPhase;
}

/** Out-of-sample record shown beside every read. Source: api-server/research-v2/market-control-v1/REPORT.md. */
export const MARKET_CONTROL_VALIDATION = {
  verdict: "NO_EDGE" as const,
  instrument: "EUR_USD",
  period: "2020–2026, 10,783 H4 decisions, real OANDA bid/ask",
  testAccuracy: { "12h": 0.491, "24h": 0.49, "48h": 0.513, "72h": 0.503, "5d": 0.496 },
  walkForward24h: { accuracy: 0.469, netPipsPerTrade: -3.65, profitFactor: 0.8, trades: 600 },
  summary:
    "Out of sample this score called EUR/USD direction no better than a coin flip at 12 hours to 5 days and lost about the spread per trade. Read it as a description of who has been in control, not a forecast.",
};

/**
 * Replay of these exact setups on EUR/USD 2020–2026 (H4 decisions, real bid/ask,
 * 0.2 pip slippage, 24h order life, 5-day max hold, stop assumed first when both
 * are hit in one 15m bar). Source: api-server/research-v2/market-control-v1/summary.json.
 */
/**
 * Audited no-stop replay (backtest-swing.mts), EUR/USD 2020–2026, bid/ask,
 * 0.2 pip slippage a side, 0.5 pip financing per night (Wednesday x3), stop
 * first when a bar touches both, no target on the fill bar. Each trade closes
 * at its target or after 5 days. Denominators: fillRate = orders placed;
 * targetRate, profitRate and averages = filled trades.
 */
export const SETUP_RECORD = {
  PULLBACK_NEAR: { target: "TP1", trades: 1295, fillRate: 0.81, targetRate: 0.87, profitRate: 0.876, avgPips: -0.2, avgWinPips: 12, avgLossPips: -89, worstLossPips: -340, worstOpenPips: -363, label: "No edge" },
  PULLBACK_FAR: { target: "TP1", trades: 469, fillRate: 0.31, targetRate: 0.9, profitRate: 0.902, avgPips: 0.5, avgWinPips: 10, avgLossPips: -89, worstLossPips: -241, worstOpenPips: -329, label: "No edge" },
  CONTINUATION_NEAR: { target: "TP2", trades: 505, fillRate: 0.83, targetRate: 0.37, profitRate: 0.58, avgPips: 0.3, avgWinPips: 56, avgLossPips: -77, worstLossPips: -388, worstOpenPips: -412, label: "No edge" },
  CONTINUATION_FAR: { target: "TP2", trades: 360, fillRate: 0.5, targetRate: 0.31, profitRate: 0.539, avgPips: 0.0, avgWinPips: 62, avgLossPips: -73, worstLossPips: -315, worstOpenPips: -369, label: "No edge" },
} as const;
export const MAX_HOLD_DAYS = 5;

/**
 * v2.1 swing setups (always four: pullback close/far, continuation close/far),
 * replayed with backtest-swing.mts (EUR/USD 2020–2026, bid/ask, confirmation
 * entry, half off at TP1 then break-even stop to TP2, hard stop, 120h max hold,
 * 0.5 pip financing a night). Setups the rules flag as weak did about the same
 * as clean ones, so one record per setup. Continuation far almost never passes
 * the confirmation step (3 fills), so its record is the resting stop order.
 * See research-v2/market-control-swing-v2/REPORT.md. Denominators: fillRate =
 * orders placed; every other rate and average = filled trades.
 */
export const SWING_RECORD = {
  PULLBACK_NEAR: { trades: 523, fillRate: 0.26, tp1Rate: 0.22, tp2Rate: 0.1, stopRate: 0.78, avgPips: -3.8, avgR: -0.26, avgWinPips: 41, avgLossPips: -17, worstLossPips: -60, label: "Losing", entry: "confirm" },
  PULLBACK_FAR: { trades: 117, fillRate: 0.06, tp1Rate: 0.22, tp2Rate: 0.09, stopRate: 0.77, avgPips: -4.9, avgR: -0.35, avgWinPips: 37, avgLossPips: -18, worstLossPips: -61, label: "Losing", entry: "confirm" },
  CONTINUATION_NEAR: { trades: 212, fillRate: 0.03, tp1Rate: 0.32, tp2Rate: 0.14, stopRate: 0.67, avgPips: -1.7, avgR: -0.02, avgWinPips: 43, avgLossPips: -24, worstLossPips: -63, label: "Losing", entry: "confirm" },
  CONTINUATION_FAR: { trades: 292, fillRate: 0.16, tp1Rate: 0.42, tp2Rate: 0.14, stopRate: 0.58, avgPips: -4.5, avgR: -0.16, avgWinPips: 30, avgLossPips: -30, worstLossPips: -72, label: "Losing", entry: "resting" },
} as const;

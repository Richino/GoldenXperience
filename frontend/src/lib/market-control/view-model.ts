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
export const SETUP_RECORD = {
  PULLBACK: { target: "TP1", trades: 910, winRate: 0.408, avgR: -0.086, testAvgR: -0.108, verdict: "Loses after spread" },
  CONTINUATION: { target: "TP2", trades: 264, winRate: 0.379, avgR: 0.082, testAvgR: 0.204, verdict: "Small positive, not proven" },
} as const;

import type { Timeframe } from "./types";

/**
 * Every weight and threshold here is a HYPOTHESIS taken from the spec, not a
 * fitted value. The backtester reports how they perform out of sample; do not
 * tune them against the untouched test period.
 */
export interface TimeframeSettings {
  weight: number;
  lookback: number;
  /** Bars each side for a confirmed swing pivot. */
  pivotReach: number;
  /** Nominal candle duration in ms (D1 = one 17:00 NY trading day). */
  durationMs: number;
}

export interface MarketControlConfig {
  version: string;
  timeframes: Record<Timeframe, TimeframeSettings>;
  componentWeights: { structure: number; momentum: number; pressure: number; trend: number; levels: number };
  atrPeriod: number;
  momentumLookbacks: number[];
  emaFast: number;
  emaMid: number;
  emaSlow: number;
  emaSlopeBars: number;
  consistencyBars: number;
  pressureBars: number;
  adxPeriod: number;
  efficiencyBars: number;
  persistenceBars: number;
  /** Bars over which a BOS/CHoCH loses half its weight. */
  structureHalfLife: number;
  levelClusterAtr: number;
  levelMaxDistanceAtr: number;
  /** Buyer-control thresholds (percent) for the classification table. */
  thresholds: { strong: number; normal: number; slight: number };
  risk: {
    spreadRatioMax: number;
    atrExpansionAbnormal: number;
    atrExpansionElevated: number;
    candleAbnormalAtr: number;
    gapAtr: number;
  };
}

const HOUR = 3_600_000;

export const DEFAULT_MARKET_CONTROL_CONFIG: MarketControlConfig = {
  version: "market-control-v1",
  timeframes: {
    D1: { weight: 0.3, lookback: 252, pivotReach: 3, durationMs: 24 * HOUR },
    H4: { weight: 0.35, lookback: 360, pivotReach: 3, durationMs: 4 * HOUR },
    H1: { weight: 0.25, lookback: 240, pivotReach: 3, durationMs: HOUR },
    M15: { weight: 0.1, lookback: 480, pivotReach: 3, durationMs: HOUR / 4 },
  },
  componentWeights: { structure: 0.35, momentum: 0.25, pressure: 0.2, trend: 0.1, levels: 0.1 },
  atrPeriod: 14,
  momentumLookbacks: [5, 10, 20],
  emaFast: 20,
  emaMid: 50,
  emaSlow: 200,
  emaSlopeBars: 5,
  consistencyBars: 12,
  pressureBars: 20,
  adxPeriod: 14,
  efficiencyBars: 20,
  persistenceBars: 50,
  structureHalfLife: 30,
  levelClusterAtr: 0.35,
  levelMaxDistanceAtr: 6,
  thresholds: { strong: 80, normal: 65, slight: 55 },
  risk: {
    spreadRatioMax: 2.5,
    atrExpansionAbnormal: 2.2,
    atrExpansionElevated: 1.5,
    candleAbnormalAtr: 3,
    gapAtr: 1,
  },
};

/** Weights normalised to sum to 1 over the timeframes that have enough data. */
export function normalizedWeights(config: MarketControlConfig, available: Timeframe[]): Record<Timeframe, number> {
  const out: Record<Timeframe, number> = { D1: 0, H4: 0, H1: 0, M15: 0 };
  const total = available.reduce((sum, tf) => sum + config.timeframes[tf].weight, 0);
  if (total <= 0) return out;
  for (const tf of available) out[tf] = config.timeframes[tf].weight / total;
  return out;
}

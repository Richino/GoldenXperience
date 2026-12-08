import type { StrategyConfig } from "./types";

export const FX_BASELINE: Readonly<StrategyConfig> = {
  variant: "FX", barMinutes: 5, ma: "EMA", maPeriod: 20, breakout: 8,
  efficiencyLength: 12, efficiencyThreshold: 0.4, noiseSessions: 14, noiseMultiplier: 1,
  noisePercentile: null, rangeLength: 14, stop: "range", stopMultiplier: 2, exit: { kind: "close" },
  alignment: [], session: "all", omit: [],
  slippagePips: 0.2, pipSize: 0.0001, costScale: 1, maxSpreadPips: 2,
  relativeSpreadLimit: 3, volatilityLimit: 4,
  riskFraction: 0.005, initialEquity: 100_000, minUnits: 1, unitStep: 1,
  marginRate: 0.05, contractSize: 1, quoteToAccount: 1, commissionPipsPerSide: 0, rolloverPips: 0.5,
};

export const REFERENCE: Readonly<StrategyConfig> = {
  ...FX_BASELINE, variant: "R", exit: { kind: "trailing", multiplier: 3.5 },
};

export const FX_SWING: Readonly<StrategyConfig> = {
  ...FX_BASELINE, barMinutes: 60, exit: { kind: "swing-close", days: 5 },
};

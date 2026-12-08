import type { StrategyConfig } from "./types";

export interface Trial { name: string; config: StrategyConfig }
export function sensitivity(base: StrategyConfig): Trial[] {
  const variants: [string, Partial<StrategyConfig>][] = [];
  for (const ma of ["EMA", "SMA"] as const) for (const maPeriod of [20, 50]) {
    if (ma !== base.ma || maPeriod !== base.maPeriod) variants.push([ma + " " + maPeriod, { ma, maPeriod }]);
  }
  for (const breakout of [6, 12, 20]) variants.push(["Breakout " + breakout, { breakout }]);
  for (const efficiencyLength of [8, 12, 20]) for (const efficiencyThreshold of [0.3, 0.4, 0.5, 0.6]) {
    if (efficiencyLength !== 12 || efficiencyThreshold !== 0.4) {
      variants.push(["ER " + efficiencyLength + " / " + efficiencyThreshold, { efficiencyLength, efficiencyThreshold }]);
    }
  }
  for (const noiseSessions of [14, 20, 30, 60]) for (const noiseMultiplier of [0.75, 1, 1.25, 1.5]) {
    if (noiseSessions !== 14 || noiseMultiplier !== 1) {
      variants.push(["Noise " + noiseSessions + " / " + noiseMultiplier, { noiseSessions, noiseMultiplier }]);
    }
  }
  for (const noisePercentile of [0.6, 0.75, 0.9]) variants.push(["Noise percentile " + noisePercentile, { noisePercentile }]);
  for (const [label, alignment] of [["H1", [60]], ["H4", [240]], ["D1", [1440]], ["H1/H4", [60, 240]]] as const) {
    variants.push(["Alignment " + label, { alignment }]);
  }
  variants.push(["M15", { barMinutes: 15 }]);
  return [{ name: "Fixed baseline", config: base }, ...variants.map(([name, delta]) => ({ name, config: { ...base, ...delta } }))];
}

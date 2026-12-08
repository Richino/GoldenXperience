import type { Trial } from "./parameter-search";
import type { StrategyConfig } from "./types";

export function ablations(base: StrategyConfig): Trial[] {
  const trials: Trial[] = (["trend", "breakout", "efficiency", "noise"] as const).map(filter => ({
    name: "Without " + filter, config: { ...base, omit: [filter] },
  }));
  trials.push({ name: "Without session restriction", config: { ...base, session: "unrestricted" } });
  return trials;
}

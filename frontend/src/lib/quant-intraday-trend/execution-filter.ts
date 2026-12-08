import type { StrategyConfig } from "./types";

export function spreadLimit(sessionSpread: number | undefined, config: StrategyConfig) {
  const absolute = config.maxSpreadPips * config.pipSize;
  return sessionSpread === undefined ? absolute : Math.min(absolute, sessionSpread * config.relativeSpreadLimit);
}

export function executableSpread(bid: number, ask: number, limit: number) {
  return Number.isFinite(bid) && Number.isFinite(ask) && ask >= bid && ask - bid <= limit + 1e-12;
}

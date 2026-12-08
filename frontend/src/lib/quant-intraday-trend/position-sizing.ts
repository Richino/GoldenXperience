import type { StrategyConfig } from "./types";

export function sizePosition(equity: number, execution: number, risk: number, config: StrategyConfig) {
  const basis = config.contractSize * config.quoteToAccount;
  const riskLimited = equity * config.riskFraction / (risk * basis);
  const marginLimited = equity / (execution * basis * config.marginRate);
  const units = Math.floor(Math.min(riskLimited, marginLimited) / config.unitStep) * config.unitStep;
  return Number.isFinite(units) && units >= config.minUnits ? units : 0;
}

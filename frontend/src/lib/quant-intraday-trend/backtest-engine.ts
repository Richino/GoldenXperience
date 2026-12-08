import { execute, type ExecutionInput } from "./execution-simulator";
import type { Signal, StrategyConfig, Trade } from "./types";

export interface Period { from: number; to: number }
export function replay(input: ExecutionInput, signals: readonly Signal[], config: StrategyConfig, period: Period) {
  const trades: Trade[] = [];
  let nextEntry = period.from;
  let equity = config.initialEquity;
  let eligible = 0;
  for (const signal of signals) {
    if (signal.time >= period.to) break;
    if (signal.time < period.from) continue;
    eligible++;
    if (signal.time < nextEntry) continue;
    const trade = execute(input, signal, config, equity, period.to);
    if (!trade) continue;
    equity += trade.netR * signal.stopDistance * trade.units * config.contractSize * config.quoteToAccount;
    trades.push({ ...trade, equityAfter: equity });
    nextEntry = trade.exit + 60_000;
  }
  return { trades, eligible };
}

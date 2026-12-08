import { DEFAULT_MARKET_CONTROL_CONFIG } from "../../src/lib/market-control/configuration";
import { computeMarketControl } from "../../src/lib/market-control/engine";
import type { MCCandle, Timeframe } from "../../src/lib/market-control/types";
import type { Bar, Direction } from "../../src/lib/quant-intraday-trend/types";

export function marketControlDecisions(higher: Record<Timeframe, readonly Bar[]>, until: number) {
  const config = DEFAULT_MARKET_CONTROL_CONFIG;
  const tfs = ["M15", "H1", "H4", "D1"] as const;
  const index = { M15: 0, H1: 0, H4: 0, D1: 0 };
  const signals = new Map<number, Direction>();
  for (const h4 of higher.H4) {
    if (h4.end >= until) break;
    const candles = {} as Record<Timeframe, MCCandle[]>;
    for (const tf of tfs) {
      const data = higher[tf];
      while (data[index[tf]]?.end <= h4.end) index[tf]++;
      candles[tf] = data.slice(Math.max(0, index[tf] - config.timeframes[tf].lookback), index[tf])
        .map(b => ({ time: b.time, ...b.mid, volume: 0 }));
    }
    if (!tfs.every(tf => candles[tf].length >= config.emaMid)) continue;
    const spread = { bid: h4.bid.close, ask: h4.ask.close };
    const recent = higher.M15.slice(Math.max(0, index.M15 - 480), index.M15 - 1)
      .map(b => b.ask.close - b.bid.close);
    const r = computeMarketControl({ instrument: "EUR_USD", asOf: h4.end, pipSize: 0.0001, candles, spread, spreadHistory: recent });
    if (r.risk.suppressEntries) continue;
    if (r.buyerControl >= 55) signals.set(h4.end, 1);
    if (r.buyerControl <= 45) signals.set(h4.end, -1);
  }
  return signals;
}

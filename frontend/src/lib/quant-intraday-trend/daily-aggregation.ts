import { lowerBound } from "./execution-simulator";
import { DAY, MINUTE, type Bar, type Candle, type OHLC } from "./types";
import { local } from "./session-manager";

export function aggregateTradingDays(candles: readonly Candle[]): Bar[] {
  const first = Math.floor(candles[0].time / DAY) * DAY - DAY;
  const last = candles[candles.length - 1].time + MINUTE;
  const opens: number[] = [];
  for (let date = first; date < last + DAY; date += DAY) {
    for (const hours of [21, 22]) {
      const time = date + hours * 60 * MINUTE;
      const stamp = local(time, "America/New_York");
      if (stamp.minute === 1020) opens.push(time);
    }
  }
  const output: Bar[] = [];
  for (let i = 0; i + 1 < opens.length; i++) {
    const time = opens[i], end = opens[i + 1];
    if (time < candles[0].time || end > last) continue;
    const firstMinute = lowerBound(candles, time, c => c.time);
    const stop = lowerBound(candles, end, c => c.time);
    if (stop - firstMinute < 22 * 60) continue;
    const combine = (side: "mid" | "bid" | "ask"): OHLC => {
      const { open } = candles[firstMinute][side];
      let high = -Infinity, low = Infinity;
      for (let j = firstMinute; j < stop; j++) {
        high = Math.max(high, candles[j][side].high);
        low = Math.min(low, candles[j][side].low);
      }
      return { open, high, low, close: candles[stop - 1][side].close };
    };
    output.push({ time, end, firstMinute, lastMinute: stop - 1, mid: combine("mid"), bid: combine("bid"), ask: combine("ask") });
  }
  return output;
}

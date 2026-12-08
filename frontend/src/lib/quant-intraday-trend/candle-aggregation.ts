import { MINUTE, type Bar, type Candle, type OHLC } from "./types";

export function aggregate(candles: readonly Candle[], minutes: number): Bar[] {
  const duration = minutes * MINUTE;
  const result: Bar[] = [];
  let i = 0;
  while (i < candles.length) {
    const first = candles[i];
    const time = Math.floor(first.time / duration) * duration;
    const end = time + duration;
    let next = i + 1;
    while (next < candles.length && candles[next].time < end) next++;
    if (first.time === time && next - i === minutes) {
      const combine = (side: "mid" | "bid" | "ask"): OHLC => {
        let high = first[side].high, low = first[side].low;
        for (let j = i + 1; j < next; j++) {
          high = Math.max(high, candles[j][side].high);
          low = Math.min(low, candles[j][side].low);
        }
        return { open: first[side].open, high, low, close: candles[next - 1][side].close };
      };
      result.push({ time, end, firstMinute: i, lastMinute: next - 1, mid: combine("mid"), bid: combine("bid"), ask: combine("ask") });
    }
    i = next;
  }
  return result;
}

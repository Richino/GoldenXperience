import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DAY, MINUTE, type Candle, type OHLC } from "./types";

const iso = (t: number) => new Date(t).toISOString();

export function loadOandaCache(directory: string) {
  return loadMbaCache(directory, "EUR_USD", "OANDA v20 instrument candles (M1 MBA)");
}

export function loadMbaCache(directory: string, instrument: string, source: string) {
  const files = readdirSync(directory).filter(f => /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const hash = createHash("sha256");
  const candles: Candle[] = [];
  const byYear: Record<string, number> = {};
  const gaps: { previous: string; next: string; minutesMissing: number }[] = [];
  let previous = -Infinity;
  let expectedFrom: string | undefined;
  let largestWindow = 0;
  for (const file of files) {
    const [from, to] = file.slice(0, -5).split("_");
    if (expectedFrom !== undefined && from !== expectedFrom) throw new Error("Missing or overlapping cache window at " + file);
    expectedFrom = to;
    const start = Date.parse(from), end = Date.parse(to);
    const contents = readFileSync(join(directory, file));
    hash.update(file).update(contents);
    const rows = JSON.parse(contents.toString()) as unknown[];
    largestWindow = Math.max(largestWindow, rows.length);
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 13 || !row.every(Number.isFinite)) throw new Error("Invalid MBA candle in " + file);
      const [time] = row as number[];
      if (time <= previous || time % MINUTE || time < start || time >= end) throw new Error("Incorrect M1 time in " + file);
      const prices = (i: number): OHLC => {
        const [open, high, low, close] = row.slice(i, i + 4) as number[];
        if (low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) throw new Error("Invalid OHLC in " + file);
        return { open, high, low, close };
      };
      const mid = prices(1), bid = prices(5), ask = prices(9);
      if (bid.open > ask.open || bid.close > ask.close) throw new Error("Crossed quotes in " + file);
      if (Number.isFinite(previous) && time - previous >= 10 * MINUTE) {
        gaps.push({ previous: iso(previous), next: iso(time), minutesMissing: (time - previous) / MINUTE - 1 });
      }
      candles.push({ time, mid, bid, ask });
      previous = time;
      const year = new Date(time).getUTCFullYear();
      byYear[year] = (byYear[year] ?? 0) + 1;
    }
  }
  if (!candles.length) throw new Error("No MBA M1 data in cache.");
  const first = candles[0].time, last = candles[candles.length - 1].time;
  return {
    candles,
    coverage: {
      instrument, dataset: hash.digest("hex"), source,
      windows: files.length, largestWindow, requestedFrom: files[0].slice(0, 10), requestedTo: expectedFrom,
      first: iso(first), last: iso(last), rows: candles.length, byYear,
      years: (last - first) / (365.25 * DAY), missingCalendarMinutes: (last - first) / MINUTE + 1 - candles.length,
      gapsOfNineMinutesOrMore: gaps.length, subDayGapsOfNineMinutesOrMore: gaps.filter(gap => gap.minutesMissing < 1440).length,
      largestGaps: gaps.sort((a, b) => b.minutesMissing - a.minutesMissing).slice(0, 12),
    },
  };
}

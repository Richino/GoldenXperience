import { fromAppCandles } from "../../frontend/src/lib/market-control/data-provider.js";
import type { MCCandle } from "../../frontend/src/lib/market-control/types.js";
import { zoneHistory, type ZoneHistory } from "../../frontend/src/lib/market-control/zone-history.js";
import { pipSizeFor } from "../../frontend/src/lib/instruments/catalog.js";
import type { Candle } from "../../frontend/src/types/forex.js";

/** Loads up to `count` candles ending before `to` (ISO), oldest first. */
type PagedLoader = (instrument: string, granularity: string, count: number, to?: string) => Promise<Candle[]>;

const YEARS = 5;
const PAGE = 5000;
const DAY = 86_400_000;
/** Five years of H1 is about 31k candles; refreshed hourly so new visits show up. */
const CACHE_MS = 60 * 60_000;

/** Zone history over the last five years, from H1 and daily candles (price only). */
export class ZoneHistoryService {
  private cache = new Map<string, { expiresAt: number; data: Promise<{ d1: MCCandle[]; h1: MCCandle[] }> }>();

  constructor(private load: PagedLoader) {}

  private candles(instrument: string) {
    const hit = this.cache.get(instrument);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
    const data = (async () => {
      const start = Date.now() - YEARS * 365.25 * DAY;
      const h1: MCCandle[] = [];
      let to: string | undefined;
      // Page backwards until five years are covered (max ~8 requests).
      for (let page = 0; page < 10; page++) {
        const batch = fromAppCandles(await this.load(instrument, "H1", PAGE, to)).candles;
        if (!batch.length) break;
        h1.unshift(...batch.filter((c) => !h1.length || c.time < h1[0]!.time));
        if (batch[0]!.time <= start || batch.length < PAGE / 2) break;
        to = new Date(batch[0]!.time).toISOString();
      }
      // Daily: five years plus the 20-day trend window.
      const d1 = fromAppCandles(await this.load(instrument, "D", Math.ceil(YEARS * 261) + 40)).candles;
      return { d1, h1: h1.filter((c) => c.time >= start) };
    })();
    this.cache.set(instrument, { expiresAt: Date.now() + CACHE_MS, data });
    data.catch(() => this.cache.delete(instrument));
    return data;
  }

  async read(instrument: string, q: { low: number; high: number; side: "long" | "short"; approach: "below" | "above"; entry: number }): Promise<ZoneHistory & { years: number; instrument: string }> {
    const { d1, h1 } = await this.candles(instrument);
    if (h1.length < 1000 || d1.length < 60) throw new Error("Not enough price history for this pair.");
    return { instrument, years: YEARS, ...zoneHistory({ d1, bars: h1, ...q, pipSize: pipSizeFor(instrument), now: Date.now() }) };
  }
}

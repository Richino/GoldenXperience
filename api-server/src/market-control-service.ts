import { DEFAULT_MARKET_CONTROL_CONFIG as CONFIG } from "../../frontend/src/lib/market-control/configuration.js";
import { CandleSeriesIndex, fromAppCandles, GRANULARITY } from "../../frontend/src/lib/market-control/data-provider.js";
import { computeMarketControl } from "../../frontend/src/lib/market-control/engine.js";
import type { MCCandle, Timeframe } from "../../frontend/src/lib/market-control/types.js";
import {
  MARKET_CONTROL_VALIDATION,
  toMarketControlView,
  type MarketControlHistoryPoint,
  type MarketControlView,
} from "../../frontend/src/lib/market-control/view-model.js";
import { pipSizeFor, precisionFor } from "../../frontend/src/lib/instruments/catalog.js";
import { generateSetups } from "../../frontend/src/lib/market-control/trade-setup-generator.js";
import { describeReplacement, generateSwingSetups, type SwingRead } from "../../frontend/src/lib/market-control/swing-setup-generator.js";
import type { Candle } from "../../frontend/src/types/forex.js";

type CandleLoader = (instrument: string, granularity: string, count: number) => Promise<{ candles: Candle[]; live: boolean }>;
type QuoteLoader = (instrument: string) => Promise<{ bid: number; ask: number } | null>;

const H = 3_600_000;
const DURATION: Record<Timeframe, number> = { D1: 24 * H, H4: 4 * H, H1: H, M15: H / 4 };
/** H4 closes drawn in the history chart (60 = about two trading weeks). */
const HISTORY_POINTS = 60;
/** Extra bars per timeframe so the oldest history point still has a full lookback. */
const HISTORY_EXTRA: Record<Timeframe, number> = { D1: 15, H4: HISTORY_POINTS, H1: HISTORY_POINTS * 4, M15: HISTORY_POINTS * 16 };
/** Confirmed reads and history change only when candles close; provisional reads are reused briefly. */
const PROVISIONAL_REUSE_MS = 15_000;
const SPREAD_SAMPLES = 240;
/** H1 bars for the swing generator's 30-day reach and 60-day move profiles. */
const SWING_H1_BARS = 24 * 62;

/** v2 swing setups (not yet validated; see research-v2/market-control-swing-v2) plus why a setup changed since the last read. */
/** replaced is keyed `${kind}_${reach}`, e.g. PULLBACK_NEAR. */
export type SwingSnapshot = SwingRead & { replaced: Record<string, string | null> };

export interface MarketControlSnapshot {
  instrument: string;
  confirmed: MarketControlView | null;
  provisional: MarketControlView | null;
  history: MarketControlHistoryPoint[];
  spread: { bid: number; ask: number; pips: number } | null;
  validation: typeof MARKET_CONTROL_VALIDATION;
  live: boolean;
  generatedAt: string;
  swing: SwingSnapshot | null;
}

/**
 * Runs the deterministic Market Control engine on the app's cached OANDA
 * candles. Confirmed reads use closed candles only and are cached until the
 * next M15 close; the provisional read adds the forming candles and the live
 * spread. Nothing here places or suggests orders.
 */
export class MarketControlService {
  private confirmedCache = new Map<string, { key: number; view: MarketControlView | null; history: MarketControlHistoryPoint[]; swing: SwingSnapshot | null }>();
  private snapshotCache = new Map<string, { expiresAt: number; result: Promise<MarketControlSnapshot> }>();
  private spreads = new Map<string, number[]>();

  constructor(private loadCandles: CandleLoader, private loadQuote: QuoteLoader) {}

  snapshot(instrument: string): Promise<MarketControlSnapshot> {
    const now = Date.now();
    const hit = this.snapshotCache.get(instrument);
    if (hit && hit.expiresAt > now) return hit.result;
    const result = this.build(instrument);
    this.snapshotCache.set(instrument, { expiresAt: now + PROVISIONAL_REUSE_MS, result });
    result.catch(() => {
      if (this.snapshotCache.get(instrument)?.result === result) this.snapshotCache.delete(instrument);
    });
    return result;
  }

  private async build(instrument: string): Promise<MarketControlSnapshot> {
    const tfs: Timeframe[] = ["D1", "H4", "H1", "M15"];
    // One retry per timeframe: a single dropped OANDA request should not blank the read.
    const loadOne = async (tf: Timeframe) => {
      const count = Math.max(CONFIG.timeframes[tf].lookback + HISTORY_EXTRA[tf] + 5, tf === "H1" ? SWING_H1_BARS : 0);
      const first = await this.loadCandles(instrument, GRANULARITY[tf], count).catch(() => ({ candles: [] as Candle[], live: false }));
      if (first.live) return first;
      await new Promise((r) => setTimeout(r, 800));
      return this.loadCandles(instrument, GRANULARITY[tf], count).catch(() => first);
    };
    const [loaded, quote] = await Promise.all([
      Promise.all(tfs.map(loadOne)),
      this.loadQuote(instrument).catch(() => null),
    ]);
    const live = loaded.every((l) => l.live);
    const closed = {} as Record<Timeframe, MCCandle[]>;
    const forming = {} as Record<Timeframe, MCCandle | null>;
    tfs.forEach((tf, i) => {
      const split = fromAppCandles(loaded[i]!.candles);
      closed[tf] = split.candles;
      forming[tf] = split.forming;
    });
    const pip = pipSizeFor(instrument);
    const samples = this.spreads.get(instrument) ?? [];
    if (quote && quote.ask > quote.bid) {
      samples.push(quote.ask - quote.bid);
      if (samples.length > SPREAD_SAMPLES) samples.shift();
      this.spreads.set(instrument, samples);
    }
    // Need a handful of samples before "spread vs normal" means anything.
    const spreadHistory = samples.length >= 10 ? samples.slice(0, -1) : [];
    const generatedAt = new Date().toISOString();
    const spread = quote ? { ...quote, pips: (quote.ask - quote.bid) / pip } : null;

    if (!live || !closed.M15.length) {
      return { instrument, confirmed: null, provisional: null, history: [], spread, validation: MARKET_CONTROL_VALIDATION, live, generatedAt, swing: null };
    }

    // Confirmed: as of the latest M15 close. Every other timeframe is sliced to
    // what had closed by then, so a confirmed read never includes a forming bar.
    const index = Object.fromEntries(tfs.map((tf) => [tf, new CandleSeriesIndex(closed[tf], DURATION[tf])])) as Record<Timeframe, CandleSeriesIndex>;
    const lastM15 = closed.M15.at(-1)!;
    const confirmedAt = lastM15.time + DURATION.M15;
    let cached = this.confirmedCache.get(instrument);
    if (!cached || cached.key !== confirmedAt) {
      const asOf = (t: number) => Object.fromEntries(tfs.map((tf) => [tf, index[tf].closedAsOf(t, CONFIG.timeframes[tf].lookback)])) as Record<Timeframe, MCCandle[]>;
      const confirmed = computeMarketControl({ instrument, asOf: confirmedAt, pipSize: pip, candles: asOf(confirmedAt) }, CONFIG);
      const h4Closes = Array.from(index.H4.closeTimes).filter((t) => t <= confirmedAt).slice(-HISTORY_POINTS);
      const history = h4Closes.map((t) => {
        const r = computeMarketControl({ instrument, asOf: t, pipSize: pip, candles: asOf(t) }, CONFIG);
        return { t: new Date(t).toISOString(), buyer: Math.round(r.buyerControl * 10) / 10, phase: r.regime.phase };
      });
      // Entries come from the confirmed read only, so they change when a 15m
      // candle closes or structure moves, never with each tick.
      const setups = generateSetups({ result: confirmed, m15: asOf(confirmedAt).M15, spread: quote ? quote.ask - quote.bid : 0, digits: precisionFor(instrument) });
      const digits = precisionFor(instrument);
      const read = generateSwingSetups({ result: confirmed, h1: index.H1.closedAsOf(confirmedAt, SWING_H1_BARS), m15: asOf(confirmedAt).M15, spread: quote ? quote.ask - quote.bid : 0, digits });
      // Setups only change on candle closes; when one is replaced, say why.
      const prev = cached?.swing ?? null;
      const replaced: Record<string, string | null> = {};
      for (const next of read.setups) {
        const old = prev?.setups.find((p) => p.kind === next.kind && p.reach === next.reach);
        replaced[`${next.kind}_${next.reach}`] = old ? describeReplacement(old, next, lastM15.close, read.adr, digits) : null;
      }
      cached = { key: confirmedAt, view: toMarketControlView(confirmed, CONFIG, setups), history, swing: { ...read, replaced } };
      this.confirmedCache.set(instrument, cached);
    }

    const provisional = computeMarketControl(
      { instrument, asOf: Date.now(), pipSize: pip, candles: closed, forming, spread: quote, spreadHistory },
      CONFIG,
    );
    return {
      instrument,
      confirmed: cached.view,
      provisional: toMarketControlView(provisional, CONFIG),
      history: cached.history,
      spread,
      validation: MARKET_CONTROL_VALIDATION,
      live,
      generatedAt,
      swing: cached.swing,
    };
  }
}

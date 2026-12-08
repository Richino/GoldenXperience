import { DEFAULT_MARKET_CONTROL_CONFIG, type MarketControlConfig } from "./configuration";
import { previousDayWeek } from "./data-provider";
import { classifyRegime } from "./market-regime";
import { assessRisk } from "./risk-engine";
import { analyzeTimeframe, classifyControl, combineTimeframes } from "./timeframe-scoring";
import type { MarketControlResult, MCCandle, SpreadSample, Timeframe, TimeframeAssessment } from "./types";
import { TIMEFRAMES } from "./types";

export interface MarketControlInput {
  instrument: string;
  asOf: number;
  pipSize: number;
  /** CLOSED candles per timeframe, oldest first. */
  candles: Record<Timeframe, MCCandle[]>;
  /** Forming candles, if any. When given, the read is provisional. */
  forming?: Partial<Record<Timeframe, MCCandle | null>>;
  spread?: SpreadSample | null;
  spreadHistory?: number[];
}

const pct = (v: number) => `${v.toFixed(1)}%`;
const f2 = (v: number) => (v >= 0 ? "+" : "") + v.toFixed(2);

/**
 * Deterministic: the same candles and config always give the same result.
 * Pass `forming` to get a provisional read that includes the live candle;
 * confirmed reads use closed candles only.
 */
export function computeMarketControl(input: MarketControlInput, config: MarketControlConfig = DEFAULT_MARKET_CONTROL_CONFIG): MarketControlResult {
  const provisional = Boolean(input.forming && Object.values(input.forming).some(Boolean));
  const series = {} as Record<Timeframe, MCCandle[]>;
  for (const tf of TIMEFRAMES) {
    const closed = input.candles[tf] ?? [];
    const live = input.forming?.[tf];
    series[tf] = live ? [...closed, live] : closed;
  }
  const { prevDay, prevWeek } = previousDayWeek(input.candles.D1 ?? []);
  const tfs: Partial<Record<Timeframe, TimeframeAssessment>> = {};
  for (const tf of TIMEFRAMES) {
    const read = analyzeTimeframe(tf, series[tf], config, tf === "D1" ? { prevWeek } : { prevDay, prevWeek });
    if (read) tfs[tf] = read;
  }
  const { marketScore, buyerControl, sellerControl, weights } = combineTimeframes(tfs, config);
  const classification = classifyControl(buyerControl, config.thresholds);
  const risk = assessRisk({
    asOf: input.asOf,
    pipSize: input.pipSize,
    m15: series.M15,
    h1: series.H1,
    tfs,
    spread: input.spread ?? null,
    spreadHistory: input.spreadHistory ?? [],
    config,
  });
  const regime = classifyRegime(tfs, risk);

  const explanation: string[] = [];
  for (const tf of TIMEFRAMES) {
    const a = tfs[tf];
    if (!a) {
      explanation.push(`${tf}: not enough closed candles; weight redistributed.`);
      continue;
    }
    const c = a.components;
    explanation.push(
      `${tf} = 0.35x${f2(c.structure)} + 0.25x${f2(c.momentum)} + 0.20x${f2(c.pressure)} + 0.10x${f2(c.trend)} + 0.10x${f2(c.levels)} = ${f2(a.score)} (weight ${(weights[tf] * 100).toFixed(0)}%)`,
    );
  }
  explanation.push(`Market score = ${f2(marketScore)} -> buyer control ${pct(buyerControl)}, seller ${pct(sellerControl)}.`);
  explanation.push("Control percentages are normalised directional scores, not win probabilities or real buyer/seller volume.");

  return {
    instrument: input.instrument,
    asOf: input.asOf,
    provisional,
    timeframes: tfs,
    weightsUsed: weights,
    marketScore,
    buyerControl,
    sellerControl,
    classification,
    regime,
    risk,
    explanation,
  };
}

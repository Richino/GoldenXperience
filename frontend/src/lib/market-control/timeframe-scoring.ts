import type { MarketControlConfig } from "./configuration";
import { normalizedWeights } from "./configuration";
import { analyzeStructure, confirmedSwings, structureEvents } from "./market-structure";
import { analyzeMomentum } from "./momentum";
import { atr, lastFinite } from "./math";
import { analyzePressure } from "./pressure";
import { detectLevels, scoreLevels } from "./support-resistance";
import { analyzeTrendStrength } from "./trend-strength";
import type { ControlClass, MCCandle, Timeframe, TimeframeAssessment } from "./types";

/** Minimum bars for a timeframe to count (indicator warm-up + a few swings). */
export const MIN_BARS = 60;

export function analyzeTimeframe(
  timeframe: Timeframe,
  allCandles: MCCandle[],
  config: MarketControlConfig,
  ctx: { prevDay?: { high: number; low: number } | null; prevWeek?: { high: number; low: number } | null } = {},
): TimeframeAssessment | null {
  const settings = config.timeframes[timeframe];
  const candles = allCandles.length > settings.lookback ? allCandles.slice(-settings.lookback) : allCandles;
  if (candles.length < MIN_BARS) return null;
  const atrValue = lastFinite(atr(candles, config.atrPeriod));
  const lastClose = candles.at(-1)!.close;

  const structure = analyzeStructure(candles, settings.pivotReach, config.structureHalfLife);
  const momentum = analyzeMomentum(candles, atrValue, {
    lookbacks: config.momentumLookbacks,
    emaPeriod: config.emaFast,
    slopeBars: config.emaSlopeBars,
    consistencyBars: config.consistencyBars,
  });
  const pressure = analyzePressure(candles, atrValue, config.pressureBars);
  const trend = analyzeTrendStrength(candles, config);
  const swings = confirmedSwings(candles, settings.pivotReach);
  const { events } = structureEvents(candles, swings);
  const levelList = detectLevels(candles, atrValue, swings, events, {
    clusterAtr: config.levelClusterAtr,
    maxDistanceAtr: config.levelMaxDistanceAtr,
    prevDay: ctx.prevDay ?? null,
    prevWeek: ctx.prevWeek ?? null,
  });
  const levels = scoreLevels(levelList);

  const w = config.componentWeights;
  const components = { structure: structure.score, momentum: momentum.score, pressure: pressure.score, trend: trend.score, levels: levels.score };
  const contributions = {
    structure: components.structure * w.structure,
    momentum: components.momentum * w.momentum,
    pressure: components.pressure * w.pressure,
    trend: components.trend * w.trend,
    levels: components.levels * w.levels,
  };
  const score = contributions.structure + contributions.momentum + contributions.pressure + contributions.trend + contributions.levels;
  return {
    timeframe,
    candles: candles.length,
    sufficient: candles.length >= Math.min(settings.lookback, MIN_BARS * 2),
    lastClose,
    atr: atrValue,
    components,
    contributions,
    score,
    structure,
    momentum,
    pressure,
    trend,
    levels,
  };
}

export function combineTimeframes(
  assessments: Partial<Record<Timeframe, TimeframeAssessment>>,
  config: MarketControlConfig,
): { marketScore: number; buyerControl: number; sellerControl: number; weights: Record<Timeframe, number> } {
  const available = (Object.keys(assessments) as Timeframe[]).filter((tf) => assessments[tf]);
  const weights = normalizedWeights(config, available);
  let marketScore = 0;
  for (const tf of available) marketScore += assessments[tf]!.score * weights[tf];
  marketScore = Math.max(-1, Math.min(1, marketScore));
  const buyerControl = ((marketScore + 1) / 2) * 100;
  return { marketScore, buyerControl, sellerControl: 100 - buyerControl, weights };
}

/**
 * Symmetric bands: buyer >= strong is STRONG_BULLISH, seller >= strong is
 * STRONG_BEARISH, and so on. With defaults: buyer 80 -> strong bullish,
 * 65 -> bullish, 55 -> slightly bullish, (45, 55) neutral, 45 -> slightly
 * bearish, 35 -> bearish, 20 -> strong bearish. A boundary value always
 * belongs to the stronger class.
 */
export function classifyControl(buyerControl: number, t: MarketControlConfig["thresholds"]): ControlClass {
  const seller = 100 - buyerControl;
  if (buyerControl >= t.strong) return "STRONG_BULLISH";
  if (seller >= t.strong) return "STRONG_BEARISH";
  if (buyerControl >= t.normal) return "BULLISH";
  if (seller >= t.normal) return "BEARISH";
  if (buyerControl >= t.slight) return "SLIGHTLY_BULLISH";
  if (seller >= t.slight) return "SLIGHTLY_BEARISH";
  return "NEUTRAL";
}

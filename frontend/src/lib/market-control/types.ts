/**
 * Market Control engine types. Everything here is plain data so the engine is
 * deterministic and can run in the browser, the API server and the backtester.
 */

export type Timeframe = "D1" | "H4" | "H1" | "M15";
export const TIMEFRAMES: readonly Timeframe[] = ["D1", "H4", "H1", "M15"] as const;

/** One mid-price candle. `time` is the candle OPEN time in epoch ms. */
export interface MCCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** OANDA tick volume (number of price updates), not traded volume. 0 when unknown. */
  volume: number;
}

/** Direction with a scale: -1 maximum bearish, 0 neutral, +1 maximum bullish. */
export type Signed = number;

export interface SwingPoint {
  kind: "high" | "low";
  price: number;
  /** Index of the pivot candle in the series. */
  index: number;
  /** Index of the candle whose close confirmed the pivot (index + reach). */
  confirmedIndex: number;
}

export type StructureEventKind = "BOS" | "CHOCH";
export interface StructureEvent {
  kind: StructureEventKind;
  direction: "bullish" | "bearish";
  /** Candle whose close broke the level. */
  index: number;
  level: number;
}

export interface StructureResult {
  score: Signed;
  state: "bullish" | "bearish" | "none";
  lastEvent: StructureEvent | null;
  barsSinceEvent: number | null;
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
  /** (HH + HL - LH - LL) / comparisons over the recent swings, -1..1. */
  sequence: Signed;
  /** Close position inside the last confirmed swing range, -1 (at low) .. +1 (at high). */
  rangePosition: Signed;
  /** Share of recent breaks in the current state's direction, 0..1. */
  consistency: number;
  parts: Record<string, number>;
}

export interface MomentumResult {
  score: Signed;
  /** ATR-normalised rate of change per lookback, squashed to -1..1. */
  roc: Record<string, number>;
  emaSlope: Signed;
  candleConsistency: Signed;
  /** Positive when momentum in the current direction is growing. */
  acceleration: number;
  state: "strengthening" | "weakening" | "flat";
  parts: Record<string, number>;
}

export interface PressureResult {
  score: Signed;
  bodyPressure: Signed;
  closeLocation: Signed;
  wickRejection: Signed;
  consecutive: Signed;
  displacement: Signed;
  volumeWeighted: boolean;
  parts: Record<string, number>;
}

export interface TrendStrengthResult {
  /** Directional score (strength x agreed direction). */
  score: Signed;
  /** Unsigned strength 0..1, independent of direction. */
  strength: number;
  adx: number | null;
  plusDi: number | null;
  minusDi: number | null;
  emaAlignment: Signed;
  efficiency: Signed;
  persistence: Signed;
  parts: Record<string, number>;
}

export type LevelSource = "swing" | "prev-day" | "prev-week" | "range" | "broken";
export interface PriceLevel {
  price: number;
  kind: "support" | "resistance";
  sources: LevelSource[];
  touches: number;
  /** Mean rejection wick at touches, in ATR. */
  rejection: number;
  /** Bars since the latest touch or creation. */
  age: number;
  /** Distance from the current close, in ATR (always >= 0). */
  distanceAtr: number;
  /** 0..1 significance from touches, rejection, recency and source. */
  strength: number;
  /** A level price broke through recently; now acting from the other side. */
  flipped: boolean;
}

export interface LevelResult {
  score: Signed;
  levels: PriceLevel[];
  nearestSupport: PriceLevel | null;
  nearestResistance: PriceLevel | null;
  parts: Record<string, number>;
}

export interface ComponentScores {
  structure: number;
  momentum: number;
  pressure: number;
  trend: number;
  levels: number;
}

export interface TimeframeAssessment {
  timeframe: Timeframe;
  candles: number;
  sufficient: boolean;
  lastClose: number;
  atr: number;
  components: ComponentScores;
  /** Weighted contribution of each component (component x weight). */
  contributions: ComponentScores;
  score: Signed;
  structure: StructureResult;
  momentum: MomentumResult;
  pressure: PressureResult;
  trend: TrendStrengthResult;
  levels: LevelResult;
}

export type ControlClass =
  | "STRONG_BULLISH"
  | "BULLISH"
  | "SLIGHTLY_BULLISH"
  | "NEUTRAL"
  | "SLIGHTLY_BEARISH"
  | "BEARISH"
  | "STRONG_BEARISH";

export type MarketPhase =
  | "BULLISH_CONTINUATION"
  | "BEARISH_CONTINUATION"
  | "BULLISH_PULLBACK"
  | "BEARISH_PULLBACK"
  | "CONSOLIDATION"
  | "POTENTIAL_BULLISH_REVERSAL"
  | "POTENTIAL_BEARISH_REVERSAL"
  | "OVEREXTENDED"
  | "ABNORMAL_VOLATILITY"
  | "INSUFFICIENT_DATA";

export interface RegimeRead {
  phase: MarketPhase;
  /** Direction of the higher-timeframe (D1+H4) bias the phase is read against. */
  higherBias: "bullish" | "bearish" | "neutral";
  lowerBias: "bullish" | "bearish" | "neutral";
  reasons: string[];
  reversalRisk: "LOW" | "ELEVATED" | "HIGH";
}

export interface SpreadSample {
  bid: number;
  ask: number;
}

export interface RiskRead {
  suppressEntries: boolean;
  flags: string[];
  spreadPips: number | null;
  spreadRatio: number | null;
  atrExpansion: number;
  volatility: "LOW" | "NORMAL" | "ELEVATED" | "ABNORMAL";
  session: string;
  /** Always present: a price-only engine cannot see scheduled news before it moves price. */
  disclaimer: string;
}

export interface MarketControlResult {
  instrument: string;
  /** Evaluation time (epoch ms): every candle used closed at or before this time. */
  asOf: number;
  /** True when the newest candle of any timeframe is still forming. */
  provisional: boolean;
  timeframes: Partial<Record<Timeframe, TimeframeAssessment>>;
  weightsUsed: Record<Timeframe, number>;
  marketScore: Signed;
  buyerControl: number;
  sellerControl: number;
  classification: ControlClass;
  regime: RegimeRead;
  risk: RiskRead;
  explanation: string[];
}

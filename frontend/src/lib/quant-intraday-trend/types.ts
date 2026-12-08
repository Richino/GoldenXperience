export const MINUTE = 60_000;
export const DAY = 1440 * MINUTE;
export type Direction = 1 | -1;
export interface OHLC { open: number; high: number; low: number; close: number }
export interface Candle {
  time: number;
  mid: OHLC;
  bid: OHLC;
  ask: OHLC;
}
export interface Bar extends Candle { end: number; firstMinute: number; lastMinute: number }
export type SessionName = "Tokyo" | "London" | "New York" | "Overlap" | "Off-session" | "Reference";
export interface Session { name: SessionName; start: number; end: number }
export type Stop = "range" | "atr" | "swing";
export type Exit =
  | { kind: "close" | "structure" | "session-close-no-stop" }
  | { kind: "trailing"; multiplier: number }
  | { kind: "target"; multiple: number }
  | { kind: "timed"; hours: number }
  | { kind: "trading-days" | "swing-close"; days: number };
export type Benchmark = "breakout" | "ema-crossover" | "previous-period" | "market-control" | "cash";
export interface StrategyConfig {
  variant: "FX" | "R";
  barMinutes: 5 | 15 | 60;
  ma: "EMA" | "SMA";
  maPeriod: number;
  breakout: number;
  efficiencyLength: number;
  efficiencyThreshold: number;
  noiseSessions: number;
  noiseMultiplier: number;
  noisePercentile: number | null;
  rangeLength: number;
  stop: Stop;
  stopMultiplier: number;
  exit: Exit;
  alignment: readonly (60 | 240 | 1440)[];
  session: "all" | "unrestricted" | "Tokyo" | "London" | "New York" | "Overlap";
  omit: readonly ("trend" | "breakout" | "efficiency" | "noise")[];
  benchmark?: Benchmark;
  slippagePips: number;
  pipSize: number;
  costScale: number;
  maxSpreadPips: number;
  relativeSpreadLimit: number;
  volatilityLimit: number;
  riskFraction: number;
  initialEquity: number;
  minUnits: number;
  unitStep: number;
  marginRate: number;
  contractSize: number;
  quoteToAccount: number;
  commissionPipsPerSide: number;
  rolloverPips: number;
}
export interface Signal {
  time: number;
  bar: number;
  direction: Direction;
  session: Session;
  range: number;
  stopDistance: number;
  limitSpread: number;
}
export interface Trade {
  entry: number;
  exit: number;
  direction: Direction;
  session: SessionName;
  entryPrice: number;
  exitPrice: number;
  netR: number;
  grossR: number;
  costsR: number;
  costsPips: number;
  maeR: number;
  mfeR: number;
  units: number;
  equityAfter?: number;
  reason: "stop" | "target" | "close" | "structure" | "timed";
}
export interface Conditions {
  time: number; price: number; trend: Direction | 0 | null; slope: number | null;
  high: number | null; low: number | null; efficiency: number | null;
  upper: number | null; lower: number | null; session: SessionName | null; spreadPips: number;
  maxSpreadPips: number; direction: Direction | null; invalidation: number | null; reason: string;
}
export interface LiveConditionsSnapshot {
  instrument: string;
  quoteTime: string | null;
  currentPrice: number | null;
  spreadPips: number | null;
  conditions: Conditions | null;
  eligible: boolean;
  reason: string;
}

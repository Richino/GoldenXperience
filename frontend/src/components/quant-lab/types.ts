export interface SnapshotMetrics {
  trades: number;
  expectancy: number | null;
  netR: number;
  profitFactor: number | null;
  maxDrawdownR: number;
  maxDrawdownPct: number;
  winRate: number | null;
  sharpe: number | null;
  monthly: Record<string, number>;
  yearly: Record<string, number>;
  session: Record<string, { trades: number; netR: number }>;
  direction: Record<string, { trades: number; netR: number }>;
  curve: { time: number; equity: number; drawdown: number }[];
  distribution: { bin: string; count: number }[];
}
export interface TrialRow {
  name: string;
  metrics: Pick<SnapshotMetrics, "trades" | "expectancy" | "netR" | "profitFactor"> | null;
}
export interface ResearchSnapshot {
  verdict: string;
  dataset: string;
  configurationHash: string;
  at: string;
  final: { from: number; to: number };
  coverage: { first: string; last: string; rows: number };
  metrics: SnapshotMetrics;
  confidence: { lower: number; upper: number } | null;
  randomized: { actual: number; median: number; p95: number; best: number; outperformed: number; pValue: number; matched: number; distribution: number[] } | null;
  comparison: TrialRow[];
  validationBenchmarks: TrialRow[];
  costs: TrialRow[];
  noStop?: {
    comparisons: TrialRow[];
    confidence: ResearchSnapshot["confidence"];
    worstTradeR: number;
    maxDrawdownPct: number;
  };
  ablations: TrialRow[];
  exits: TrialRow[];
  validation: TrialRow[];
  sensitivity: { name: string; development: number | null; validation: number | null }[];
}
export const format = (value: number | null | undefined, decimals = 2) =>
  value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
export const formatR = (value: number | null | undefined, decimals = 2) => value == null ? "—" : format(value, decimals) + "R";

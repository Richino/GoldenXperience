import type { Period } from "./backtest-engine";
import { DAY, type Trade } from "./types";

export function average(values: readonly number[]) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
}
export function deviation(values: readonly number[], mean = average(values)) {
  return values.length > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1)) : 0;
}
export function dailyR(trades: readonly Trade[], period: Period) {
  const first = Math.floor(period.from / DAY), last = Math.ceil(period.to / DAY);
  const buckets = new Map<number, number>();
  for (let d = first; d < last; d++) {
    const weekday = new Date(d * DAY).getUTCDay();
    if (weekday !== 6) buckets.set(d, 0);
  }
  for (const t of trades) {
    const day = Math.floor(t.exit / DAY);
    buckets.set(day, (buckets.get(day) ?? 0) + t.netR);
  }
  return [...buckets.values()];
}

export function performance(trades: readonly Trade[], period: Period, eligible: number, initialEquity: number) {
  const wins = trades.filter(t => t.netR > 0), losses = trades.filter(t => t.netR < 0);
  const avgWin = average(wins.map(t => t.netR)), avgLoss = -average(losses.map(t => t.netR));
  const sum = (data: readonly Trade[]) => data.reduce((r, t) => r + t.netR, 0);
  const netR = sum(trades);
  const daily = dailyR(trades, period);
  const dailyMean = average(daily), sd = deviation(daily, dailyMean);
  const downside = Math.sqrt(average(daily.map(r => Math.min(0, r) ** 2)));
  const annualDays = 313;
  let peakR = 0, cumulative = 0, maxDrawdownR = 0, maxDrawdownPct = 0;
  let accountPeak = initialEquity, accountEquity = initialEquity;
  let lastHigh = period.from, underwater = 0;
  let winRun = 0, lossRun = 0, maxWins = 0, maxLosses = 0;
  const monthly: Record<string, number> = {}, yearly: Record<string, number> = {};
  const curve = [{ time: period.from, equity: 0, drawdown: 0 }];
  for (const t of trades) {
    cumulative += t.netR;
    underwater = Math.max(underwater, t.exit - lastHigh);
    if (cumulative >= peakR) { peakR = cumulative; lastHigh = t.exit; }
    const drawdown = peakR - cumulative;
    maxDrawdownR = Math.max(maxDrawdownR, drawdown);
    accountEquity = t.equityAfter ?? accountEquity;
    accountPeak = Math.max(accountPeak, accountEquity);
    maxDrawdownPct = Math.max(maxDrawdownPct, (accountPeak - accountEquity) / accountPeak);
    curve.push({ time: t.exit, equity: cumulative, drawdown });
    winRun = t.netR > 0 ? winRun + 1 : 0;
    lossRun = t.netR < 0 ? lossRun + 1 : 0;
    maxWins = Math.max(maxWins, winRun);
    maxLosses = Math.max(maxLosses, lossRun);
    const iso = new Date(t.exit).toISOString();
    for (const [periodic, key] of [[monthly, iso.slice(0, 7)], [yearly, iso.slice(0, 4)]] as const) {
      periodic[key] = (periodic[key] ?? 0) + t.netR;
    }
  }
  underwater = Math.max(underwater, period.to - lastHigh);
  const grouped = <K extends string>(get: (t: Trade) => K) => {
    const groups: Record<string, { trades: number; netR: number }> = {};
    for (const trade of trades) {
      const group = groups[get(trade)] ??= { trades: 0, netR: 0 };
      group.trades++;
      group.netR += trade.netR;
    }
    return groups;
  };
  const years = (period.to - period.from) / (365.25 * DAY);
  return {
    trades: trades.length, wins: wins.length, losses: losses.length, flat: trades.length - wins.length - losses.length,
    winRate: trades.length ? wins.length / trades.length : null, avgWin, avgLoss, netR,
    expectancy: trades.length ? netR / trades.length : null, profitFactor: losses.length ? -sum(wins) / sum(losses) : null,
    sharpe: sd ? Math.sqrt(annualDays) * dailyMean / sd : null,
    sortino: downside ? Math.sqrt(annualDays) * dailyMean / downside : null,
    maxDrawdownR, maxDrawdownPct, maxLosses, maxWins, longestWithoutHighDays: trades.length ? underwater / DAY : null,
    averageMaeR: average(trades.map(t => t.maeR)), averageMfeR: average(trades.map(t => t.mfeR)),
    maxMaeR: trades.reduce((v, t) => Math.min(v, t.maeR), 0), maxMfeR: trades.reduce((v, t) => Math.max(v, t.mfeR), 0),
    averageHoldingMinutes: average(trades.map(t => (t.exit - t.entry) / 60_000)),
    annualizedReturn: years >= 0.75 && trades.length && accountEquity > 0 ? (accountEquity / initialEquity) ** (1 / years) - 1 : null,
    costsR: trades.reduce((r, t) => r + t.costsR, 0),
    costsPips: trades.reduce((r, t) => r + t.costsPips, 0),
    eligible, signalsPerWeek: eligible / Math.max(1, (period.to - period.from) / (7 * DAY)),
    direction: grouped(t => t.direction === 1 ? "Long" : "Short"), session: grouped(t => t.session),
    monthly, yearly, curve,
    distribution: Array.from({ length: 13 }, (_, i) => {
      const net = i / 2 - 3;
      const count = trades.filter(t => (i === 0 || t.netR >= net) && (i === 12 || t.netR < net + 0.5)).length;
      return { bin: i === 0 ? "< −2.5R" : i === 12 ? "≥ 3R" : net + "R", count };
    }),
  };
}

export function compact(metrics: ReturnType<typeof performance>) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Omit chart data from tabular trial results.
  const { curve: _curve, distribution: _distribution, ...rest } = metrics;
  return rest;
}

import { breakoutLevels } from "./breakout-detector";
import { efficiencyRatio } from "./efficiency-ratio";
import { executableSpread, spreadLimit } from "./execution-filter";
import { stopDistance, usesProtectiveStop } from "./exit-engine";
import { NoiseBands } from "./noise-band";
import { eligibleAt, marketSessions } from "./session-manager";
import { movingAverage, trend } from "./trend-filter";
import { MINUTE, type Bar, type Conditions, type Direction, type Session, type Signal, type StrategyConfig } from "./types";

type Calendar = { sessions: Session[][]; eligible: boolean[] };
export function buildCalendar(bars: readonly Bar[], reference: boolean): Calendar {
  return {
    sessions: bars.map(bar => marketSessions(bar.time, reference)),
    eligible: bars.map(bar => eligibleAt(bar.end, reference)),
  };
}
export interface SignalInput {
  bars: readonly Bar[];
  higher?: Partial<Record<60 | 240 | 1440, readonly Bar[]>>;
  calendar?: Calendar;
  marketControl?: ReadonlyMap<number, Direction>;
}

function selectSession(sessions: readonly Session[], config: StrategyConfig) {
  if (config.variant === "R") return sessions.find(s => s.name === "Reference");
  if (config.session === "all" || config.session === "unrestricted") {
    return sessions.find(s => s.name === "Overlap") ?? sessions.find(s => s.name === "New York") ??
      sessions.find(s => s.name === "London") ?? sessions.find(s => s.name === "Tokyo") ??
      (config.session === "unrestricted" ? sessions.find(s => s.name === "Off-session") : undefined);
  }
  return sessions.find(s => s.name === config.session);
}

export function scan(input: SignalInput, config: StrategyConfig) {
  const { bars } = input;
  const calendar = input.calendar ?? buildCalendar(bars, config.variant === "R");
  const close = bars.map(b => b.mid.close);
  const average = movingAverage(close, config.ma, config.maPeriod);
  const fast = config.benchmark === "ema-crossover" ? movingAverage(close, "EMA", 20) : [];
  const slow = config.benchmark === "ema-crossover" ? movingAverage(close, "EMA", 50) : [];
  const higher = config.alignment.map(minutes => {
    const bars = input.higher?.[minutes] ?? [];
    return { bars, ma: movingAverage(bars.map(b => b.mid.close), config.ma, config.maPeriod), index: -1 };
  });
  const noise = new NoiseBands();
  const signals: Signal[] = [];
  let latest: Conditions | null = null;
  const present = (n: number) => Number.isFinite(n) ? n : null;
  for (const [i, b] of bars.entries()) {
    const sessions = calendar.sessions[i];
    const selected = selectSession(sessions, config);
    let band: ReturnType<NoiseBands["observe"]> = null;
    for (const s of sessions) {
      const profile = noise.observe(s, b, config.noiseSessions, config.noiseMultiplier, config.noisePercentile);
      if (s === selected) band = profile;
    }
    const price = close[i];
    const slope = average[i] - average[i - 1];
    const direction = trend(price, average[i], slope);
    const levels = breakoutLevels(bars, i, config.breakout);
    const efficiency = efficiencyRatio(close, i, config.efficiencyLength);
    for (const h of higher) {
      while (h.index + 1 < h.bars.length && h.bars[h.index + 1].end <= b.end) h.index++;
    }
    const limit = spreadLimit(band?.spread, config);
    let sides: Direction[] = [1, -1];
    let reason = "No qualifying breakout signal";
    if (config.benchmark === "cash") sides = [];
    else if (config.benchmark === "market-control") {
      const side = input.marketControl?.get(b.end);
      sides = side ? [side] : [];
    } else if (config.benchmark === "ema-crossover") {
      sides = fast[i - 1] <= slow[i - 1] && fast[i] > slow[i] ? [1] :
        fast[i - 1] >= slow[i - 1] && fast[i] < slow[i] ? [-1] : [];
    } else if (config.benchmark === "previous-period") {
      sides = price > close[i - config.breakout] ? [1] : price < close[i - config.breakout] ? [-1] : [];
    } else {
      if (!config.benchmark && !config.omit.includes("trend")) sides = sides.filter(side => side === direction);
      if (config.benchmark === "breakout" || !config.omit.includes("breakout")) {
        sides = sides.filter(side => side === 1 ? price > levels.high : price < levels.low);
      }
      if (!config.benchmark && !config.omit.includes("efficiency") && !(efficiency > config.efficiencyThreshold)) sides = [];
      if (!config.benchmark && !config.omit.includes("noise")) {
        sides = sides.filter(side => band && (side === 1 ? price > band.upper : price < band.lower));
      }
    }
    sides = sides.filter(side => higher.every(h => h.index > 0 &&
      trend(h.bars[h.index].mid.close, h.ma[h.index], h.ma[h.index] - h.ma[h.index - 1]) === side));
    const side = sides.length === 1 ? sides[0] : null;
    const risk = side ? stopDistance(bars, i, side, config) : null;
    let signal: Signal | null = null;
    if (!selected || b.end >= selected.end || !calendar.eligible[i]) reason = "Outside entry hours";
    else if (!executableSpread(b.bid.close, b.ask.close, limit)) reason = "Spread exceeds execution limit";
    else if (!band && !config.benchmark && !config.omit.includes("noise")) reason = "Session history is incomplete";
    else if (side && risk && risk.distance > 0 && b.mid.high - b.mid.low <= config.volatilityLimit * risk.range) {
      signal = { time: b.end, bar: i, direction: side, session: selected, ...risk, stopDistance: risk.distance, limitSpread: limit };
      signals.push(signal);
      reason = "Conditions met at candle close";
    } else if (side) reason = "Insufficient range history or abnormal volatility";

    if (i === bars.length - 1) {
      latest = {
        time: b.end, price, trend: present(slope) === null ? null : direction, slope: present(slope),
        high: present(levels.high), low: present(levels.low), efficiency: present(efficiency),
        upper: band?.upper ?? null, lower: band?.lower ?? null, session: selected?.name ?? null,
        spreadPips: (b.ask.close - b.bid.close) / config.pipSize, maxSpreadPips: limit / config.pipSize,
        direction: signal?.direction ?? null,
        invalidation: signal && usesProtectiveStop(config.exit) ? price - signal.direction * signal.stopDistance : null, reason,
      };
    }
  }
  return { signals, latest };
}

export function expiryAt(entry: number, signal: Signal, config: StrategyConfig) {
  return config.exit.kind === "timed" ? entry + config.exit.hours * 60 * MINUTE : signal.session.end;
}

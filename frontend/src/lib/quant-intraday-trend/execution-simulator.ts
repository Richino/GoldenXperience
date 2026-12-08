import { executableSpread } from "./execution-filter";
import { usesProtectiveStop } from "./exit-engine";
import { sizePosition } from "./position-sizing";
import { local } from "./session-manager";
import { expiryAt } from "./signal-engine";
import { MINUTE, type Bar, type Candle, type Direction, type Signal, type StrategyConfig, type Trade } from "./types";

export interface ExecutionInput {
  candles: readonly Candle[];
  bars: readonly Bar[];
  financingTimes: readonly { time: number; units: number }[];
}

export function financingTimes(candles: readonly Candle[]) {
  // Sample each UTC hour once. New York 17:00 is hour-aligned year round.
  const day = 1440 * MINUTE;
  const result: { time: number; units: number }[] = [];
  const start = Math.floor(candles[0].time / day) * day;
  for (let time = start; time <= candles[candles.length - 1].time; time += day) {
    for (const utcHour of [21, 22]) {
      const candidate = time + utcHour * 60 * MINUTE;
      const ny = local(candidate, "America/New_York");
      if (ny.minute === 17 * 60 && ny.weekday >= 1 && ny.weekday <= 5) result.push({ time: candidate, units: ny.weekday === 3 ? 3 : 1 });
    }
  }
  return result;
}
export function lowerBound<T>(rows: readonly T[], time: number, get: (value: T) => number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (get(rows[mid]) < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const timeOf = (c: { time: number }) => c.time;
const newYork = "America/New_York";
export function swingCloseAt(marks: ExecutionInput["financingTimes"], entry: number, days: number) {
  const entryDate = local(entry, newYork).date;
  let index = lowerBound(marks, entry + 1, timeOf);
  if (marks[index] && local(marks[index].time, newYork).date === entryDate) index++;
  const target = marks[index + days - 1];
  return target ? target.time - 5 * MINUTE : Infinity;
}

export function execute(
  input: ExecutionInput, signal: Signal, config: StrategyConfig, equity: number, boundary: number, side: Direction = signal.direction,
): Trade | null {
  const { candles, bars } = input;
  const index = bars[signal.bar].lastMinute + 1;
  const first = candles[index];
  if (!first || first.time !== signal.time || first.time >= boundary ||
      !executableSpread(first.bid.open, first.ask.open, signal.limitSpread)) return null;
  const buy = side === 1;
  const exitSide = buy ? "bid" : "ask";
  const entryQuote = buy ? first.ask.open : first.bid.open;
  const slip = config.slippagePips * config.pipSize;
  const entryPrice = first.mid.open + config.costScale * (entryQuote - first.mid.open + side * slip);
  const distance = signal.stopDistance;
  const units = sizePosition(equity, entryPrice, distance, config);
  if (!units) return null;
  let stop = usesProtectiveStop(config.exit) ? entryPrice - side * distance : null;
  let favorable = entryPrice;
  let maeR = 0, mfeR = 0, financing = 0;
  let nextFinance = lowerBound(input.financingTimes, first.time + 1, timeOf);
  let completed = signal.bar;
  const expiry = config.exit.kind === "swing-close" ? swingCloseAt(input.financingTimes, first.time, config.exit.days) :
    config.exit.kind === "trading-days" ? input.financingTimes[nextFinance + config.exit.days - 1]?.time ?? Infinity :
      expiryAt(first.time, signal, config);
  const timed = config.exit.kind === "timed" || config.exit.kind === "trading-days" || config.exit.kind === "swing-close";
  const target = config.exit.kind === "target" ? entryPrice + side * distance * config.exit.multiple : null;
  const blended = (c: Candle, field: "open" | "high" | "low") =>
    c.mid[field] + config.costScale * (c[exitSide][field] - c.mid[field]);

  function settle(c: Candle, quote: number, mid: number, reason: Trade["reason"]): Trade {
    const exitPrice = quote - side * slip * config.costScale;
    const fees = config.costScale * config.pipSize * (2 * config.commissionPipsPerSide + financing * config.rolloverPips);
    const net = side * (exitPrice - entryPrice) - fees;
    const gross = side * (mid - first.mid.open);
    return {
      entry: first.time, exit: c.time, direction: side, session: signal.session.name, entryPrice, exitPrice,
      netR: net / distance, grossR: gross / distance, costsR: (gross - net) / distance,
      costsPips: (gross - net) / config.pipSize, maeR, mfeR, reason, units,
    };
  }

  for (let i = index; i < candles.length; i++) {
    const c = candles[i];
    if (c.time >= boundary) return null;
    if (config.exit.kind === "swing-close") {
      // A delayed close still carries through rollover marks before its actual fill.
      while (input.financingTimes[nextFinance]?.time < c.time) {
        financing += input.financingTimes[nextFinance].units;
        nextFinance++;
      }
    }
    const open = blended(c, "open");
    maeR = Math.min(maeR, side * (open - entryPrice) / distance);
    mfeR = Math.max(mfeR, side * (open - entryPrice) / distance);
    if (stop !== null && side * (open - stop) <= 0) return settle(c, open, c.mid.open, "stop");
    if (target !== null && side * (open - target) >= 0) return settle(c, open, c.mid.open, "target");
    if (c.time >= expiry) return settle(c, open, c.mid.open, timed ? "timed" : "close");
    while (input.financingTimes[nextFinance]?.time <= c.time) {
      financing += input.financingTimes[nextFinance].units;
      nextFinance++;
    }
    while (bars[completed + 1]?.end <= c.time) {
      const bar = bars[++completed];
      if (config.exit.kind === "structure") {
        const previous = bars.slice(Math.max(0, completed - config.breakout), completed);
        const boundary = buy ? Math.min(...previous.map(b => b.mid.low)) : Math.max(...previous.map(b => b.mid.high));
        if (side * (bar.mid.close - boundary) < 0) return settle(c, open, c.mid.open, "structure");
      }
    }
    const adverseField = buy ? "low" : "high", favorableField = buy ? "high" : "low";
    const adverse = blended(c, adverseField), best = blended(c, favorableField);
    if (stop !== null && side * (adverse - stop) <= 0) {
      maeR = Math.min(maeR, side * (stop - entryPrice) / distance);
      const offset = adverse - c.mid[adverseField];
      return settle(c, stop, stop - offset, "stop");
    }
    maeR = Math.min(maeR, side * (adverse - entryPrice) / distance);
    if (target !== null && side * (best - target) >= 0) {
      mfeR = Math.max(mfeR, side * (target - entryPrice) / distance);
      const offset = best - c.mid[favorableField];
      return settle(c, target, target - offset, "target");
    }
    mfeR = Math.max(mfeR, side * (best - entryPrice) / distance);
    if (config.exit.kind === "trailing" && stop !== null) {
      favorable = buy ? Math.max(favorable, best) : Math.min(favorable, best);
      const proposal = favorable - side * signal.range * config.exit.multiplier;
      stop = buy ? Math.max(stop, proposal) : Math.min(stop, proposal);
    }
  }
  return null;
}

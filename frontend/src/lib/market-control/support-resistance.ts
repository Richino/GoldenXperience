import { clamp } from "./math";
import type { LevelResult, LevelSource, MCCandle, PriceLevel, StructureEvent, SwingPoint } from "./types";

interface Candidate {
  price: number;
  source: LevelSource;
  index: number;
  rejection: number;
}

const SOURCE_BONUS: Record<LevelSource, number> = { "prev-week": 1, "prev-day": 0.8, broken: 0.7, range: 0.6, swing: 0.5 };

/**
 * Levels from confirmed swings, previous day/week extremes, consolidation
 * boundaries and recently broken structure. Close prices are clustered within
 * `clusterAtr` ATR. Every input is already closed, so levels do not repaint.
 */
export function detectLevels(
  candles: MCCandle[],
  atrValue: number,
  swings: SwingPoint[],
  events: StructureEvent[],
  opts: { clusterAtr: number; maxDistanceAtr: number; prevDay?: { high: number; low: number } | null; prevWeek?: { high: number; low: number } | null },
): PriceLevel[] {
  const n = candles.length;
  const last = n - 1;
  const close = candles[last]!.close;
  if (!(atrValue > 0)) return [];
  const cands: Candidate[] = [];

  for (const s of swings) {
    const c = candles[s.index]!;
    const wick = s.kind === "high" ? c.high - Math.max(c.open, c.close) : Math.min(c.open, c.close) - c.low;
    cands.push({ price: s.price, source: "swing", index: s.index, rejection: wick / atrValue });
  }
  if (opts.prevDay) {
    cands.push({ price: opts.prevDay.high, source: "prev-day", index: last, rejection: 0 });
    cands.push({ price: opts.prevDay.low, source: "prev-day", index: last, rejection: 0 });
  }
  if (opts.prevWeek) {
    cands.push({ price: opts.prevWeek.high, source: "prev-week", index: last, rejection: 0 });
    cands.push({ price: opts.prevWeek.low, source: "prev-week", index: last, rejection: 0 });
  }
  const box = candles.slice(-20);
  const boxHigh = Math.max(...box.map((c) => c.high));
  const boxLow = Math.min(...box.map((c) => c.low));
  if (boxHigh - boxLow < 3 * atrValue) {
    cands.push({ price: boxHigh, source: "range", index: last, rejection: 0 });
    cands.push({ price: boxLow, source: "range", index: last, rejection: 0 });
  }
  for (const e of events.slice(-3)) cands.push({ price: e.level, source: "broken", index: e.index, rejection: 0 });

  cands.sort((a, b) => a.price - b.price);
  const tol = opts.clusterAtr * atrValue;
  const clusters: Candidate[][] = [];
  for (const c of cands) {
    const cur = clusters.at(-1);
    if (cur && c.price - cur[0]!.price <= tol) cur.push(c);
    else clusters.push([c]);
  }

  const touchTol = 0.15 * atrValue;
  const scanFrom = Math.max(0, n - 120);
  const levels: PriceLevel[] = [];
  for (const cl of clusters) {
    const price = cl.reduce((s, c) => s + c.price, 0) / cl.length;
    const distanceAtr = Math.abs(close - price) / atrValue;
    if (distanceAtr > opts.maxDistanceAtr) continue;
    let touches = 0;
    let lastTouch = Math.max(...cl.map((c) => c.index));
    for (let i = scanFrom; i < n; i += 1) {
      const c = candles[i]!;
      const touchedFromAbove = c.low <= price + touchTol && c.low >= price - touchTol && c.close > price;
      const touchedFromBelow = c.high >= price - touchTol && c.high <= price + touchTol && c.close < price;
      if (touchedFromAbove || touchedFromBelow) {
        touches += 1;
        lastTouch = Math.max(lastTouch, i);
      }
    }
    const rejection = cl.reduce((s, c) => s + c.rejection, 0) / cl.length;
    const sources = [...new Set(cl.map((c) => c.source))];
    const age = last - lastTouch;
    const flipped = sources.includes("broken");
    const strength = clamp(
      0.35 * Math.min(touches + cl.length - 1, 5) / 5 +
        0.25 * Math.min(rejection, 1) +
        0.25 * Math.exp(-age / 100) +
        0.15 * Math.max(...sources.map((s) => SOURCE_BONUS[s])),
      0,
      1,
    );
    levels.push({ price, kind: price <= close ? "support" : "resistance", sources, touches, rejection, age, distanceAtr, strength, flipped });
  }
  return levels;
}

/**
 * Level score: a strong level close below price is support (+), close above is
 * resistance (-). Proximity decays with ATR distance. A recently broken level
 * that price is holding beyond adds to the side it flipped toward.
 */
export function scoreLevels(levels: PriceLevel[]): LevelResult {
  const supports = levels.filter((l) => l.kind === "support").sort((a, b) => a.distanceAtr - b.distanceAtr);
  const resistances = levels.filter((l) => l.kind === "resistance").sort((a, b) => a.distanceAtr - b.distanceAtr);
  const nearestSupport = supports[0] ?? null;
  const nearestResistance = resistances[0] ?? null;
  const push = (l: PriceLevel | null) => (l ? l.strength * Math.exp(-l.distanceAtr / 1.5) : 0);
  const supportPush = push(nearestSupport);
  const resistancePush = push(nearestResistance);
  const flip = (nearestSupport?.flipped ? push(nearestSupport) : 0) - (nearestResistance?.flipped ? push(nearestResistance) : 0);
  const score = clamp(supportPush - resistancePush + 0.3 * flip);
  return { score, levels, nearestSupport, nearestResistance, parts: { supportPush, resistancePush, flip } };
}

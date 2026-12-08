import { adx, clamp, ema, lastFinite, mean, sign } from "./math";
import type { MCCandle, TrendStrengthResult } from "./types";

/**
 * Trend strength is unsigned (how trending); direction comes only from DI
 * balance, EMA order, signed efficiency and persistence. ADX scales the
 * directional score but never sets its sign.
 */
export function analyzeTrendStrength(
  candles: MCCandle[],
  opts: { adxPeriod: number; emaFast: number; emaMid: number; emaSlow: number; efficiencyBars: number; persistenceBars: number },
): TrendStrengthResult {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const { adx: adxS, plusDi, minusDi } = adx(candles, opts.adxPeriod);
  const a = lastFinite(adxS);
  const p = lastFinite(plusDi);
  const m = lastFinite(minusDi);
  const diBalance = Number.isFinite(p) && Number.isFinite(m) && p + m > 0 ? (p - m) / (p + m) : 0;

  const ef = lastFinite(ema(closes, opts.emaFast));
  const em = lastFinite(ema(closes, opts.emaMid));
  const es = lastFinite(ema(closes, opts.emaSlow));
  const close = closes[n - 1]!;
  const pairs: number[] = [];
  if (Number.isFinite(ef) && Number.isFinite(em)) pairs.push(sign(ef - em), sign(close - ef));
  if (Number.isFinite(em) && Number.isFinite(es)) pairs.push(sign(em - es));
  const emaAlignment = pairs.length ? mean(pairs) : 0;

  const k = Math.min(opts.efficiencyBars, n - 1);
  let path = 0;
  for (let i = n - k; i < n; i += 1) path += Math.abs(closes[i]! - closes[i - 1]!);
  const efficiency = path > 0 ? (close - closes[n - 1 - k]!) / path : 0;

  const midSeries = ema(closes, opts.emaMid);
  const pers: number[] = [];
  for (let i = Math.max(0, n - opts.persistenceBars); i < n; i += 1) if (Number.isFinite(midSeries[i])) pers.push(sign(closes[i]! - midSeries[i]!));
  const persistence = pers.length ? mean(pers) : 0;

  const adxStrength = Number.isFinite(a) ? clamp((a - 15) / 25, 0, 1) : 0;
  const strength = clamp(0.6 * adxStrength + 0.4 * Math.abs(efficiency), 0, 1);
  const direction = clamp(0.3 * diBalance * 2 + 0.3 * emaAlignment + 0.2 * efficiency * 2 + 0.2 * persistence);
  const score = clamp(direction * (0.4 + 0.6 * strength));
  return {
    score,
    strength,
    adx: Number.isFinite(a) ? a : null,
    plusDi: Number.isFinite(p) ? p : null,
    minusDi: Number.isFinite(m) ? m : null,
    emaAlignment,
    efficiency,
    persistence,
    parts: { diBalance, emaAlignment, efficiency, persistence, strength },
  };
}

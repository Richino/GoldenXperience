import { average, deviation } from "./performance-metrics";

function normalCdf(x: number) {
  const a = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * a);
  const tail = Math.exp(-a * a / 2) / Math.sqrt(2 * Math.PI) * t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x < 0 ? tail : 1 - tail;
}
function inverseNormal(p: number) {
  let low = -9, high = 9;
  for (let i = 0; i < 40; i++) {
    const m = (low + high) / 2;
    if (normalCdf(m) < p) low = m;
    else high = m;
  }
  return (low + high) / 2;
}
function sharpe(values: readonly number[]) {
  const sd = deviation(values);
  return sd > 0 ? average(values) / sd : 0;
}

export function deflatedSharpe(observed: readonly number[], trialSharpes: readonly number[], declaredTrials: number) {
  const n = observed.length;
  const sd = deviation(observed);
  if (n < 30 || sd === 0 || trialSharpes.length < 2 || declaredTrials < 2) return null;
  const mean = average(observed);
  const sr = mean / sd;
  const z = observed.map(x => (x - mean) / sd);
  const skew = average(z.map(x => x ** 3)), kurt = average(z.map(x => x ** 4));
  const gamma = 0.57721566;
  const expectedMax = deviation(trialSharpes) *
    ((1 - gamma) * inverseNormal(1 - 1 / declaredTrials) + gamma * inverseNormal(1 - 1 / (Math.E * declaredTrials)));
  const variance = 1 - skew * sr + (kurt - 1) / 4 * sr ** 2;
  return variance > 0 ? { probability: normalCdf((sr - expectedMax) * Math.sqrt(n - 1) / Math.sqrt(variance)),
    benchmarkDailySharpe: expectedMax, days: n, declaredTrials } : null;
}

export function overfitting(blocksByTrial: readonly (readonly number[][])[]) {
  const blocks = blocksByTrial[0]?.length ?? 0;
  if (blocks < 4 || blocks % 2 || blocksByTrial.length < 2) return null;
  let failures = 0, partitions = 0;
  for (let mask = 1; mask < 2 ** blocks; mask++) {
    const train = Array.from({ length: blocks }, (_, i) => !!(mask & (1 << i)));
    if (train.filter(Boolean).length !== blocks / 2) continue;
    const rankings = blocksByTrial.map(trial => ({
      development: sharpe(trial.flatMap((r, i) => train[i] ? r : [])),
      validation: sharpe(trial.flatMap((r, i) => train[i] ? [] : r)),
    }));
    const winner = rankings.reduce((best, row) => row.development > best.development ? row : best);
    const count = rankings.filter(r => r.validation < winner.validation).length;
    const tied = rankings.filter(r => r.validation === winner.validation).length;
    if ((count + 0.5 * tied) / rankings.length <= 0.5) failures++;
    partitions++;
  }
  return { probability: failures / partitions, partitions, blocks, trials: blocksByTrial.length };
}

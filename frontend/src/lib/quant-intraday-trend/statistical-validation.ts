import { DAY, type Trade } from "./types";

export function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = state;
    n = Math.imul(n ^ n >>> 15, n | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  };
}
export function quantile(values: readonly number[], p: number) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(p * ordered.length) - 1))] ?? null;
}

export function bootstrap(trades: readonly Trade[], from: number, to: number, seed: number, runs = 2000) {
  const blockDays = 7;
  const blocks = Array.from({ length: Math.ceil((to - from) / (blockDays * DAY)) }, () => ({ r: 0, n: 0 }));
  if (trades.length < 30 || blocks.length < 8) return null;
  for (const trade of trades) {
    const block = blocks[Math.floor((trade.entry - from) / (blockDays * DAY))];
    block.r += trade.netR;
    block.n++;
  }
  const rng = seeded(seed), values: number[] = [];
  for (let simulation = 0; simulation < runs; simulation++) {
    let r = 0, n = 0;
    for (let draw = 0; draw < blocks.length; draw++) {
      const block = blocks[Math.floor(rng() * blocks.length)];
      r += block.r;
      n += block.n;
    }
    if (n) values.push(r / n);
  }
  return { lower: quantile(values, 0.025), upper: quantile(values, 0.975), blockDays, runs: values.length };
}

export function winnerDependency(trades: readonly Trade[], seed: number) {
  const ordered = [...trades].sort((a, b) => b.netR - a.netR);
  const trimmed = [0.01, 0.05, 0.1].map(fraction => {
    const kept = ordered.slice(Math.ceil(ordered.length * fraction));
    return { fraction, trades: kept.length, netR: kept.reduce((sum, t) => sum + t.netR, 0) };
  });
  const rng = seeded(seed);
  const missed = [0.05, 0.1, 0.2].map(fraction => {
    const sample = Array.from({ length: 1000 }, () => trades.reduce((sum, t) => sum + (rng() >= fraction ? t.netR : 0), 0));
    return { fraction, medianR: quantile(sample, 0.5), fifthPercentileR: quantile(sample, 0.05),
      profitable: sample.filter(r => r > 0).length / sample.length };
  });
  return { trimmed, missed };
}

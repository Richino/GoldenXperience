export function efficiencyRatio(close: readonly number[], i: number, length: number): number {
  if (i < length) return NaN;
  let movement = 0;
  for (let j = i - length + 1; j <= i; j++) movement += Math.abs(close[j] - close[j - 1]);
  return movement === 0 ? 0 : Math.min(1, Math.abs(close[i] - close[i - length]) / movement);
}

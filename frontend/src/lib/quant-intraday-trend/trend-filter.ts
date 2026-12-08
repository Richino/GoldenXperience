export function movingAverage(values: readonly number[], type: "EMA" | "SMA", period: number): number[] {
  let sum = 0;
  const alpha = 2 / (period + 1);
  const average: number[] = [];
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i < period - 1) average.push(NaN);
    else if (type === "SMA" || i === period - 1) average.push(sum / period);
    else average.push(average[i - 1] + alpha * (values[i] - average[i - 1]));
  }
  return average;
}

export function trend(price: number, average: number, slope: number): 1 | -1 | 0 {
  if (price > average && slope > 0) return 1;
  if (price < average && slope < 0) return -1;
  return 0;
}

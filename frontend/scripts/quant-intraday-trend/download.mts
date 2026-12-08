import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getResearchCandles, OandaRequestError } from "../../src/lib/oanda/client";

if (existsSync("../api-server/.env")) process.loadEnvFile("../api-server/.env");
const folder = resolve(process.argv[2] ?? "research-output/qite/oanda-eurusd-m1");
const from = Date.parse(process.argv[3] ?? "2021-12-01");
const to = Date.parse(process.argv[4] ?? "2026-12-05");
const day = 86_400_000;
if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || from % day || to % day) {
  throw new Error("Provide two UTC dates at midnight in increasing order.");
}

await mkdir(folder, { recursive: true });
const iso = (time: number) => new Date(time).toISOString();
const windows = [];
for (let time = from; time < to; time += 3 * day) windows.push([time, Math.min(time + 3 * day, to)] as const);
let done = 0;

async function download(start: number, end: number) {
  const file = resolve(folder, iso(start).slice(0, 10) + "_" + iso(end).slice(0, 10) + ".json");
  if (!existsSync(file)) {
    const options = { from: iso(start), to: iso(end) };
    for (let attempt = 0; ; attempt++) {
      try {
        const candles = await getResearchCandles("EUR_USD", "M1", 5000, options);
        const prices = (p: typeof candles[number]["mid"]) => [p.open, p.high, p.low, p.close];
        const rows = candles.flatMap(candle => {
          const time = Date.parse(candle.time);
          if (!candle.complete || time < start || time >= end) return [];
          return [[time, ...prices(candle.mid), ...prices(candle.bid), ...prices(candle.ask)]];
        });
        await writeFile(file + ".tmp", JSON.stringify(rows));
        await rename(file + ".tmp", file);
        break;
      } catch (error) {
        if (attempt === 4 || (error instanceof OandaRequestError && error.status && error.status < 500 && error.status !== 429)) throw error;
        await delay(500 * 2 ** attempt);
      }
    }
  }
  done++;
  if (done % 50 === 0 || done === windows.length) console.log(done + "/" + windows.length + " windows cached");
}

for (let i = 0; i < windows.length; i += 6) {
  await Promise.all(windows.slice(i, i + 6).map(([start, end]) => download(start, end)));
}

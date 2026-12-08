// Cache OANDA history for the Market Control backtest.
// Usage: tsx scripts/market-control/fetch-history.mts <outDir> [INSTRUMENT] [FROM]
// Writes <outDir>/<INST>_<GRAN>_M.json (mid: [t, o, h, l, c, v]) for D/H4/H1/M15
// and <outDir>/<INST>_M15_BA.json ([t, bo, bh, bl, bc, ao, ah, al, ac]).
// t = candle OPEN time in ms. Only complete candles are stored. Re-running skips existing files.
import fs from "node:fs";

process.loadEnvFile("../api-server/.env");
const HOST = process.env.OANDA_ENVIRONMENT === "live" ? "https://api-fxtrade.oanda.com" : "https://api-fxpractice.oanda.com";
const H = { Authorization: `Bearer ${process.env.OANDA_API_KEY}` };
const OUT = process.argv[2] ?? "../outputs/market-control-cache";
const INST = process.argv[3] ?? "EUR_USD";
const FROM = process.argv[4] ?? "2019-01-01T00:00:00Z";

type Raw = { time: string; complete: boolean; volume: number; mid?: Record<string, string>; bid?: Record<string, string>; ask?: Record<string, string> };

async function get(url: string): Promise<Raw[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { headers: H });
      if (response.status === 429 || response.status >= 500) throw new Error(`HTTP ${response.status}`);
      const json = (await response.json()) as { candles?: Raw[]; errorMessage?: string };
      if (!json.candles) throw new Error(json.errorMessage ?? "no candles");
      return json.candles;
    } catch (error) {
      if (attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

async function series(gran: string, price: "M" | "BA"): Promise<Raw[]> {
  const out: Raw[] = [];
  let cursor = FROM;
  for (;;) {
    const align = "&alignmentTimezone=America/New_York&dailyAlignment=17";
    const batch = await get(`${HOST}/v3/instruments/${INST}/candles?price=${price}&granularity=${gran}&from=${encodeURIComponent(cursor)}&count=5000${align}`);
    const fresh = batch.filter((c) => !out.length || Date.parse(c.time) > Date.parse(out.at(-1)!.time));
    out.push(...fresh.filter((c) => c.complete));
    if (batch.length < 5000 || !fresh.length) break;
    cursor = batch.at(-1)!.time;
  }
  return out;
}

fs.mkdirSync(OUT, { recursive: true });
for (const gran of ["D", "H4", "H1", "M15"]) {
  const file = `${OUT}/${INST}_${gran}_M.json`;
  if (fs.existsSync(file)) continue;
  const rows = await series(gran, "M");
  fs.writeFileSync(file, JSON.stringify(rows.map((c) => [Date.parse(c.time), +c.mid!.o, +c.mid!.h, +c.mid!.l, +c.mid!.c, c.volume])));
  console.log(`${INST} ${gran} mid: ${rows.length}`);
}
const ba = `${OUT}/${INST}_M15_BA.json`;
if (!fs.existsSync(ba)) {
  const rows = await series("M15", "BA");
  fs.writeFileSync(ba, JSON.stringify(rows.map((c) => [Date.parse(c.time), +c.bid!.o, +c.bid!.h, +c.bid!.l, +c.bid!.c, +c.ask!.o, +c.ask!.h, +c.ask!.l, +c.ask!.c])));
  console.log(`${INST} M15 BA: ${rows.length}`);
}
console.log("done");

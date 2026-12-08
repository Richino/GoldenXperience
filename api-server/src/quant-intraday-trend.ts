import { getPricing, getResearchCandles } from "../../frontend/src/lib/oanda/client.js";
import { FX_BASELINE, FX_SWING } from "../../frontend/src/lib/quant-intraday-trend/configuration.js";
import { executableSpread } from "../../frontend/src/lib/quant-intraday-trend/execution-filter.js";
import { eligibleAt, marketSessions } from "../../frontend/src/lib/quant-intraday-trend/session-manager.js";
import { scan } from "../../frontend/src/lib/quant-intraday-trend/signal-engine.js";
import { MINUTE, type Bar, type Conditions, type LiveConditionsSnapshot, type StrategyConfig } from "../../frontend/src/lib/quant-intraday-trend/types.js";

const INSTRUMENT = "EUR_USD";

function liveConditions(config: StrategyConfig, granularity: "M5" | "H1", historySize: number) {
  const duration = config.barMinutes * MINUTE;
  let history: Bar[] = [];
  let snapshot: Conditions | null = null;
  let refreshAt = 0;
  let flight: Promise<Conditions | null> | null = null;
  let liveCache: { expires: number; response: Promise<LiveConditionsSnapshot> } | undefined;

  async function refresh(now: number) {
    const latest = history.at(-1)?.end ?? 0;
    const count = history.length < historySize / 5 || now - latest > 19 * duration ? historySize : 20;
    const rows = await getResearchCandles(INSTRUMENT, granularity, count);
    const known = new Map((count === historySize ? [] : history).map(b => [b.time, b]));
    for (const row of rows) {
      if (!row.complete) continue;
      const time = Date.parse(row.time);
      if (!Number.isFinite(time) || time + duration > now) continue;
      if ([row.mid, row.bid, row.ask].some(ohlc => Object.values(ohlc).some(v => !Number.isFinite(v) || v <= 0))) continue;
      known.set(time, { ...row, time, end: time + duration, firstMinute: 0, lastMinute: 0 });
    }
    history = [...known.values()].sort((a, b) => a.time - b.time).slice(-historySize);
    snapshot = scan({ bars: history }, config).latest;
    refreshAt = Math.floor(now / duration) * duration + duration + 2000;
    if (snapshot && now - snapshot.time > duration && now - snapshot.time < 3 * duration) refreshAt = now + 10_000;
    return snapshot;
  }

  async function readConditions(now: number): Promise<LiveConditionsSnapshot> {
    if (now >= refreshAt && !flight) flight = refresh(now).finally(() => { flight = null; });
    const [technical, pricing] = await Promise.allSettled([flight ?? Promise.resolve(snapshot), getPricing([INSTRUMENT])]);
    const conditions = technical.status === "fulfilled" ? technical.value : null;
    const result = pricing.status === "fulfilled" ? pricing.value : null;
    const q = result?.status.state === "connected" && result.data[0]?.source === "oanda" ? result.data[0] : null;
    const quote = q && executableSpread(q.bid, q.ask, Infinity) && Number.isFinite(q.mid) ? q : null;
    const sessions = marketSessions(Math.floor(now / MINUTE) * MINUTE);
    const session = conditions?.session && sessions.find(s => s.name === conditions.session);
    const eligible = Boolean(conditions?.direction && now - conditions.time < duration && session && eligibleAt(now, false) &&
      quote?.status === "tradeable" && Math.abs(now - Date.parse(quote.time)) < 90_000 &&
      executableSpread(quote.bid, quote.ask, conditions.maxSpreadPips * config.pipSize));
    const reason = !quote ? "Verified OANDA pricing unavailable" : !conditions ? "Completed candle history unavailable" :
      quote.status !== "tradeable" ? "Market is closed or unavailable" : Math.abs(now - Date.parse(quote.time)) >= 90_000 ? "Live quote is stale" :
      now - conditions.time >= duration ? "Waiting for a completed " + granularity + " candle" : conditions.direction && !eligible ?
        "Live spread or session is outside execution limits" : conditions.reason;
    return { instrument: INSTRUMENT, quoteTime: quote?.time ?? null, currentPrice: quote?.mid ?? null,
      spreadPips: quote ? (quote.ask - quote.bid) / config.pipSize : null, conditions, eligible, reason };
  }

  return (now = Date.now()): Promise<LiveConditionsSnapshot> => {
    if (liveCache && liveCache.expires > now) return liveCache.response;
    const response = readConditions(now);
    liveCache = { expires: now + 5000, response };
    return response;
  };
}

export const intradayTrendConditions = liveConditions(FX_BASELINE, "M5", 5000);
export const swingTrendConditions = liveConditions(FX_SWING, "H1", 900);

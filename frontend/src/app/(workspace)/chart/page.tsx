import type { Metadata } from "next";
import { cookies } from "next/headers";
import { SignalWorkspace } from "@/components/signals/signal-workspace";
import { getApiData } from "@/lib/api/server";
import { isKnownInstrument } from "@/lib/instruments/catalog";
import { CHART_TIMEFRAMES, CHART_RANGES, TIMEFRAME_TO_GRANULARITY, candleCountForChartViewport, type ChartRange, type ChartTimeframe } from "@/lib/chart-utils";
import type { CandleSeries, ConnectionStatus, PaperChartTrade } from "@/types/forex";
import type { BinaryPrediction } from "@/types/binary";
import type { PendingManualEntry } from "@/types/pending-entry";

function finitePrice(value: string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export const metadata: Metadata = {
  title: "Charts",
};

export default async function ChartPage({ searchParams }: { searchParams: Promise<{ instrument?: string; trade?: string; order?: string; prediction?: string; entry?: string; stop?: string; target?: string; direction?: string; confidence?: string; rationale?: string; preferredEntryTime?: string; proposal?: string; plan?: string }> }) {
  const params = await searchParams;
  const cookieStore = await cookies();
  const savedInstrument = cookieStore.get("gx-last-chart-instrument")?.value?.toUpperCase();
  const requestedInstrument = params.instrument?.toUpperCase();
  const savedInstrumentIsValid = savedInstrument !== undefined && isKnownInstrument(savedInstrument);
  // Explicit links win, then the last chart the user chose. We only consult an
  // active paper trade when neither is available.
  const activeTrade = requestedInstrument || savedInstrumentIsValid
    ? null
    : await getApiData<{ trade: { id: string; instrument: string; status: string; closedAt: string | null } | null }>("/api/paper-cycle/chart-focus", 4_000)
      .then((payload) => payload.trade)
      .catch(() => null);
  const requested = requestedInstrument ?? (savedInstrumentIsValid ? savedInstrument : null) ?? activeTrade?.instrument ?? "EUR_USD";
  const instrument = isKnownInstrument(requested) ? requested : "EUR_USD";
  // Start with the saved selection, including the server's initial candle
  // fetch. Client-only preferences otherwise flash M15 on every chart visit.
  const savedTimeframe = cookieStore.get("gx-chart-timeframe")?.value as ChartTimeframe;
  const savedRange = cookieStore.get("gx-chart-range")?.value as ChartRange;
  const initialTimeframe: ChartTimeframe = CHART_TIMEFRAMES.includes(savedTimeframe) ? savedTimeframe : "15m";
  const initialRange: ChartRange = CHART_RANGES.includes(savedRange) ? savedRange : "1D";
  const focusTradeId = params.trade && /^[0-9a-f-]{36}$/i.test(params.trade)
    ? params.trade
    : activeTrade?.id ?? null;
  const focusPredictionId = params.prediction && /^[0-9a-f-]{36}$/i.test(params.prediction) ? params.prediction : null;
  const entry = finitePrice(params.entry);
  const stop = finitePrice(params.stop);
  const target = finitePrice(params.target);
  const initialSetupFocus = entry !== null && stop !== null && target !== null && entry !== stop && entry !== target
    ? { entry, stop, target }
    : null;
  const direction: "long" | "short" | null = params.direction === "long" || params.direction === "short" ? params.direction : null;
  const confidence = Number(params.confidence);
  const initialManualProposal = params.proposal === "manual-analysis" && initialSetupFocus && direction
    ? {
        ...initialSetupFocus,
        direction,
        confidence: Number.isFinite(confidence) && confidence >= 1 && confidence <= 100 ? Math.round(confidence) : null,
        rationale: params.rationale?.slice(0, 480) ?? "",
        preferredEntryTime: params.preferredEntryTime?.slice(0, 140) ?? "",
      }
    : null;
  // A focused trade must be present on the first render. Previously this page
  // always handed the workspace an empty trade list, so a direct journal/chart
  // link painted the default Trade action before client hydration replaced it
  // with Close Trade.
  const [candleResult, paperTrades, pendingEntries, focusPrediction] = await Promise.all([
    getApiData<{ data: CandleSeries; status: ConnectionStatus }>(
      `/api/oanda/candles?instrument=${instrument}&granularity=${TIMEFRAME_TO_GRANULARITY[initialTimeframe]}&count=${candleCountForChartViewport(initialTimeframe, initialRange)}&price=B`,
    ),
    getApiData<{ trades: PaperChartTrade[] }>(
      `/api/paper-cycle/trades?instrument=${instrument}${focusTradeId ? `&trade=${focusTradeId}` : ""}`,
    ).catch(() => ({ trades: [] })),
    getApiData<{ entries: PendingManualEntry[] }>("/api/pending-entries?scope=active", 4_000)
      .catch(() => ({ entries: [] })),
    focusPredictionId
      ? getApiData<{ prediction?: BinaryPrediction }>(`/api/binary/prediction?id=${focusPredictionId}`).then(payload => payload.prediction ?? null).catch(() => null)
      : Promise.resolve(null),
  ]);

  return (
    <SignalWorkspace
      strategySetups={[]}
      initialInstrument={candleResult.data.instrument}
      primarySeries={candleResult.data}
      primarySeriesRange={initialRange}
      initialTimeframe={initialTimeframe}
      initialRange={initialRange}
      initialStatus={candleResult.status}
      paperPlans={[]}
      initialPaperTrades={paperTrades.trades}
      initialPendingEntries={pendingEntries.entries}
      initialFocusTradeId={focusTradeId}
      initialPendingEntryId={params.order && /^[0-9a-f-]{36}$/i.test(params.order) ? params.order : null}
      initialPredictionFocus={focusPrediction?.instrument === instrument ? focusPrediction : null}
      initialSetupFocus={initialSetupFocus}
      initialManualProposal={initialManualProposal}
      initialPlanHandoff={params.plan === "analyze"}
    />
  );
}

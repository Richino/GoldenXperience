import { attachRiskNetCash, observeRiskExcursions } from "./risk-reporting.js";
import { runTechnicalAnalysis, technicalHistory } from "./technical-analyzer.js";
import { startRiskExcursionObserver } from "./risk-excursion-observer.js";
import { CANDLE_ALIGNMENT } from "../../frontend/src/lib/strategy/candle-clock.js";
import { verifiedAbsorptionAlerts } from "./absorption-alerts.js";
import { parseAbsorptionSettings } from "../../frontend/src/lib/indicators/absorption.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { planReview } from "./plan-review.js";
import { pairTrends, pairTrendsHealth, startPairTrendsScanner } from "./pair-trends.js";
import { URL, fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { config as loadDotenv } from "dotenv";
import { WebSocket, WebSocketServer } from "ws";

import { OandaPricingStream } from "./oanda-stream.js";
import { MarketRecorder } from "./market-recording.js";
import { MarketMovementEngine } from "./market-movement.js";
import { MarketPatternEngine } from "./market-patterns.js";
import { MarketObserverService, ObserverServiceError } from "./market-observer-service.js";
import { startRecordingContext } from "./market-recording-context.js";
import { createMockTick, getDefaultMockInstruments } from "./mock-stream.js";
import type {
  MajorInstrument,
  MarketPriceTick,
  MarketStreamMessage,
  MarketStreamStatus,
} from "./market-stream-types.js";
import { MAJOR_INSTRUMENTS } from "../../frontend/src/types/forex.js";
import { verifiedAccountSummary, ACCOUNT_UNAVAILABLE_MESSAGE } from "../../frontend/src/lib/account-summary.js";
import { historyAtSnapshot, snapshotFills } from "../../frontend/src/lib/home/financial-snapshot.js";
import { getAllCalendarEvents, getEconomicCalendar } from "../../frontend/src/lib/calendar/forex-factory.js";
import { ingestCalendarEvents, nightlyNewsRetagIfDue } from "./news-tagging.js";
import { newsPredictionsSnapshot, runNewsPredictionJournal } from "./news-predictions.js";
import { isKnownInstrument, pipSizeFor } from "../../frontend/src/lib/instruments/catalog.js";
import {
  getAccountSummary,
  getAccountSnapshot,
  getAccountBalanceHistory,
  getCandles,
  getOpenPositions,
  getPricing,
  testOandaConnection,
} from "../../frontend/src/lib/oanda/client.js";
import { getStrategySnapshot } from "../../frontend/src/lib/strategy/strategy-service.js";
import { getForexSessionStatus } from "../../frontend/src/lib/strategy/session.js";
import { computePairStrength, STRENGTH_PAIRS, type PairStrengthSnapshot } from "../../frontend/src/lib/strategy/pair-strength.js";

import type { Candle } from "../../frontend/src/types/forex.js";
import { databaseConfigured, query } from "./database.js";
import { nyTradability } from "./market-selection-service.js";
import { morningPicksSnapshot, runMorningScan, startMorningScanner, scheduledScanAuthorized, MorningRefreshLimited } from "./morning-market-scanner.js";
import { cookieName, login, logout, sessionUser } from "./auth.js";
import { decideResearchExperiment, forwardResearchSummary, latestDayTradingValidation, latestResearchExperiment, latestResearchHoldout, latestResearchRun, latestWalkForwardResearch, processNextResearchJob, researchDiagnostics, researchExperimentDiagnostics, researchSummary, runDayTradingValidation, runResearchExperiment, runWalkForwardResearch, startLockedResearchHoldout, startStrictHistoricalBackfill, stopResearchRun } from "./research.js";
import { collectMultiStrategyCycle, collectPaperCycle, decidePaperBatch, fastResolveFilledTrades, liveResolvePaperTrades, journalTradeLog, journalTradeSummary, multiStrategyOverview, multiStrategyWatchlist, paperCycleOverview, paperCycleOpenTrades, paperRiskExposure, paperRiskPolicy, paperTradesForInstrument, parsePaperRiskConfiguration, reviewPaperTrade, syncPracticeBrokerHistory, requestPracticeHistorySync, updatePaperRiskPolicy, watchlistSnapshot } from "./paper-cycle.js";
import { momentumShortInversionStatus } from "./momentum-short-inversion.js";
import { markNotificationsRead, notificationsForUser, pushPublicKey, queueNotification, removePushSubscription, savePushSubscription } from "./notifications.js";
import { startNewsReminders } from "./news-reminders.js";
import { startMarketHoursAlerts } from "./market-hours-alerts.js";
import { cashCloseSettings, updateCashCloseSettings, startCashCloseMonitor } from "./cash-close-conditions.js";
import { withManualTradeLock } from "./manual-trade-lock.js";
import { backfillPracticeEntryCosts, practiceExecutionOverview, setPracticeExecutionEnabled } from "./practice-execution.js";
import { binaryJournal, binaryPerformance, binaryPredictionDetail, binaryWatchlistSnapshot, collectBinaryCycle, recentBinaryPredictions, resolveDueBinaryPredictions } from "./binary-engine.js";
import { binaryAdaptiveStats } from "./binary-adaptive-stats.js";
import { binaryCollectionEnabled } from "./binary-lifecycle.js";
import { startIdleResearchWorker } from "./idle-research-worker.js";
import { binaryAdaptiveSelectorStatus } from "./binary-adaptive-selector.js";
import { collectPatternV1Cycle, patternV1Disagreement, patternV1Status } from "./pattern-v1-engine.js";
import { collectBreakoutConfidenceV1Cycle } from "./breakout-confidence-v1-collector.js";
import { createManualTradeProposal } from "./manual-analysis.js";
import { explainAnalysis } from "./analyze-explain.js";
import { MarketControlService } from "./market-control-service.js";
import { ZoneHistoryService } from "./zone-history-service.js";
import { intradayTrendConditions, swingTrendConditions } from "./quant-intraday-trend.js";
import { parseExplanationFacts } from "../../frontend/src/lib/strategy/analyze-v2/explain.js";
import { runTradeMonitor } from "./trade-monitor-service.js";
import { acceptPullbackSignal, pullbackAutomationForUser, rejectPullbackSignal, runPullbackAutomations, setPullbackAutomation } from "./pullback-automation.js";
import { createPlannedSetup, evaluatePlannedSetup, evaluateActivePlannedSetups } from "./planned-setup-service.js";
import { confirmationProgress, editTradePlan, generateAndStoreTradePlans } from "./trade-plan-service.js";
import { startTradePlanMonitor } from "./trade-plan-monitor.js";
import { autoTradeSettings, saveAutoTradeSettings } from "./trade-plan-settings.js";
import { latestResearch, researchUsage } from "./intelligence/research-service.js";
import { cancelResearchJob, dismissResearchJob, handleOpenAIWebhook, refreshDueResearch, requestResearch, researchJobForUser, researchJobsForUser, startResearchWorker } from "./intelligence/research-jobs.js";
import { TradePlanError, approveAnalysis, approveTradePlan, cancelTradePlan, getTradePlan, listTradePlans, pauseTradePlan, rejectTradePlan, resumeTradePlan } from "./trade-plans.js";
import {
  activateDuePendingManualEntries,
  cancelPendingManualEntry,
  closeActiveManualTrade,
  updateActiveManualTradeLevels,
  updatePendingEntryLevels,
  manualPositionSize,
  estimateOrderMargin,
  calculateManualTradeRisk,
  parseSizeChoice,
  createPendingManualEntry,
  editPendingManualEntry,
  evaluatePendingManualEntries,
  expirePendingManualEntries,
  hasArmedManualWork,
  pendingManualEntriesForUser,
  recoverTriggeringManualEntries,
  resolveOpenManualTrades,
  reconcileManualOandaOrders,
} from "./pending-manual-entries.js";
import { evaluateNewsStraddles, newsStraddleMayBeArmed, sweepNewsStraddles } from "./news-straddle.js";
import { previewManualOco, armManualOco, armNewsV3, previewNewsV3, cancelNewsV3, resetNewsHalt } from "./news-straddle/service.js";
import { accountKey as newsAccountKey } from "./news-straddle/broker.js";
import { newsRuntimeStatus, publicRun, readUserNewsRun } from "./news-straddle/store.js";
import { startNewsStraddleRuntime } from "./news-straddle/runtime.js";
import { SwingIntelligenceService } from "./swing/service.js";
import { swingSettings } from "./swing/config.js";
import type { SwingScope } from "./swing/store.js";
import type { SwingStyle } from "../../frontend/src/lib/swing-intelligence.js";

// The multi-strategy + adaptive engine replaces the single liquidity strategy as
// the active forex collector. Default on; set MULTISTRATEGY_ENABLED=false to roll
// back to the preserved liquidity strategy.
const MULTISTRATEGY_ENABLED = (process.env.MULTISTRATEGY_ENABLED ?? "true").toLowerCase() !== "false";
// The automated strategy collector (multi-strategy engine, adaptive engine and
// its research add-ons) is OFF by default: it scored ~5,400 candidates a day
// and had opened no trade since 2026-09-25. Set PAPER_COLLECTOR_ENABLED=true to
// run it again. The economic-calendar ingest in the same loop keeps running.
const PAPER_COLLECTOR_ENABLED = (process.env.PAPER_COLLECTOR_ENABLED ?? "false").toLowerCase() === "true";

const STREAM_INSTRUMENTS: MajorInstrument[] = [...MAJOR_INSTRUMENTS];

for (const file of [".env", ".env.local"]) {
  const envPath = path.join(process.cwd(), file);
  if (fs.existsSync(envPath)) loadDotenv({ path: envPath, override: false });
}

const environment: "practice" | "live" = process.env.OANDA_ENVIRONMENT === "live" ? "live" : "practice";
const accountId = process.env.OANDA_ACCOUNT_ID?.trim() || null;
const apiKey = process.env.OANDA_API_KEY?.trim() || process.env.OANDA_API_TOKEN?.trim() || null;
const configuredInstruments = (process.env.MARKET_STREAM_INSTRUMENTS || "")
  .split(",")
  .map((instrument) => instrument.trim())
  .filter((instrument): instrument is MajorInstrument => STREAM_INSTRUMENTS.includes(instrument as MajorInstrument));
const observerRequested = process.env.MARKET_OBSERVER_ENABLED !== "false";
const swingConfig = swingSettings();
const config = {
  accountId,
  apiKey,
  environment,
  streamBaseUrl: environment === "practice" ? "https://stream-fxpractice.oanda.com" : "https://stream-fxtrade.oanda.com",
  port: Number(process.env.MARKET_STREAM_WS_PORT) || 8787,
  instruments: [...new Set([...(observerRequested ? [...configuredInstruments, ...STREAM_INSTRUMENTS] : configuredInstruments.length ? configuredInstruments : STREAM_INSTRUMENTS), ...(swingConfig.enabled ? swingConfig.instruments : [])])],
  isConfigured: Boolean(accountId && apiKey),
};
const PORT = Number(process.env.PORT) || config.port;
const swingIntelligence = new SwingIntelligenceService((scope, message) => { void publishSwingEvent(scope, message); }, swingConfig);
const recordingRequested = process.env.MARKET_RECORDING_ENABLED === "true";
const recordingInstruments = (process.env.MARKET_RECORDING_INSTRUMENTS || "EUR_USD")
  .split(",").map(value => value.trim().toUpperCase()).filter(value => config.instruments.includes(value));
const marketRecorder = recordingRequested && config.isConfigured && config.environment === "practice" && recordingInstruments.length
  ? new MarketRecorder({ directory: process.env.MARKET_RECORDING_DIR || fileURLToPath(new URL("../../data/market-recordings/", import.meta.url)), instruments: recordingInstruments, environment: "practice" })
  : null;
const movementRequested = process.env.MARKET_MOVEMENT_ENABLED === "true" || observerRequested;
const patternsRequested = process.env.MARKET_PATTERNS_ENABLED === "true" || observerRequested;
const marketMovement = (movementRequested || patternsRequested) && config.isConfigured && config.environment === "practice"
  ? new MarketMovementEngine(config.instruments) : null;
const marketPatterns = patternsRequested && marketMovement ? new MarketPatternEngine(config.instruments, marketMovement) : null;
const marketObserver = observerRequested && marketPatterns ? new MarketObserverService(marketPatterns, Boolean(process.env.OPENAI_API_KEY?.trim()) && process.env.MARKET_OBSERVER_AI_ENABLED !== "false") : null;
const observerAnalysisBusy = new Set<string>();
const contextInstruments = marketPatterns ? [...new Set([...recordingInstruments, ...config.instruments])] : recordingInstruments;
const stopRecordingContext = marketRecorder || marketPatterns ? startRecordingContext(marketRecorder, contextInstruments, undefined, marketPatterns ? (kind, data, receivedAt) => {
  if (kind === "candles") marketPatterns?.context(data, receivedAt);
  if (kind === "context-error") marketPatterns?.contextError(data);
  marketObserver?.context(kind, data, receivedAt);
} : undefined, recordingInstruments) : null;
let pricingStream: OandaPricingStream | null = null;
const GRANULARITIES = new Set(["M1", "M5", "M15", "M30", "H1", "H4", "D", "W"]);
function normalizeOrigin(value: string) {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

const allowedOrigins = new Set(
  (process.env.FRONTEND_ORIGIN || "http://localhost:3000")
    .split(",")
    .map(normalizeOrigin)
    .filter((origin): origin is string => Boolean(origin)),
);

const subscriptions = new WeakMap<WebSocket, Set<MajorInstrument>>();
const clientAlive = new WeakMap<WebSocket, boolean>();
const swingSocketTokens = new WeakMap<WebSocket, string>();
const latestPrices = new Map<MajorInstrument, MarketPriceTick>();
let currentStatus: MarketStreamStatus;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function freshTick(tick: MarketPriceTick | undefined) {
  const receivedAt = tick ? Date.parse(tick.time) : Number.NaN;
  return Boolean(
    tick
    && tick.source === "oanda"
    && Number.isFinite(tick.bid)
    && Number.isFinite(tick.ask)
    && tick.bid > 0
    && tick.ask >= tick.bid
    && Number.isFinite(receivedAt)
    && Date.now() - receivedAt <= 30_000,
  );
}

/**
 * Pending-entry creation must use a current executable OANDA quote. The stream
 * normally supplies it, but a restarted/disconnected stream cache must not
 * reject a trade while the authenticated REST pricing endpoint is healthy.
 */
async function executableTick(instrument: MajorInstrument): Promise<MarketPriceTick | null> {
  const cached = latestPrices.get(instrument);
  if (freshTick(cached)) return cached ?? null;

  const pricing = await getPricing([instrument]);
  const quote = pricing.data.find((candidate) => candidate.instrument === instrument);
  if (
    pricing.status.state !== "connected"
    || pricing.status.source !== "oanda"
    || !quote
    || !Number.isFinite(quote.bid)
    || !Number.isFinite(quote.ask)
    || quote.bid <= 0
    || quote.ask < quote.bid
    || !Number.isFinite(Date.parse(quote.time))
    || Date.now() - Date.parse(quote.time) > 30_000
  ) return null;

  const refreshed: MarketPriceTick = {
    type: "price",
    instrument,
    displayName: quote.displayName,
    bid: quote.bid,
    ask: quote.ask,
    mid: quote.mid,
    spread: quote.ask - quote.bid,
    status: quote.status,
    time: quote.time,
    source: "oanda",
    sequence: Date.now(),
  };
  latestPrices.set(instrument, refreshed);
  return refreshed;
}

function cors(request: IncomingMessage, response: ServerResponse) {
  const origin = request.headers.origin ? normalizeOrigin(request.headers.origin) : null;
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Access-Control-Allow-Credentials", "true");
}

function json(request: IncomingMessage, response: ServerResponse, body: unknown, status = 200) {
  cors(request, response);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  // Legacy simulation/strategy contracts retain their fields for compatibility;
  // their R-like scores must not be mistaken for verified financial metrics.
  const legacyMetrics = /^\/api\/(?:research|paper-cycle|multistrategy|trade-monitor|news-straddle)(?:\/|\?|$)/.test(request.url ?? "");
  const payload = legacyMetrics && body && typeof body === "object" && !Array.isArray(body)
    ? { ...body, riskReporting: { financialRVerified: false, legacyMeasurementBasis: "Strategy or sizing scores; not verified net financial R. Use the journal's risk-qualified fields for financial reporting." } }
    : body;
  response.end(JSON.stringify(payload));
}

function parseInstruments(value: string | null): MajorInstrument[] {
  if (!value) return [...config.instruments];
  const instruments = value
    .split(",")
    .map((instrument) => instrument.trim().toUpperCase())
    .filter(isKnownInstrument);
  return instruments.length ? [...new Set(instruments)] as MajorInstrument[] : [...config.instruments];
}

function cookies(request: IncomingMessage) {
  return Object.fromEntries((request.headers.cookie || "").split(";").map((item) => item.trim().split(/=(.*)/s)).filter(([key]) => key));
}

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>; } catch { return null; }
}

function sessionCookie(token: string, expires: Date) {
  const domain = process.env.SESSION_COOKIE_DOMAIN?.trim();
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; ${domain ? `Domain=${domain}; ` : ""}${process.env.NODE_ENV === "production" ? "Secure; " : ""}Expires=${expires.toUTCString()}`;
}

/** Trade plan routes: TradePlanError carries its status; a DB-refused transition is a 409. */
async function tradePlanResponse(request: IncomingMessage, response: ServerResponse, run: () => Promise<unknown>) {
  try {
    return json(request, response, await run());
  } catch (error) {
    if (error instanceof TradePlanError) return json(request, response, { error: error.message }, error.statusCode);
    if ((error as { code?: string })?.code === "23514") return json(request, response, { error: "That status change is not allowed." }, 409);
    console.error("[trade-plans] request failed", error);
    return json(request, response, { error: "Trade plan request failed." }, 500);
  }
}

async function requireOwner(request: IncomingMessage, response: ServerResponse) {
  if (!databaseConfigured()) { json(request, response, { error: "Database is not configured." }, 503); return null; }
  const user = await sessionUser(cookies(request)[cookieName]);
  if (!user) { json(request, response, { error: "Authentication required." }, 401); return null; }
  return user;
}

async function handleApi(request: IncomingMessage, response: ServerResponse) {
  if (!request.url) return json(request, response, { error: "Missing request URL." }, 400);
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  // Any change (close, cancel, place, edit) must not be followed by a reused
  // pre-change balance; the next snapshot read goes to OANDA.
  if (request.method && request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
    accountSnapshotShares.clear();
    // A read that started mid-change may hold the old balance; drop it too.
    response.once("finish", () => accountSnapshotShares.clear());
  }

  if (request.method === "OPTIONS") {
    cors(request, response);
    response.writeHead(204);
    return response.end();
  }
  // OpenAI completion webhook: authenticated by its signature, not a session. It only wakes the job.
  if (url.pathname === "/api/webhooks/openai" && request.method === "POST") {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    try {
      const result = await handleOpenAIWebhook(Buffer.concat(chunks).toString("utf8"), request.headers);
      response.writeHead(result.status, { "Content-Type": "application/json" });
      return response.end(JSON.stringify(result.body));
    } catch (error) {
      console.error("[research-jobs] webhook failed", error);
      response.writeHead(500, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ error: "Webhook handling failed." }));
    }
  }
  if (url.pathname === "/api/auth/login" && request.method === "POST") {
    if (!databaseConfigured()) return json(request, response, { error: "Database is not configured." }, 503);
    const ip = request.socket.remoteAddress || "unknown"; const attempt = loginAttempts.get(ip); const now = Date.now();
    if (attempt && attempt.resetAt > now && attempt.count >= 5) return json(request, response, { error: "Too many login attempts. Try again later." }, 429);
    const payload = await body(request);
    if (typeof payload?.email !== "string" || typeof payload.password !== "string") return json(request, response, { error: "Email and password are required." }, 400);
    const result = await login(payload.email, payload.password);
    if (!result) { loginAttempts.set(ip, { count: attempt && attempt.resetAt > now ? attempt.count + 1 : 1, resetAt: now + 15 * 60_000 }); return json(request, response, { error: "Invalid email or password." }, 401); }
    loginAttempts.delete(ip);
    response.setHeader("Set-Cookie", sessionCookie(result.token, result.expiresAt));
    return json(request, response, { user: { id: result.userId, email: payload.email.trim().toLowerCase() } });
  }
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    if (databaseConfigured()) await logout(cookies(request)[cookieName]);
    response.setHeader("Set-Cookie", `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    return json(request, response, { ok: true });
  }
  if (url.pathname === "/api/auth/me" && request.method === "GET") {
    const user = await requireOwner(request, response); if (!user) return;
    return json(request, response, { user });
  }
  if (url.pathname === "/api/morning-picks/scheduled" && request.method === "POST") {
    if (!scheduledScanAuthorized(request.headers.authorization)) return json(request, response, { error: "Scheduled job authentication required." }, 401);
    return json(request, response, await runMorningScan("scheduled"));
  }
  if (url.pathname.startsWith("/api/")) {
    const user = await requireOwner(request, response); if (!user) return;
    if (url.pathname === "/api/quant-lab/intraday-trend" || url.pathname === "/api/quant-lab/swing-trend") {
      if (request.method !== "GET") return json(request, response, { error: "Method not allowed." }, 405);
      response.setHeader("Cache-Control", "no-store");
      const conditions = url.pathname === "/api/quant-lab/swing-trend" ? swingTrendConditions : intradayTrendConditions;
      return json(request, response, await conditions());
    }
    if (url.pathname === "/api/technical-analyzer/analyze" || url.pathname === "/api/technical-analyzer/history") {
      const analyze = url.pathname.endsWith("/analyze");
      if (request.method !== (analyze ? "POST" : "GET")) return json(request, response, { error: "Method not allowed." }, 405);
      const payload = analyze ? await body(request) : null;
      const instrument = analyze ? payload?.instrument : url.searchParams.get("instrument");
      if ((analyze || instrument) && (typeof instrument !== "string" || !isKnownInstrument(instrument))) return json(request, response, { error: "Choose a supported forex pair." }, 400);
      try {
        return json(request, response, analyze ? await runTechnicalAnalysis(user.id, instrument as string) : await technicalHistory(user.id, typeof instrument === "string" ? instrument : undefined));
      } catch {
        return json(request, response, { error: "Technical analyzer unavailable. Verify the OANDA Practice connection, sufficient completed history, and database migrations 068–069. No forecast was issued or changed." }, 503);
      }
    }
    if (url.pathname === "/api/indicators/absorption/alerts" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.instrument !== "string" || !isKnownInstrument(payload.instrument) || typeof payload?.timeframe !== "string" || !["M1", "M5", "M15", "M30", "H1", "H4", "D", "W"].includes(payload.timeframe)
        || !Array.isArray(payload?.eventIds) || payload.eventIds.length > 16 || !payload.eventIds.every((id: unknown) => typeof id === "string" && id.length < 200)) {
        return json(request, response, { error: "Invalid absorption alert request." }, 400);
      }
      let settings;
      try { settings = parseAbsorptionSettings(payload.settings); } catch { return json(request, response, { error: "Invalid absorption settings." }, 400); }
      const history = await cachedCandles(payload.instrument as MajorInstrument, payload.timeframe, 300, undefined);
      if (history.data.source !== "oanda" || history.status.state !== "connected") return json(request, response, { error: "Verified OANDA candles unavailable." }, 503);
      const alerts = verifiedAbsorptionAlerts(history.data, settings, payload.eventIds);
      let queued = 0;
      for (const alert of alerts) if (await queueNotification({ ...alert, userId: user.id })) queued++;
      return json(request, response, { queued });
    }
    if (url.pathname === "/api/swing-intelligence" || url.pathname.startsWith("/api/swing-intelligence/")) {
      const payload = request.method === "POST" ? await body(request) : null;
      const instrument = String(payload?.instrument ?? url.searchParams.get("instrument") ?? "EUR_USD").toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported OANDA instrument." }, 400);
      const suffix = url.pathname.slice("/api/swing-intelligence".length);
      try {
        if (suffix === "/plans" && request.method === "GET") return json(request, response, { plans: await swingIntelligence.plans(user.id) });
        if (suffix === "/analyze" && request.method === "POST") return json(request, response, await swingIntelligence.analyze(user.id, instrument), 202);
        if (suffix === "/accept" && request.method === "POST") {
          if (typeof payload?.assessmentId !== "string" || typeof payload?.scenarioId !== "string" || typeof payload?.terms !== "string"
            || typeof payload?.lower !== "number" || typeof payload?.upper !== "number") return json(request, response, { error: "Review a current plan before accepting it." }, 400);
          return json(request, response, await swingIntelligence.accept(user.id, instrument, payload.assessmentId, payload.scenarioId, payload.terms, payload.lower, payload.upper));
        }
        if (suffix === "/monitor" && (request.method === "POST" || request.method === "DELETE")) {
          const active = request.method === "POST";
          const style = String(payload?.style ?? swingConfig.style);
          if (!["AGGRESSIVE", "BALANCED", "CONSERVATIVE"].includes(style)) return json(request, response, { error: "Choose Aggressive, Balanced or Conservative." }, 400);
          return json(request, response, await swingIntelligence.monitor(user.id, instrument, active, style as SwingStyle));
        }
        if (suffix === "/research" && request.method === "POST") {
          if (payload?.force !== undefined && typeof payload.force !== "boolean") return json(request, response, { error: "force must be a boolean." }, 400);
          return json(request, response, await swingIntelligence.request(user.id, instrument, payload?.force === true), 202);
        }
        if (request.method !== "GET") return json(request, response, { error: "Method not supported." }, 405);
        const zoneMatch = suffix.match(/^\/zones\/([0-9a-f-]{36})$/i);
        if (zoneMatch) {
          const detail = await swingIntelligence.zone(user.id, instrument, zoneMatch[1]);
          return detail ? json(request, response, detail) : json(request, response, { error: "Zone not found." }, 404);
        }
        const sections = new Set(["", "/assessment", "/evidence", "/structure", "/zones", "/movement", "/control", "/scenarios", "/decisions", "/changes", "/research"]);
        if (!sections.has(suffix)) return json(request, response, { error: "Swing intelligence route not found." }, 404);
        const view = await swingIntelligence.view(user.id, instrument);
        const section: Record<string, unknown> = {
          "": view, "/assessment": { assessment: view.assessment, fresh: view.assessmentFresh },
          "/evidence": { evidence: view.assessment?.fundamentalEvidence ?? [], sources: view.assessment?.sources ?? [], calendar: view.assessment?.calendar ?? [] },
          "/structure": { market: view.market }, "/zones": { zones: view.zones, unavailable: view.unavailableZones },
          "/movement": { movement: view.movement }, "/control": { control: view.control, preference: view.preference },
          "/scenarios": { scenarios: view.scenarios, analysisOnly: true }, "/decisions": { history: view.events.filter(e => ["DECISION_CHANGED", "SCENARIO_ELIGIBLE", "SCENARIO_INVALIDATED"].includes(e.kind)) },
          "/changes": { changes: view.events }, "/research": { job: view.job, usage: view.usage, configured: Boolean(process.env.OPENAI_API_KEY?.trim()), runtime: view.runtime },
        };
        return json(request, response, section[suffix]);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === "42P01") return json(request, response, { error: "Swing intelligence storage is not installed. Apply the pending database migration." }, 503);
        console.error("[swing] API request failed", code ?? "analysis_unavailable");
        return json(request, response, { error: request.method === "GET" ? "Swing intelligence is temporarily unavailable." : "The analysis request could not be accepted. Check worker availability and monitoring status." }, 409);
      }
    }
    if (url.pathname.startsWith("/api/market-observer")) {
      if (url.pathname === "/api/market-observer/active" && request.method === "GET") {
        if (!marketObserver) return json(request, response, { instruments: [] });
        try { return json(request, response, { instruments: await marketObserver.activeInstruments(user.id) }); }
        catch (error) { console.error("[observer] active plans read failed", error); return json(request, response, { error: "Active monitoring is temporarily unavailable." }, 502); }
      }
      const payload = request.method === "POST" ? await body(request) : null;
      const instrument = String(payload?.instrument ?? url.searchParams.get("instrument") ?? "EUR_USD").toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (!marketObserver) return json(request, response, { enabled: false, reason: "Live observer requires OANDA practice credentials.", plan: null, history: [], storage: "unavailable" });
      if (!config.instruments.includes(instrument)) return json(request, response, { enabled: false, reason: "Live monitoring is available for the featured pairs. Analyze still works for this pair.", plan: null, history: [], storage: "unavailable" });
      if (url.pathname === "/api/market-observer/background" && request.method === "POST") {
        if (typeof payload?.enabled !== "boolean") return json(request, response, { error: "Choose whether background monitoring is enabled." }, 400);
        try {
          await marketObserver.setBackground(user.id, instrument, payload?.mode === "SWING" ? "SWING" : "NORMAL", payload.enabled);
          return json(request, response, await marketObserver.snapshot(user.id, instrument));
        } catch (error) { return json(request, response, { error: error instanceof ObserverServiceError ? error.message : "Background monitoring could not be saved." }, 502); }
      }
      if (url.pathname === "/api/market-observer/review" && request.method === "POST") {
        if (!/^[0-9a-f-]{36}$/i.test(String(payload?.planId ?? "")) || !["accepted", "rejected"].includes(String(payload?.decision))) return json(request, response, { error: "Choose a valid plan and decision." }, 400);
        try {
          await marketObserver.review(user.id, instrument, String(payload?.planId), payload?.decision as "accepted" | "rejected");
          return json(request, response, await marketObserver.snapshot(user.id, instrument));
        } catch (error) { return json(request, response, { error: error instanceof ObserverServiceError ? error.message : "This plan could not be reviewed." }, 409); }
      }
      if (url.pathname === "/api/market-observer" && request.method === "GET") return json(request, response, await marketObserver.snapshot(user.id, instrument));
      if (url.pathname === "/api/market-observer/journal" && request.method === "GET") {
        try { return json(request, response, await marketObserver.journal(user.id, instrument)); }
        catch (error) { console.error("[observer] journal read failed", error); return json(request, response, { error: "Plan history is temporarily unavailable." }, 502); }
      }
      if (url.pathname === "/api/market-observer/evaluation" && request.method === "GET") {
        try { return json(request, response, await marketObserver.evaluation(user.id, instrument)); }
        catch (error) { console.error("[observer] evaluation read failed", error); return json(request, response, { error: "Signal evaluation is temporarily unavailable." }, 502); }
      }
      if (url.pathname === "/api/market-observer/analyze" && request.method === "POST") {
        const key = `${user.id}:${instrument}`;
        if (observerAnalysisBusy.has(key)) return json(request, response, { error: "Analysis is already running on this pair." }, 409);
        observerAnalysisBusy.add(key);
        try { return json(request, response, await marketObserver.analyze(user.id, instrument, payload?.mode === "SWING" ? "SWING" : "NORMAL")); }
        catch (error) {
          console.error("[observer] analysis failed", error);
          return json(request, response, { error: error instanceof ObserverServiceError ? error.message : "Analysis could not be saved. Please try again when the connection recovers." }, 502);
        }
        finally { observerAnalysisBusy.delete(key); }
      }
      if (url.pathname === "/api/market-observer/plan" && request.method === "DELETE") {
        try { await marketObserver.cancel(user.id, instrument); return json(request, response, await marketObserver.snapshot(user.id, instrument)); }
        catch (error) { console.error("[observer] stop monitoring failed", error); return json(request, response, { error: "Monitoring could not be stopped. Please try again." }, 502); }
      }
      return json(request, response, { error: "Observer route not found." }, 404);
    }
    if (url.pathname === "/api/morning-picks" && request.method === "GET") return json(request, response, await morningPicksSnapshot());
    if (url.pathname === "/api/pair-trends" && request.method === "GET") return json(request, response, await pairTrends());
    if (url.pathname === "/api/morning-picks/refresh" && request.method === "POST") {
      try { return json(request, response, await runMorningScan("manual")); }
      catch (error) {
        if (error instanceof MorningRefreshLimited) { response.setHeader("Retry-After", "60"); return json(request, response, { error: error.message }, 429); }
        throw error;
      }
    }
    if (url.pathname === "/api/watchlist" && request.method === "GET") {
      return json(request, response, { watchlist: await watchlistSnapshot() });
    }
    if (url.pathname === "/api/market-control/zone-history" && request.method === "GET") {
      const p = url.searchParams;
      const instrument = (p.get("instrument") || "").toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: `Unknown instrument "${instrument}".` }, 400);
      const low = Number(p.get("low")), high = Number(p.get("high")), entry = Number(p.get("entry"));
      const side = p.get("side"), approach = p.get("approach");
      if (!(low > 0 && high >= low && entry > 0) || (side !== "long" && side !== "short") || (approach !== "below" && approach !== "above")) {
        return json(request, response, { error: "Give low, high, entry, side (long|short) and approach (below|above)." }, 400);
      }
      try {
        return json(request, response, await zoneHistoryService.read(instrument, { low, high, entry, side, approach }));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Zone history could not be read." }, 502);
      }
    }
    if (url.pathname === "/api/market-control" && request.method === "GET") {
      const instrument = (url.searchParams.get("instrument") || "EUR_USD").toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: `Unknown instrument "${instrument}".` }, 400);
      try {
        return json(request, response, await marketControl.snapshot(instrument));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Market control could not be read." }, 502);
      }
    }
    if (url.pathname === "/api/pair-strength" && request.method === "GET") {
      try {
        return json(request, response, await cachedPairStrength());
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Pair strength could not be read." }, 502);
      }
    }
    if (url.pathname === "/api/ny-tradability" && request.method === "GET") {
      // One batched read for the rows on screen (Chart pair picker, Markets).
      const requested = [...new Set(
        (url.searchParams.get("instruments") ?? "")
          .split(",")
          .map((value) => value.trim().toUpperCase())
          .filter((value) => isKnownInstrument(value)),
      )].slice(0, TRADABILITY_MAX_BATCH);
      if (!requested.length) return json(request, response, { error: "Choose supported currency pairs." }, 400);
      try {
        return json(request, response, await nyTradability(requested));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Tradability could not be read." }, 502);
      }
    }
    if (url.pathname === "/api/manual-analysis" && request.method === "POST") {
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      try {
        return json(request, response, { proposal: await createManualTradeProposal(instrument) });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Manual analysis could not run." }, 502);
      }
    }
    // The swing plan's checklist tags (trend / news / level / style), scored.
    if (url.pathname === "/api/review/plan" && request.method === "GET") {
      return json(request, response, await planReview(user.id));
    }
    if (url.pathname === "/api/analyze/explain" && request.method === "POST") {
      // Prose about an Analyze V2 result the app already calculated. It never
      // changes the decision or the numbers; on any failure the app shows the
      // analysis without it.
      const payload = await body(request);
      const facts = parseExplanationFacts(payload?.facts);
      if (!facts) return json(request, response, { error: "Send the analysis facts to explain." }, 400);
      try {
        return json(request, response, await explainAnalysis(facts));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "The explanation could not be written." }, 502);
      }
    }
    if (url.pathname === "/api/planned-setups" && request.method === "POST") {
      // Arm backend monitoring of a range-reversion plan. Never places an order.
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      const timeframe = typeof payload?.timeframe === "string" ? payload.timeframe : "M15";
      try {
        const created = await createPlannedSetup(user.id, instrument, timeframe, payload?.plan);
        return json(request, response, { plannedSetup: created }, 201);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not arm monitoring." }, 400);
      }
    }
    if (url.pathname === "/api/planned-setups" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      try {
        // Poll-driven evaluation: reading also advances the monitor.
        return json(request, response, await evaluatePlannedSetup(user.id, instrument));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Monitoring could not run." }, 502);
      }
    }
    if (url.pathname === "/api/trade-plans" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (instrument && !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      return tradePlanResponse(request, response, async () => ({ plans: await listTradePlans(user.id, url.searchParams.get("filter") ?? "all", instrument) }));
    }
    if (url.pathname === "/api/trade-plans/generate" && request.method === "POST") {
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      // Levels, sizes and confirmations are computed here; nothing else is read from the client.
      return tradePlanResponse(request, response, () => generateAndStoreTradePlans(user.id, instrument));
    }
    if (url.pathname === "/api/intelligence/usage" && request.method === "GET") {
      return tradePlanResponse(request, response, () => researchUsage());
    }
    const intelligenceMatch = url.pathname.match(/^\/api\/intelligence\/([A-Z]{3}_[A-Z]{3})(\/refresh)?$/i);
    if (intelligenceMatch && !intelligenceMatch[2] && request.method === "GET") {
      const instrument = intelligenceMatch[1]!.toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      // Cached research only; never calls OpenAI.
      return tradePlanResponse(request, response, () => latestResearch(instrument));
    }
    if (intelligenceMatch?.[2] && request.method === "POST") {
      const instrument = intelligenceMatch[1]!.toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      const payload = await body(request);
      // Analyze: reuses fresh research or a running job; otherwise starts one background job within budget. Returns at once.
      return tradePlanResponse(request, response, () => requestResearch(user.id, instrument, { force: payload?.force === true }));
    }
    if (url.pathname === "/api/research-jobs" && request.method === "GET") {
      return tradePlanResponse(request, response, async () => ({ jobs: await researchJobsForUser(user.id) }));
    }
    const researchJobMatch = url.pathname.match(/^\/api\/research-jobs\/([0-9a-f-]{36})(\/cancel|\/dismiss)?$/i);
    if (researchJobMatch && !researchJobMatch[2] && request.method === "GET") {
      const jobId = researchJobMatch[1]!;
      return tradePlanResponse(request, response, async () => {
        const job = await researchJobForUser(user.id, jobId);
        if (!job) throw new TradePlanError("Research job not found.", 404);
        return { job };
      });
    }
    if (researchJobMatch?.[2] && request.method === "POST") {
      const jobId = researchJobMatch[1]!;
      // Cancel stops a running job; dismiss removes a finished one from your Plans card.
      return tradePlanResponse(request, response, () => (researchJobMatch[2] === "/dismiss" ? dismissResearchJob(user.id, jobId) : cancelResearchJob(user.id, jobId)));
    }
    if (url.pathname === "/api/trade-plans/auto-trade" && request.method === "GET") {
      return tradePlanResponse(request, response, () => autoTradeSettings(user.id));
    }
    if (url.pathname === "/api/trade-plans/auto-trade" && request.method === "PUT") {
      const payload = await body(request);
      return tradePlanResponse(request, response, () => saveAutoTradeSettings(user.id, (payload ?? {}) as Record<string, unknown>));
    }
    if (url.pathname === "/api/trade-plans/accept" && request.method === "POST") {
      // One Accept for an Analyze run: every plan at the version the user saw, all or nothing.
      const payload = await body(request);
      const analysisId = typeof payload?.analysisId === "string" ? payload.analysisId : "";
      if (!/^[0-9a-f-]{36}$/i.test(analysisId)) return json(request, response, { error: "Missing analysis." }, 400);
      const versions = payload?.versions && typeof payload.versions === "object" ? payload.versions as Record<string, number> : {};
      return tradePlanResponse(request, response, () => approveAnalysis(user.id, analysisId, { mode: payload?.mode as "NOTIFY" | "AUTO", versions }));
    }
    const tradePlanMatch = url.pathname.match(/^\/api\/trade-plans\/([0-9a-f-]{36})(?:\/(approve|reject|cancel|pause|resume|edit))?$/i);
    if (tradePlanMatch && !tradePlanMatch[2] && request.method === "GET") {
      return tradePlanResponse(request, response, () => getTradePlan(user.id, tradePlanMatch[1]!));
    }
    const tradePlanProgressMatch = url.pathname.match(/^\/api\/trade-plans\/([0-9a-f-]{36})\/progress$/i);
    if (tradePlanProgressMatch && request.method === "GET") {
      // Live, read-only confirmation read; the monitor is what stores progress and moves status.
      return tradePlanResponse(request, response, () => confirmationProgress(user.id, tradePlanProgressMatch[1]!));
    }
    if (tradePlanMatch?.[2] && request.method === "POST") {
      const planId = tradePlanMatch[1]!;
      const payload = await body(request);
      const reason = typeof payload?.reason === "string" ? payload.reason.slice(0, 500) : undefined;
      return tradePlanResponse(request, response, () => {
        switch (tradePlanMatch[2]!.toLowerCase()) {
          case "approve": return approveTradePlan(user.id, planId, { planVersion: Number(payload?.planVersion), mode: payload?.mode as "NOTIFY" | "AUTO" });
          case "reject": return rejectTradePlan(user.id, planId, reason);
          case "cancel": return cancelTradePlan(user.id, planId, reason);
          case "pause": return pauseTradePlan(user.id, planId);
          case "edit": return editTradePlan(user.id, planId, { maxRiskPercent: payload?.maxRiskPercent, expiresAt: payload?.expiresAt, reason: payload?.reason });
          default: return resumeTradePlan(user.id, planId);
        }
      });
    }
    if (url.pathname === "/api/automate" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      return json(request, response, await pullbackAutomationForUser(user.id, instrument));
    }
    if (url.pathname === "/api/automate" && request.method === "PUT") {
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (typeof payload?.enabled !== "boolean" || (payload.mode !== "alert" && payload.mode !== "auto")) {
        return json(request, response, { error: "Choose on/off and alert or auto." }, 400);
      }
      await setPullbackAutomation(user.id, instrument, { enabled: payload.enabled, mode: payload.mode });
      return json(request, response, await pullbackAutomationForUser(user.id, instrument));
    }
    const automateSignalMatch = url.pathname.match(/^\/api\/automate\/signals\/([0-9a-f-]{36})\/(accept|reject)$/i);
    if (automateSignalMatch && request.method === "POST") {
      try {
        if (automateSignalMatch[2] === "reject") {
          await rejectPullbackSignal(user.id, automateSignalMatch[1]!);
          return json(request, response, { ok: true });
        }
        if (!getForexSessionStatus(new Date()).marketOpen) return json(request, response, { error: "Market is closed." }, 409);
        return json(request, response, await acceptPullbackSignal(user.id, automateSignalMatch[1]!, executableTick), 201);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not act on the signal." }, 409);
      }
    }
    if (url.pathname === "/api/trade-monitor" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      try {
        // Read-only structural monitoring: it never modifies or closes a trade.
        return json(request, response, await runTradeMonitor(user.id, instrument));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Trade monitoring could not run." }, 502);
      }
    }
    if (url.pathname === "/api/pending-entries" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (instrument && !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      const scope = url.searchParams.get("scope");
      if (scope && scope !== "active" && scope !== "all") return json(request, response, { error: "Choose active or all entries." }, 400);
      return json(request, response, { entries: await pendingManualEntriesForUser(user.id, instrument, scope === "active" ? "active" : "all") });
    }
    if (url.pathname === "/api/pending-entries" && request.method === "POST") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (!getForexSessionStatus(new Date()).marketOpen) {
        return json(request, response, { error: "Market is closed. New entries will be available when forex reopens." }, 409);
      }
      const tick = await executableTick(instrument);
      if (!tick) return json(request, response, { error: "A fresh market quote is not available yet." }, 409);
      try {
        const entry = await createPendingManualEntry(user.id, { ...payload, instrument }, tick);
        // OANDA turned the order down: the row stays FAILED for the record, but
        // the ticket must hear it as an error, not "created", or the trade just
        // never appears.
        if (entry.status === "FAILED") {
          return json(request, response, { error: entry.failureReason ?? "OANDA rejected the order.", entry }, 422);
        }
        await queueNotification({
          userId: user.id,
          kind: "trade_update",
          title: `${instrument.replace("_", "/")} entry accepted`,
          message: "Your pending entry is now being monitored.",
          instrument,
          paperTradeId: null,
          dedupeKey: `manual-entry:${entry.id}:accepted`,
        }).catch((error) => console.error(`[pending-entry] acceptance notification failed for ${entry.id}`, error));
        // Ticket actions work on every instance; only a monitoring instance
        // evaluates entries, so dev never fires one alongside production.
        if (pendingEntryMonitoringEnabled) void evaluatePendingManualEntries(tick).catch((error) => console.error("[pending-entry] initial evaluation failed", error));
        return json(request, response, { entry }, 201);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not create the pending entry." }, 400);
      }
    }
    if (["/api/pending-entries/oco", "/api/pending-entries/oco/preview"].includes(url.pathname) && request.method === "POST") {
      if (!newsStraddleRuntime?.status().enabled) return json(request, response, { error: "Practice OCO monitoring is unavailable on this server." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (!getForexSessionStatus(new Date()).marketOpen) return json(request, response, { error: "The market is closed." }, 409);
      if (url.pathname.endsWith("/preview")) {
        try { return json(request, response, publicRun(await previewManualOco(user.id, { ...payload, instrument }))); }
        catch (error) { return json(request, response, { error: error instanceof Error ? error.message : "OCO preview unavailable." }, 409); }
      }
      try { const result = await armManualOco(user.id, { ...payload, instrument }); return json(request, response, { run: publicRun(result.run), entries: result.entries }, 201); }
      catch (error) { return json(request, response, { error: error instanceof Error ? error.message : "OCO could not start." }, 409); }
    }
    // New News mode arms version-3 broker STOP/OCO settings. Version-2 runs
    // already in flight continue through their preserved monitor below.
    if (url.pathname === "/api/pending-entries/news/preview" && request.method === "POST") {
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      try { return json(request, response, (await previewNewsV3(user.id, { ...payload, instrument })).preview); }
      catch (error) { return json(request, response, { error: error instanceof Error ? error.message : "News preview unavailable." }, 409); }
    }
    if (url.pathname === "/api/news-straddles/runtime" && request.method === "GET") {
      const unavailableReason = !config.isConfigured ? "Connect an OANDA practice account to start news monitoring."
        : config.environment !== "practice" ? "News trading requires an OANDA practice account."
        : process.env.NEWS_STRADDLE_V3_ENABLED === "false" ? "News trading is disabled on this server."
        : !schedulersEnabled ? "News and OCO orders run only on the live server; schedulers are off here."
        : !newsStraddleRuntime ? "The news scheduler has not started on this server." : null;
      try { return json(request, response, { enabled: false, ready: false, unavailableReason, ...await newsRuntimeStatus(newsAccountKey()), ...newsStraddleRuntime?.status() }); }
      catch { return json(request, response, { enabled: false, ready: false, error: "News Straddle migration is not available yet." }, 503); }
    }
    if (url.pathname === "/api/news-straddles/reset-pause" && request.method === "POST") {
      try { return json(request, response, await resetNewsHalt(user.id)); }
      catch (error) { return json(request, response, { error: error instanceof Error ? error.message : "Pause cannot be reset yet." }, 409); }
    }
    const newsRunMatch = url.pathname.match(/^\/api\/news-straddles\/([0-9a-f-]{36})$/i);
    if (newsRunMatch && request.method === "GET") {
      const run = await readUserNewsRun(newsRunMatch[1]!, user.id);
      return run ? json(request, response, publicRun(run)) : json(request, response, { error: "News setup not found." }, 404);
    }
    if (newsRunMatch && request.method === "DELETE") {
      try { return json(request, response, { entries: await cancelNewsV3(user.id, newsRunMatch[1]!) }); }
      catch (error) { return json(request, response, { error: error instanceof Error ? error.message : "Cancellation could not be requested." }, 409); }
    }
    if (url.pathname === "/api/pending-entries/news" && request.method === "POST") {
      if (!newsStraddleRuntime?.status().enabled) return json(request, response, { error: "The practice news scheduler is unavailable on this API instance." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (!getForexSessionStatus(new Date()).marketOpen) {
        return json(request, response, { error: "Market is closed. A news setup can be armed when forex reopens." }, 409);
      }
      const tick = await executableTick(instrument);
      if (!tick) return json(request, response, { error: "A fresh market quote is not available yet." }, 409);
      try {
        const result = await armNewsV3(user.id, { ...payload, instrument });
        return json(request, response, { ...result, run: publicRun(result.run) }, 201);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not arm the news setup." }, 400);
      }
    }
    // The ticket's size preview: exactly what an order would be sized to.
    if (url.pathname === "/api/pending-entries/size" && request.method === "GET") {
      const instrument = (url.searchParams.get("instrument") ?? "").toUpperCase();
      const entry = Number(url.searchParams.get("entry"));
      const stopParam = url.searchParams.get("stop");
      const direction = url.searchParams.get("direction");
      // No stop: size the way the order will be, off the H1 ATR stand-in for the
      // given side, and say how far that stand-in is so the ticket can show it.
      const noStop = stopParam === null && (direction === "long" || direction === "short");
      const typedStop = Number(stopParam);
      if (!isKnownInstrument(instrument) || !(entry > 0) || (!noStop && (!(typedStop > 0) || entry === typedStop))) {
        return json(request, response, { error: "Choose a pair, an entry and a stop." }, 400);
      }
      try {
        // The ticket's lots or % of account; without either, the Settings risk %.
        const lots = url.searchParams.get("lots"), percent = url.searchParams.get("percent");
        const choice = parseSizeChoice(lots !== null ? { mode: "lots", lots } : percent !== null ? { mode: "percent", percent } : null);
        const stop = noStop ? (await calculateManualTradeRisk(instrument, direction, entry)).stop : typedStop;
        const sized = await manualPositionSize(user.id, instrument, entry, stop, choice);
        // Best effort: a margin lookup that fails just leaves the warning off.
        const margin = await estimateOrderMargin(instrument, sized.units, entry).catch(() => null);
        return json(request, response, { ...sized, ...(margin ?? {}), sizingStop: stop, sizingPips: Math.abs(entry - stop) / pipSizeFor(instrument), sizingFromRange: noStop });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not size the trade." }, 409);
      }
    }
    const pendingEntryMatch = url.pathname.match(/^\/api\/pending-entries\/([0-9a-f-]{36})$/i);
    if (pendingEntryMatch && request.method === "PATCH") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      if (!getForexSessionStatus(new Date()).marketOpen) {
        return json(request, response, { error: "Market is closed. New entries will be available when forex reopens." }, 409);
      }
      const tick = await executableTick(instrument);
      if (!tick) return json(request, response, { error: "A fresh market quote is not available yet." }, 409);
      try {
        const entry = await editPendingManualEntry(user.id, pendingEntryMatch[1]!, payload ?? {}, tick);
        if (pendingEntryMonitoringEnabled) void evaluatePendingManualEntries(tick).catch((error) => console.error("[pending-entry] edited-entry evaluation failed", error));
        return json(request, response, { entry });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not edit the pending entry." }, 409);
      }
    }
    if (pendingEntryMatch && request.method === "DELETE") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      try {
        return json(request, response, { entry: await cancelPendingManualEntry(user.id, pendingEntryMatch[1]!) });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not cancel the pending entry." }, 409);
      }
    }
    const pendingEntryLevelsMatch = url.pathname.match(/^\/api\/pending-entries\/([0-9a-f-]{36})\/levels$/i);
    if (pendingEntryLevelsMatch && request.method === "PATCH") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      if (!isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      try {
        // A waiting order's levels are checked against its entry, not the market.
        if (payload?.pending === true) {
          return json(request, response, { entry: await updatePendingEntryLevels(user.id, pendingEntryLevelsMatch[1]!, payload) });
        }
        const tick = await executableTick(instrument);
        if (!tick) return json(request, response, { error: "A fresh market quote is not available yet." }, 409);
        return json(request, response, { entry: await updateActiveManualTradeLevels(user.id, pendingEntryLevelsMatch[1]!, payload ?? {}, tick) });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not update the stop and target." }, 409);
      }
    }
    const closeConditionsMatch = url.pathname.match(/^\/api\/pending-entries\/([0-9a-f-]{36})\/close-conditions$/i);
    if (closeConditionsMatch && (request.method === "GET" || request.method === "PATCH")) {
      try {
        const result = request.method === "GET"
          ? await cashCloseSettings(user.id, closeConditionsMatch[1]!)
          : await updateCashCloseSettings(user.id, closeConditionsMatch[1]!, await body(request) ?? {});
        return json(request, response, result);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Close conditions could not be updated." }, 409);
      }
    }
    // Close the confirmed open manual trades through the same path (and
    // per-trade lock) as Close trade, so each is confirmed at OANDA. A failure
    // on one trade is reported and does not stop the rest.
    if (url.pathname === "/api/pending-entries/close-all" && request.method === "POST") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      const tradeIds = (await body(request))?.tradeIds;
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!Array.isArray(tradeIds) || tradeIds.length === 0 || !tradeIds.every((id) => typeof id === "string" && uuid.test(id))) {
        return json(request, response, { error: "Select the open trades to close." }, 400);
      }
      const open = await query<{ id: string; instrument: string }>(
        `SELECT entry.id, entry.instrument FROM pending_manual_entries entry
           JOIN paper_trades trade ON trade.id = entry.paper_trade_id
          WHERE entry.user_id=$1 AND entry.status='TRIGGERED' AND trade.status='open'
            AND trade.id=ANY($2::uuid[])
          ORDER BY trade.opened_at`,
        [user.id, tradeIds],
      );
      const failed: Array<{ id: string; instrument: string; error: string }> = [];
      let closed = 0;
      for (const row of open.rows) {
        try {
          await withManualTradeLock(row.id, () => closeActiveManualTrade(user.id, row.id, latestPrices.get(row.instrument) ?? null));
          closed += 1;
        } catch (error) {
          failed.push({ id: row.id, instrument: row.instrument, error: error instanceof Error ? error.message : "Could not close the trade." });
        }
      }
      return json(request, response, { closed, failed }, failed.length && !closed ? 409 : 200);
    }
    const pendingEntryCloseMatch = url.pathname.match(/^\/api\/pending-entries\/([0-9a-f-]{36})\/close$/i);
    if (pendingEntryCloseMatch && request.method === "POST") {
      if (!config.isConfigured) return json(request, response, { error: "Connect an OANDA practice account to trade." }, 503);
      const payload = await body(request);
      const instrument = typeof payload?.instrument === "string" ? payload.instrument.toUpperCase() : "";
      const tick = instrument && isKnownInstrument(instrument) ? latestPrices.get(instrument) ?? null : null;
      try {
        return json(request, response, await withManualTradeLock(pendingEntryCloseMatch[1]!, () => closeActiveManualTrade(user.id, pendingEntryCloseMatch[1]!, tick)));
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not close the trade." }, 409);
      }
    }
    if (url.pathname === "/api/notifications" && request.method === "GET") {
      return json(request, response, await notificationsForUser(user.id, url.searchParams.get("after")));
    }
    if (url.pathname === "/api/notifications/read" && request.method === "PATCH") {
      const payload = await body(request);
      const ids = Array.isArray(payload?.ids) ? payload.ids.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50) : undefined;
      await markNotificationsRead(user.id, ids);
      return json(request, response, { ok: true });
    }
    if (url.pathname === "/api/push/vapid-key" && request.method === "GET") {
      const publicKey = pushPublicKey();
      return publicKey ? json(request, response, { publicKey }) : json(request, response, { error: "Push notifications are not configured on the server." }, 503);
    }
    if (url.pathname === "/api/push/status" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.endpoint !== "string" || payload.endpoint.length > 4096) return json(request, response, { error: "A valid subscription endpoint is required." }, 400);
      const saved = await query("SELECT 1 FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2", [user.id, payload.endpoint]);
      return json(request, response, { registered: Boolean(saved.rowCount) });
    }
    if (url.pathname === "/api/push/subscribe" && request.method === "POST") {
      const payload = await body(request);
      const subscription = payload?.subscription;
      if (!subscription || typeof subscription !== "object" || Array.isArray(subscription)) return json(request, response, { error: "A push subscription is required." }, 400);
      const value = subscription as Record<string, unknown>;
      const keys = value.keys as Record<string, unknown> | undefined;
      if (typeof value.endpoint !== "string" || !keys || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return json(request, response, { error: "The push subscription is invalid." }, 400);
      await savePushSubscription(user.id, { endpoint: value.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
      return json(request, response, { ok: true });
    }
    if (url.pathname === "/api/push/subscribe" && request.method === "DELETE") {
      const payload = await body(request);
      if (typeof payload?.endpoint !== "string") return json(request, response, { error: "The subscription endpoint is required." }, 400);
      await removePushSubscription(user.id, payload.endpoint);
      return json(request, response, { ok: true });
    }
    if (url.pathname === "/api/practice-execution" && request.method === "GET") {
      return json(request, response, await practiceExecutionOverview(user.id));
    }
    if (url.pathname === "/api/practice-execution" && request.method === "PATCH") {
      const payload = await body(request);
      if (typeof payload?.enabled !== "boolean") return json(request, response, { error: "Choose whether practice auto-trading is enabled." }, 400);
      return json(request, response, { policy: await setPracticeExecutionEnabled(user.id, payload.enabled) });
    }
    if (url.pathname === "/api/strategy/setup" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !MAJOR_INSTRUMENTS.includes(instrument as (typeof MAJOR_INSTRUMENTS)[number])) return json(request, response, { error: "Choose a monitored currency pair." }, 400);
      const snapshot = await getStrategySnapshot();
      const setup = snapshot.strategy.setups.find((item) => item.instrument === instrument);
      return setup ? json(request, response, { setup }) : json(request, response, { error: "Strategy setup unavailable." }, 503);
    }
    if (url.pathname === "/api/paper-cycle" && request.method === "GET") {
      return json(request, response, await paperCycleOverview());
    }
    if (url.pathname === "/api/paper-cycle/chart-focus" && request.method === "GET") {
      // Choosing the first chart pair must not calculate lifetime performance.
      const result = await query(`SELECT id,instrument,status,closed_at AS "closedAt"
        FROM paper_strategy_trades WHERE status='open' AND closed_at IS NULL
        ORDER BY opened_at DESC LIMIT 1`);
      return json(request, response, { trade: result.rows[0] ?? null });
    }
    if (url.pathname === "/api/paper-cycle/open-trades" && request.method === "GET") {
      return json(request, response, { trades: await paperCycleOpenTrades() });
    }
    if (url.pathname === "/api/multistrategy/watchlist" && request.method === "GET") {
      return json(request, response, { instruments: await multiStrategyWatchlist() });
    }
    if (url.pathname === "/api/multistrategy/experiment" && request.method === "GET") {
      return json(request, response, await multiStrategyOverview());
    }
    if (url.pathname === "/api/paper-risk" && request.method === "GET") {
      return json(request, response, { exposure: await paperRiskExposure(user.id), policy: await paperRiskPolicy(user.id) });
    }
    if (url.pathname === "/api/paper-risk/settings" && request.method === "PATCH") {
      const payload = await body(request);
      try {
        const configuration = parsePaperRiskConfiguration(payload?.configuration);
        if (typeof payload?.collectionPaused !== "boolean") return json(request, response, { error: "Choose whether new paper entries are paused." }, 400);
        return json(request, response, { policy: await updatePaperRiskPolicy(user.id, configuration, payload.collectionPaused) });
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Risk settings are invalid." }, 400);
      }
    }
    if (url.pathname === "/api/paper-cycle/trades" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported currency pair." }, 400);
      const requestedTrade = url.searchParams.get("trade");
      const includeTradeId = requestedTrade && /^[0-9a-f-]{36}$/i.test(requestedTrade) ? requestedTrade : null;
      return json(request, response, { trades: await paperTradesForInstrument(user.id, instrument, 40, includeTradeId) });
    }
    if (url.pathname === "/api/paper-cycle/trades/review" && request.method === "PATCH") {
      const payload = await body(request);
      if (typeof payload?.tradeId !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.tradeId)) return json(request, response, { error: "Choose a valid paper trade." }, 400);
      const review = payload.review && typeof payload.review === "object" && !Array.isArray(payload.review) ? payload.review as Record<string, unknown> : {};
      const saved = await reviewPaperTrade(user.id, payload.tradeId, review);
      return saved ? json(request, response, { trade: saved }) : json(request, response, { error: "Paper trade not found." }, 404);
    }
    if (url.pathname === "/api/paper-cycle/batches/decision" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.batchId !== "string" || !/^[0-9a-f-]{36}$/i.test(payload.batchId) || !["approved", "rejected"].includes(String(payload.decision))) return json(request, response, { error: "Choose a completed batch and a valid decision." }, 400);
      const saved = await decidePaperBatch(payload.batchId, payload.decision as "approved" | "rejected", typeof payload.note === "string" ? payload.note.trim() : "");
      return saved ? json(request, response, { batch: saved }) : json(request, response, { error: "The batch recommendation is unavailable or already decided." }, 409);
    }
    if (url.pathname === "/api/journal/trades" && request.method === "GET") {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const filterParam = url.searchParams.get("filter");
      const filter =
        filterParam === "wins" || filterParam === "losses" || filterParam === "active"
          ? filterParam
          : "all";
      const brokerSync = url.searchParams.get("sync") === "background" ? requestPracticeHistorySync(user.id) : undefined;
      if (!brokerSync) await syncPracticeBrokerHistory(user.id);
      // The stats card is filter- and page-independent, so it only rides the
      // first page and is computed over the whole journal.
      const [trades, summary, pendingEntries] = await Promise.all([
        journalTradeLog(user.id, { limit, offset, filter }),
        offset === 0 ? journalTradeSummary(user.id) : Promise.resolve(undefined),
        offset === 0 && url.searchParams.get("includePending") === "1" ? pendingManualEntriesForUser(user.id, undefined, "active") : Promise.resolve(undefined),
      ]);
      return json(request, response, { trades, hasMore: trades.length === limit, summary, ...(pendingEntries ? { pendingEntries, checkedAt: new Date().toISOString() } : {}), ...(brokerSync ? { brokerSync } : {}) });
    }
    // Binary Prediction system. Read-only from the API: predictions are created
    // and resolved by the durable server-side loop below, never by a request.
    if (url.pathname === "/api/binary/predictions" && request.method === "GET") {
      return json(request, response, { predictions: await recentBinaryPredictions(Number(url.searchParams.get("limit")) || 8) });
    }
    if (url.pathname === "/api/binary/watchlist" && request.method === "GET") {
      return json(request, response, { watchlist: await binaryWatchlistSnapshot() });
    }
    if (url.pathname === "/api/binary/journal" && request.method === "GET") {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const f = url.searchParams.get("filter");
      const filter = f === "won" || f === "lost" || f === "tie" || f === "active" ? f : "all";
      // Which strategy's rows to return. Defaults to "all", which spans the
      // baseline and Pattern V1 but never merges their statistics.
      const s = url.searchParams.get("strategy");
      const strategy = s === "baseline" || s === "pattern-v1" ? s : "all";
      const predictions = await binaryJournal(user.id, { limit, offset, filter, strategy });
      return json(request, response, { predictions, hasMore: predictions.length === limit });
    }
    if (url.pathname === "/api/binary/stats" && request.method === "GET") {
      return json(request, response, await binaryPerformance(user.id));
    }
    if (url.pathname === "/api/binary/adaptive/stats" && request.method === "GET") {
      return json(request, response, await binaryAdaptiveStats());
    }
    if (url.pathname === "/api/binary/adaptive/selector" && request.method === "GET") {
      return json(request, response, await binaryAdaptiveSelectorStatus());
    }
    if (url.pathname === "/api/binary/prediction" && request.method === "GET") {
      const id = url.searchParams.get("id");
      if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return json(request, response, { error: "Choose a valid prediction." }, 400);
      const prediction = await binaryPredictionDetail(user.id, id);
      return prediction ? json(request, response, { prediction }) : json(request, response, { error: "Prediction not found." }, 404);
    }
    if (url.pathname === "/api/journal/import" && request.method === "POST") {
      const payload = await body(request); const trades = Array.isArray(payload?.trades) ? payload.trades : [];
      for (const trade of trades) {
        if (!trade || typeof trade !== "object") continue;
        const value = trade as Record<string, unknown>;
        if (typeof value.id !== "string" || typeof value.pair !== "string" || !["long", "short"].includes(String(value.direction))) continue;
        await query("INSERT INTO paper_trades (user_id,legacy_id,origin,pair,direction,status,result,opened_at,closed_at,entry,stop,target,exit,result_r,reason,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(user_id,legacy_id) DO NOTHING", [user.id, value.id, value.origin === "demo" ? "demo" : "manual", value.pair, value.direction, value.status === "closed" ? "closed" : "open", value.result || "open", value.openedAt || new Date().toISOString(), value.closedAt || null, value.entry, value.stop, value.target, value.exit || null, value.resultR ?? null, String(value.reason || ""), String(value.notes || "")]);
      }
      return json(request, response, { ok: true });
    }
    if (url.pathname === "/api/journal/trades" && request.method === "POST") {
      const value = await body(request);
      if (!value || typeof value.pair !== "string" || !["long", "short"].includes(String(value.direction))) return json(request, response, { error: "Invalid trade." }, 400);
      const fields = [value.origin === "demo" ? "demo" : "manual", value.pair, value.direction, value.status === "closed" ? "closed" : "open", value.result || "open", value.openedAt || new Date().toISOString(), value.closedAt || null, value.entry, value.stop, value.target, value.exit || null, value.resultR ?? null, String(value.reason || ""), String(value.notes || "")];
      const created = await query("INSERT INTO paper_trades (user_id,origin,pair,direction,status,result,opened_at,closed_at,entry,stop,target,exit,result_r,reason,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id", [user.id, ...fields]);
      return json(request, response, { id: created.rows[0]?.id }, 201);
    }
    // Research-only status for the frozen Momentum SHORT inversion forward test.
    // Read-only; exposes no control that could change trading behaviour.
    // Read-only Pattern V1 forward status. Reports ONLY predictions this engine
    // has produced since activation; the historical TRAIN+DEV and SEALED
    // HOLDOUT figures are research results and are deliberately absent.
    if (url.pathname === "/api/research/pattern-v1-forward" && request.method === "GET") {
      return json(request, response, {
        status: await patternV1Status(user.id),
        disagreement: await patternV1Disagreement(user.id),
      });
    }
    if (url.pathname === "/api/research/momentum-short-inversion" && request.method === "GET") {
      return json(request, response, await momentumShortInversionStatus());
    }
    if (url.pathname === "/api/research/summary" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      return json(request, response, { summary: await researchSummary(instrument) });
    }
    if (url.pathname === "/api/research/forward" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument) return json(request, response, { error: "Choose a currency pair." }, 400);
      return json(request, response, { summary: await forwardResearchSummary(instrument) });
    }
    if (url.pathname === "/api/research/diagnostics" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      return json(request, response, { diagnostics: await researchDiagnostics(instrument) });
    }
    if (url.pathname === "/api/research/experiments" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      return json(request, response, { experiment: await latestResearchExperiment(user.id, instrument) });
    }
    if (url.pathname === "/api/research/experiments/diagnostics" && request.method === "GET") {
      const experimentId = url.searchParams.get("experimentId");
      if (!experimentId || !/^[0-9a-f-]{36}$/i.test(experimentId)) return json(request, response, { error: "Choose a valid research experiment." }, 400);
      const diagnostics = await researchExperimentDiagnostics(user.id, experimentId);
      return diagnostics ? json(request, response, { diagnostics }) : json(request, response, { error: "Research experiment not found." }, 404);
    }
    if (url.pathname === "/api/research/experiments" && request.method === "POST") {
      return json(request, response, { error: "Retired strategy experiments are read-only. Run the active day-trading validation instead." }, 410);
    }
    if (url.pathname === "/api/research/experiments/decision" && request.method === "POST") {
      return json(request, response, { error: "Retired strategy experiments are immutable historical evidence." }, 410);
    }
    if (url.pathname === "/api/research/holdouts" && request.method === "GET") {
      const experimentId = url.searchParams.get("experimentId");
      if (!experimentId || !/^[0-9a-f-]{36}$/i.test(experimentId)) return json(request, response, { error: "Choose a valid research experiment." }, 400);
      return json(request, response, await latestResearchHoldout(user.id, experimentId));
    }
    if (url.pathname === "/api/research/holdouts" && request.method === "POST") {
      return json(request, response, { error: "Retired strategy holdouts are immutable historical evidence." }, 410);
    }
    if (url.pathname === "/api/research/walk-forward" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported OANDA currency pair." }, 400);
      return json(request, response, { run: await latestWalkForwardResearch(user.id, instrument) });
    }
    if (url.pathname === "/api/research/walk-forward" && request.method === "POST") {
      return json(request, response, { error: "The retired walk-forward filter search is inactive. Run the fixed day-trading validation instead." }, 410);
    }
    if (url.pathname === "/api/research/day-validation" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      if (!instrument || !isKnownInstrument(instrument)) return json(request, response, { error: "Choose a supported OANDA currency pair." }, 400);
      return json(request, response, { run: await latestDayTradingValidation(user.id, instrument) });
    }
    if (url.pathname === "/api/research/day-validation" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.instrument !== "string") return json(request, response, { error: "Choose a currency pair." }, 400);
      try {
        return json(request, response, { run: await runDayTradingValidation(user.id, payload.instrument) }, 201);
      } catch (error) {
        return json(request, response, { error: error instanceof Error ? error.message : "Could not run day-trading validation." }, 400);
      }
    }
    if (url.pathname === "/api/research/runs" && request.method === "GET") {
      const instrument = url.searchParams.get("instrument")?.toUpperCase();
      return json(request, response, { run: await latestResearchRun(instrument) });
    }
    if (url.pathname === "/api/research/runs" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.instrument !== "string") return json(request, response, { error: "Choose a currency pair." }, 400);
      const months = typeof payload.months === "number" ? payload.months : 12;
      const run = await startStrictHistoricalBackfill(payload.instrument.toUpperCase(), months);
      return json(request, response, { run }, 202);
    }
    if (url.pathname === "/api/research/runs/stop" && request.method === "POST") {
      const payload = await body(request);
      if (typeof payload?.instrument !== "string") return json(request, response, { error: "Choose a currency pair." }, 400);
      const run = await stopResearchRun(payload.instrument.toUpperCase());
      return json(request, response, { run }, run ? 200 : 404);
    }
  }
  if (request.method !== "GET") return json(request, response, { error: "Method not allowed." }, 405);

  switch (url.pathname) {
    case "/api/market-patterns": {
      if (!(await requireOwner(request, response))) return;
      if (!marketPatterns) return json(request, response, { state: "disabled", requested: patternsRequested, reason: "Requires MARKET_PATTERNS_ENABLED=true and OANDA practice credentials." });
      const instrument = (url.searchParams.get("instrument") ?? "EUR_USD").toUpperCase();
      if (!config.instruments.includes(instrument)) return json(request, response, { error: "Choose a subscribed pattern instrument." }, 400);
      return json(request, response, marketPatterns.snapshot(instrument));
    }
    case "/api/market-movement": {
      if (!(await requireOwner(request, response))) return;
      if (!marketMovement) return json(request, response, { state: "disabled", requested: movementRequested, reason: "Requires MARKET_MOVEMENT_ENABLED=true and OANDA practice credentials." });
      const instrument = (url.searchParams.get("instrument") ?? "EUR_USD").toUpperCase();
      if (!config.instruments.includes(instrument)) return json(request, response, { error: "Choose a subscribed movement instrument." }, 400);
      return json(request, response, marketMovement.snapshot(instrument));
    }
    case "/api/market-recording/status": {
      if (!(await requireOwner(request, response))) return;
      return json(request, response, marketRecorder?.status() ?? { state: "disabled", requested: recordingRequested, reason: "Requires MARKET_RECORDING_ENABLED=true, practice credentials, and a subscribed recording pair." });
    }
    case "/health":
      return json(request, response, { ok: true, service: "goldenxperience-api", checkedAt: new Date().toISOString(), backgroundJobs: { schedulersEnabled, binaryCollectionEnabled: schedulersEnabled && binaryCollectionEnabled(), pairTrends: { enabled: stopPairTrendsScanner !== null, ...pairTrendsHealth() } }, observer: marketObserver?.health() ?? { enabled: false } });
    case "/api/oanda/account-snapshot": {
      const owner = await requireOwner(request, response);
      if (!owner) return;
      const result = await sharedAccountSnapshot(owner.id);
      if (!result) return json(request, response, { error: "Account history unavailable; keeping the previous financial snapshot." }, 503);
      return json(request, response, result);
    }
    case "/api/oanda/account-summary": {
      const result = await getAccountSummary();
      if (!verifiedAccountSummary(result)) {
        return json(request, response, { error: ACCOUNT_UNAVAILABLE_MESSAGE, data: null, status: result.status }, 503);
      }
      return json(request, response, result);
    }
    case "/api/oanda/account-history":
      return json(request, response, await cachedAccountBalanceHistory());
    case "/api/oanda/open-positions":
      return json(request, response, await getOpenPositions());
    case "/api/oanda/calendar":
      return json(request, response, await getEconomicCalendar());
    case "/api/news/predictions":
      return json(request, response, await newsPredictionsSnapshot());
    case "/api/oanda/status": {
      const status = await testOandaConnection();
      return json(request, response, { ok: status.state === "connected", status }, status.state === "error" ? 502 : 200);
    }
    case "/api/oanda/test": {
      const status = await testOandaConnection();
      return json(request, response, {
        ok: status.state === "connected",
        mode: status.source === "mock" ? "fallback" : "live",
        message: status.message,
        status,
      }, status.state === "error" ? 502 : 200);
    }
    case "/api/oanda/pricing":
      return json(request, response, await getPricing(parseInstruments(url.searchParams.get("instruments"))));
    case "/api/oanda/candles": {
      const instrument = (url.searchParams.get("instrument") || "EUR_USD").toUpperCase();
      if (!isKnownInstrument(instrument)) return json(request, response, { error: `Unknown instrument "${instrument}".` }, 400);
      const requestedGranularity = (url.searchParams.get("granularity") || "M15").toUpperCase();
      const granularity = GRANULARITIES.has(requestedGranularity) ? requestedGranularity : "M15";
      const requestedCount = Number(url.searchParams.get("count") || 64);
      const count = Number.isFinite(requestedCount) ? Math.min(5_000, Math.max(10, Math.floor(requestedCount))) : 64;
      // price=B: bid candles for the chart; everything else reads the mid.
      const price = url.searchParams.get("price")?.toUpperCase() === "B" ? "B" as const : "M" as const;
      return json(request, response, await cachedCandles(instrument, granularity, count, url.searchParams.get("to") || undefined, price));
    }
    case "/api/strategy":
      return json(request, response, await getStrategySnapshot());
    default:
      return json(request, response, { error: "Not found." }, 404);
  }
}

// Account history needs several OANDA transaction pages but changes only when
// money-moving events settle. Keep a short, shared cache so repeated page
// navigations do not redo that ledger crawl; the live summary remains uncached.
const ACCOUNT_HISTORY_CACHE_MS = 60_000;
type AccountHistoryResult = Awaited<ReturnType<typeof getAccountBalanceHistory>>;
let accountHistoryCache: { expiresAt: number; result: Promise<AccountHistoryResult>; boundary?: string } | null = null;

/**
 * Requests that arrive together (Home's 5 s balance poll, the Trades page's
 * position poll, a second tab) share one OANDA account + pricing read and one
 * risk-excursion write instead of each paying for its own. Reused for 2 s,
 * well under the fastest poll, so the balance stays as live as before.
 */
const ACCOUNT_SNAPSHOT_REUSE_MS = 2_000;
async function buildAccountSnapshot(ownerId: string) {
  const snapshot = await getAccountSnapshot();
  const history = await cachedAccountBalanceHistory(`${snapshot.data.id}:${snapshot.lastTransactionID}`);
  if (history.status.state !== "connected") return null;
  const result = { ...snapshot, history: historyAtSnapshot(history.data, snapshot.lastTransactionID, snapshot.data.balance) };
  snapshotFills(result);
  await attachRiskNetCash(ownerId, result);
  await observeRiskExcursions(ownerId, result.positions, result.checkedAt, result.data.currency, result.data.id).catch(() => undefined);
  return result;
}
const accountSnapshotShares = new Map<string, { expiresAt: number; result: ReturnType<typeof buildAccountSnapshot> }>();
function sharedAccountSnapshot(ownerId: string) {
  const cached = accountSnapshotShares.get(ownerId);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  const result = buildAccountSnapshot(ownerId);
  // Shared while in flight; kept briefly only when it succeeded.
  const entry = { expiresAt: Infinity, result };
  accountSnapshotShares.set(ownerId, entry);
  void result.then((value) => {
    if (accountSnapshotShares.get(ownerId) !== entry) return;
    if (value) entry.expiresAt = Date.now() + ACCOUNT_SNAPSHOT_REUSE_MS;
    else accountSnapshotShares.delete(ownerId);
  }, () => {
    if (accountSnapshotShares.get(ownerId) === entry) accountSnapshotShares.delete(ownerId);
  });
  return result;
}

function cachedAccountBalanceHistory(boundary?: string) {
  const now = Date.now();
  if (accountHistoryCache && accountHistoryCache.expiresAt > now && (!boundary || accountHistoryCache.boundary === boundary)) return accountHistoryCache.result;

  // Bound the whole multi-page crawl, and keep sharing it while it is in
  // flight even if it takes longer than the completed snapshot's cache TTL.
  const result = getAccountBalanceHistory({ signal: AbortSignal.timeout(18_000) });
  const entry = { expiresAt: Infinity, result, boundary };
  accountHistoryCache = entry;
  void result.then((value) => {
    if (accountHistoryCache !== entry) return;
    if (value.status.state !== "connected") accountHistoryCache = null;
    else entry.expiresAt = Date.now() + ACCOUNT_HISTORY_CACHE_MS;
  }, () => {
    if (accountHistoryCache === entry) accountHistoryCache = null;
  });
  return result;
}

// Chart loads ask for the same candles repeatedly (page render, reconnects,
// several open devices). A short cache answers those without another OANDA
// round trip. The latest window expires fast because its last bar is still
// forming; the live stream carries price between refreshes. Older history
// (`to` set) is immutable, so it is kept longer. Concurrent identical requests
// share one upstream call. Failed/fallback responses are never cached.
const CANDLE_CACHE_LATEST_MS = 5_000;
const CANDLE_CACHE_HISTORY_MS = 10 * 60_000;
const CANDLE_CACHE_MAX_ENTRIES = 300;
type CandleResult = Awaited<ReturnType<typeof getCandles>>;
const candleCache = new Map<string, { expiresAt: number; result: Promise<CandleResult>; settled: boolean }>();
// Expiration must release the candle arrays even when a chart is never opened
// again. A size bound alone keeps up to 300 expired history windows alive.
const candleCacheCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of candleCache) {
    if (entry.settled && entry.expiresAt <= now) candleCache.delete(key);
  }
}, 30_000);
candleCacheCleanup.unref();

function cachedCandles(instrument: Parameters<typeof getCandles>[0], granularity: string, count: number, to: string | undefined, price: "M" | "B" = "M") {
  const key = `${CANDLE_ALIGNMENT.version}|${instrument}|${granularity}|${count}|${to ?? ""}|${price}`;
  const now = Date.now();
  const hit = candleCache.get(key);
  if (hit && hit.expiresAt > now) return hit.result.then(value => ({ ...value, data: { ...value.data, provenance: value.data.provenance ? { ...value.data.provenance, cache: "HIT" as const, cacheAgeMs: now - Date.parse(value.data.provenance.receivedAt) } : undefined } }));

  const result = getCandles(instrument, granularity, count, { to, price });
  candleCache.delete(key);
  const entry = { expiresAt: now + (to ? CANDLE_CACHE_HISTORY_MS : CANDLE_CACHE_LATEST_MS), result, settled: false };
  candleCache.set(key, entry);
  result.then(
    (value) => { entry.settled = true; if (value.status.state !== "connected" && candleCache.get(key)?.result === result) candleCache.delete(key); },
    () => { if (candleCache.get(key)?.result === result) candleCache.delete(key); },
  );
  while (candleCache.size > CANDLE_CACHE_MAX_ENTRIES) {
    const oldest = candleCache.keys().next().value;
    if (oldest === undefined) break;
    candleCache.delete(oldest);
  }
  return result;
}

// The pair picker asks for this each time it opens, and the read only moves as
// 15m bars close, so one snapshot is shared for a minute. Pairs whose candles
// fell back to generated data are left out rather than graded on fake prices.
const PAIR_STRENGTH_CACHE_MS = 60_000;
/** Each covers its lookback (50 × 15m; 72 × 1H for the 3-day window) plus ATR warm-up. */
const PAIR_STRENGTH_M15_CANDLES = 120;
const PAIR_STRENGTH_H1_CANDLES = 120;
let pairStrengthCache: { expiresAt: number; result: Promise<PairStrengthSnapshot> } | null = null;

function cachedPairStrength() {
  const now = Date.now();
  if (pairStrengthCache && pairStrengthCache.expiresAt > now) return pairStrengthCache.result;

  // All 28 major pairs feed currency strength and each gets a trend read, so
  // the pair picker can tag (and sort) a searched cross like GBP/AUD too.
  // getCandles is typed for the featured pairs but takes any OANDA instrument.
  const result = Promise.all(
    STRENGTH_PAIRS.map(async (instrument) => {
      const name = instrument as MajorInstrument;
      const [m15, h1] = await Promise.all([
        cachedCandles(name, "M15", PAIR_STRENGTH_M15_CANDLES, undefined),
        cachedCandles(name, "H1", PAIR_STRENGTH_H1_CANDLES, undefined),
      ]);
      const live = m15.status.state === "connected" && h1.status.state === "connected";
      return [instrument, { m15: live ? m15.data.candles : [], h1: live ? h1.data.candles : [] }] as const;
    }),
  ).then((entries) => computePairStrength(Object.fromEntries(entries), new Date().toISOString(), STRENGTH_PAIRS));
  pairStrengthCache = { expiresAt: now + PAIR_STRENGTH_CACHE_MS, result };
  result.catch(() => {
    if (pairStrengthCache?.result === result) pairStrengthCache = null;
  });
  return result;
}

// Market Control: deterministic price-only read (no AI, no news). Shares the
// candle cache above; the service caches confirmed reads until the next M15 close.
const marketControl = new MarketControlService(
  async (instrument, granularity, count) => {
    const result = await cachedCandles(instrument as MajorInstrument, granularity, count, undefined, "M");
    return { candles: result.data.candles, live: result.status.state === "connected" };
  },
  async (instrument) => {
    const pricing = await getPricing([instrument as MajorInstrument]);
    const quote = pricing.status.state === "connected" ? pricing.data.find((q) => q.instrument === instrument) : undefined;
    return quote && quote.ask > quote.bid ? { bid: quote.bid, ask: quote.ask } : null;
  },
);

const zoneHistoryService = new ZoneHistoryService(async (instrument, granularity, count, to) => {
  const result = await cachedCandles(instrument as MajorInstrument, granularity, count, to, "M");
  if (result.status.state !== "connected") throw new Error(result.status.message || "Price history is unavailable.");
  return result.data.candles;
});

const TRADABILITY_MAX_BATCH = 40;

function serialize(message: MarketStreamMessage) {
  return JSON.stringify(message);
}

function send(socket: WebSocket, message: MarketStreamMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(serialize(message));
}

function shouldSend(socket: WebSocket, tick: MarketPriceTick) {
  const requested = subscriptions.get(socket);
  return !requested || requested.size === 0 || requested.has(tick.instrument);
}

// Sockets that follow many pairs at once (Home, Trades, Signals, Watchlist
// valuing open trades) ask for at most one price per pair per `ms`. They were
// the largest share of Railway egress: every tick of every pair, all day.
// The newest skipped tick is held and sent when the window opens, so the last
// price a throttled view shows is never older than `ms`.
type PriceThrottle = { ms: number; lastSent: Map<string, number>; pending: Map<string, MarketPriceTick> };
const priceThrottles = new WeakMap<WebSocket, PriceThrottle>();
const PRICE_THROTTLE_MIN_MS = 250;
const PRICE_THROTTLE_MAX_MS = 10_000;

function sendPrice(socket: WebSocket, tick: MarketPriceTick) {
  const throttle = priceThrottles.get(socket);
  if (!throttle) return send(socket, tick);
  const now = Date.now();
  if (now - (throttle.lastSent.get(tick.instrument) ?? 0) >= throttle.ms) {
    throttle.lastSent.set(tick.instrument, now);
    throttle.pending.delete(tick.instrument);
    send(socket, tick);
  } else {
    throttle.pending.set(tick.instrument, tick);
  }
}

function flushThrottledPrices() {
  const now = Date.now();
  for (const socket of wss.clients) {
    const throttle = priceThrottles.get(socket);
    if (!throttle?.pending.size) continue;
    for (const [instrument, tick] of throttle.pending) {
      if (now - (throttle.lastSent.get(instrument) ?? 0) < throttle.ms) continue;
      throttle.pending.delete(instrument);
      if (!shouldSend(socket, tick)) continue;
      throttle.lastSent.set(instrument, now);
      send(socket, tick);
    }
  }
}

function broadcast(message: MarketStreamMessage) {
  for (const socket of wss.clients) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    if (message.type !== "price") send(socket, message);
    else if (shouldSend(socket, message)) sendPrice(socket, message);
  }
}

function parseThrottleMessage(value: WebSocket.RawData): number | null {
  try {
    const parsed = JSON.parse(value.toString()) as { type?: string; ms?: unknown };
    if (parsed.type !== "throttle" || typeof parsed.ms !== "number" || !Number.isFinite(parsed.ms)) return null;
    return Math.max(0, Math.min(PRICE_THROTTLE_MAX_MS, Math.round(parsed.ms)));
  } catch { return null; }
}

/** Private analysis events use the existing socket, with session checks per batch.
 * Public quote subscriptions never gain access to tenant analysis implicitly. */
async function publishSwingEvent(scope: SwingScope, message: { type: "swing-intelligence"; instrument: string; event: string; at: string; zoneId?: string }) {
  await Promise.all([...wss.clients].map(async socket => {
    const token = swingSocketTokens.get(socket);
    if (!token || socket.readyState !== WebSocket.OPEN || !subscriptions.get(socket)?.has(scope.instrument)) return;
    try {
      const user = await sessionUser(token);
      if (user?.id === scope.userId && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    } catch { /* Rejected/stale sessions and DB outages never expose private events. */ }
  }));
}

function setStatus(state: MarketStreamStatus["state"], source: MarketStreamStatus["source"], message: string) {
  currentStatus = {
    type: "status", state, source, environment: config.environment, message,
    instruments: config.instruments, connectedClients: wss.clients.size, checkedAt: new Date().toISOString(),
  };
  broadcast(currentStatus);
  marketRecorder?.record("connection", { state, source });
  if (marketPatterns) marketPatterns.setConnection(state, source, currentStatus.checkedAt);
  else marketMovement?.setConnection(state, source);
  swingIntelligence.connection(state, source);
}

function parseSubscribeMessage(value: WebSocket.RawData): MajorInstrument[] | null {
  try {
    const parsed = JSON.parse(value.toString()) as { type?: string; instruments?: unknown };
    if (parsed.type !== "subscribe" || !Array.isArray(parsed.instruments)) return null;
    const instruments = parsed.instruments.filter((item): item is MajorInstrument => typeof item === "string" && config.instruments.includes(item as MajorInstrument));
    return instruments.length ? instruments : null;
  } catch { return null; }
}

const server = createServer((request, response) => {
  void handleApi(request, response).catch((error: unknown) => {
    console.error("[api] Unhandled request error", error);
    json(request, response, { error: "Internal server error." }, 500);
  });
});
// permessage-deflate: price frames are ~220 bytes of near-identical JSON, so
// with the shared context they shrink several-fold. threshold 0 because the
// default (1 KB) would skip every tick. A small window and fast level keep the
// per-socket memory and CPU cost low.
const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: {
    threshold: 0,
    zlibDeflateOptions: { level: 1, memLevel: 4 },
    serverMaxWindowBits: 11,
    concurrencyLimit: 4,
  },
});

currentStatus = {
  type: "status", state: config.isConfigured ? "connecting" : "mock", source: config.isConfigured ? "oanda" : "mock",
  environment: config.environment, message: config.isConfigured ? "Starting OANDA pricing stream." : "OANDA credentials missing. Broadcasting mock market ticks.",
  instruments: config.instruments, connectedClients: 0, checkedAt: new Date().toISOString(),
};

server.on("upgrade", (request, socket, head) => {
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) return socket.destroy();
  wss.handleUpgrade(request, socket, head, (websocket) => wss.emit("connection", websocket, request));
});

wss.on("connection", (socket, request) => {
  const token = cookies(request)[cookieName];
  if (token) swingSocketTokens.set(socket, token);
  clientAlive.set(socket, true);
  subscriptions.set(socket, new Set(config.instruments));
  send(socket, currentStatus);
  for (const price of latestPrices.values()) send(socket, price);
  socket.on("pong", () => clientAlive.set(socket, true));
  socket.on("message", (value) => {
    const requested = parseSubscribeMessage(value);
    if (requested) { subscriptions.set(socket, new Set(requested)); return; }
    const throttleMs = parseThrottleMessage(value);
    if (throttleMs === null) return;
    if (throttleMs < PRICE_THROTTLE_MIN_MS) priceThrottles.delete(socket);
    else priceThrottles.set(socket, { ms: throttleMs, lastSent: new Map(), pending: new Map() });
  });
  socket.on("close", () => { subscriptions.delete(socket); });
});

const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (!clientAlive.get(socket)) { socket.terminate(); continue; }
    clientAlive.set(socket, false);
    socket.ping();
  }
  broadcast({ type: "heartbeat", source: currentStatus.source, time: new Date().toISOString() });
}, 10_000);
const throttleFlush = setInterval(flushThrottledPrices, PRICE_THROTTLE_MIN_MS);
throttleFlush.unref();

const pendingEntryChecks = new Set<MajorInstrument>();
const pendingEntryLastCheck = new Map<MajorInstrument, number>();
let pendingEntryMonitoringEnabled = false;
let newsStraddleRuntime: ReturnType<typeof startNewsStraddleRuntime> | null = null;
/**
 * News setups get their own path: every tick, no 250ms throttle, and not
 * queued behind the ordinary entry checks. While one evaluation runs, the
 * newest tick is kept and run straight after, so a tick that enters a zone
 * is never dropped. Ordinary ticks are decided in memory (no database).
 */
const newsBusy = new Set<MajorInstrument>();
const newsNextTick = new Map<MajorInstrument, MarketPriceTick>();
function runNewsStraddles(tick: MarketPriceTick) {
  if (!newsStraddleMayBeArmed(tick.instrument)) return;
  if (newsBusy.has(tick.instrument)) {
    newsNextTick.set(tick.instrument, tick);
    return;
  }
  newsBusy.add(tick.instrument);
  void evaluateNewsStraddles(tick)
    .catch((error) => console.error(`[news-straddle] ${tick.instrument} evaluation failed`, error))
    .finally(() => {
      newsBusy.delete(tick.instrument);
      const next = newsNextTick.get(tick.instrument);
      if (next) {
        newsNextTick.delete(tick.instrument);
        runNewsStraddles(next);
      }
    });
}

function handlePrice(tick: MarketPriceTick) {
  latestPrices.set(tick.instrument, tick);
  newsStraddleRuntime?.onPrice(tick);
  broadcast(tick);
  if (pendingEntryMonitoringEnabled) runNewsStraddles(tick);
  if (!pendingEntryMonitoringEnabled || pendingEntryChecks.has(tick.instrument)) return;
  const now = Date.now();
  if (now - (pendingEntryLastCheck.get(tick.instrument) ?? 0) < 250) return;
  pendingEntryLastCheck.set(tick.instrument, now);
  pendingEntryChecks.add(tick.instrument);
  // Skip the database entirely for pairs with no pending entry or open manual
  // trade — most pairs, most of the time.
  void hasArmedManualWork(tick.instrument)
    .then(async (armed) => {
      if (!armed) return;
      await evaluatePendingManualEntries(tick);
      // Also square any open manual (paper) trade whose stop or target this tick
      // reached — manual trades have no other resolver, so they would otherwise
      // stay open forever.
      await resolveOpenManualTrades(tick);
    })
    .catch((error) => console.error(`[pending-entry] ${tick.instrument} evaluation failed`, error))
    .finally(() => pendingEntryChecks.delete(tick.instrument));
}

if (config.isConfigured) {
  const stream = new OandaPricingStream(config, {
    onIssue: (reason, receivedAt) => {
      swingIntelligence.issue(reason);
      marketRecorder?.record("stream-error", { reason }, receivedAt);
      if (marketPatterns) marketPatterns.breakContinuity("stream_message_error", receivedAt);
      else marketMovement?.breakContinuity("stream_message_error");
    },
    onObservation: (raw, receivedAt) => {
      swingIntelligence.observe(raw, receivedAt);
      if (raw.instrument && recordingInstruments.includes(raw.instrument)) marketRecorder?.quote(raw, receivedAt);
      if (marketPatterns) marketPatterns.observe(raw, receivedAt);
      if (marketObserver && typeof raw.instrument === "string") marketObserver.observe(raw.instrument, receivedAt);
      else marketMovement?.observe(raw, receivedAt);
    },
    onStatus: (status) => setStatus(status.state, status.source, status.message),
    onPrice: handlePrice,
    onHeartbeat: (heartbeat, receivedAt) => {
      swingIntelligence.heartbeat();
      marketRecorder?.record("heartbeat", { brokerTime: heartbeat.time }, receivedAt);
      broadcast(heartbeat);
    },
  });
  pricingStream = stream;
  void stream.start();
} else {
  const instruments = getDefaultMockInstruments();
  let mockSequence = 0;
  setInterval(() => instruments.forEach((instrument) => handlePrice(createMockTick(instrument, ++mockSequence))), 1_000);
}

server.listen(PORT, () => {
  console.log(`[api] HTTP and WebSocket server listening on :${PORT}`);
  void warmJournalCaches();
});

/**
 * The first journal read after a boot pays ~2s of OANDA closed-trade lookups
 * (risk-reporting caches them for the life of the process). Pay it here, in
 * the background, so the first page load does not. Read-only: no broker
 * import, no writes, so it is safe with ENABLE_SCHEDULERS=false too.
 */
async function warmJournalCaches() {
  if (!databaseConfigured() || !config.isConfigured || process.env.JOURNAL_WARMUP_ENABLED === "false") return;
  const startedAt = Date.now();
  try {
    const users = await query<{ id: string }>("SELECT id FROM users");
    for (const user of users.rows) await journalTradeSummary(user.id);
    console.log(`[journal] warmed closed-trade cash for ${users.rowCount} user(s) in ${Date.now() - startedAt}ms`);
  } catch (error) {
    console.warn("[journal] warm-up failed; the first journal read will fill the cache", error instanceof Error ? error.message : error);
  }
}
const stopPairTrendsScanner = databaseConfigured() && config.isConfigured && process.env.PAIR_TRENDS_BACKGROUND_ENABLED !== "false" ? startPairTrendsScanner() : null;
const stopRiskExcursions = databaseConfigured() && config.isConfigured ? startRiskExcursionObserver() : null;
// Explicit analysis-worker opt-in; independent of every order/trading scheduler.
swingIntelligence.start();

let stopDurableResearchWorker: (() => void) | null = null;
let stopAnalyzeResearchWorker: (() => void) | null = null;
let paperCollector: NodeJS.Timeout | null = null;
let fastResolver: NodeJS.Timeout | null = null;
let binaryCollector: NodeJS.Timeout | null = null;
let binaryResolver: NodeJS.Timeout | null = null;
let newsRetagger: NodeJS.Timeout | null = null;
let newsPredictionJournal: NodeJS.Timeout | null = null;
let patternV1Collector: NodeJS.Timeout | null = null;
let breakoutConfidenceV1Collector: NodeJS.Timeout | null = null;
// The background loops below (paper collector, live/fast resolver, research
// worker, binary engine) all WRITE to the database — opening, closing and
// resolving trades. Point a second instance at the same database (e.g. local
// dev against the production proxy) and two schedulers double-process it. Set
// ENABLE_SCHEDULERS=false to run the API read-only: it still serves data, live
// prices and candles, but starts none of the mutating loops. Unset — or any
// value other than "false" — keeps them on, so the deployed server is unchanged.
const schedulersEnabled = process.env.ENABLE_SCHEDULERS !== "false";
const stopCashCloseMonitor = startCashCloseMonitor();
const stopNewsReminders = databaseConfigured() && schedulersEnabled && process.env.NEWS_REMINDERS_ENABLED !== "false" ? startNewsReminders() : null;
const stopMarketHoursAlerts = databaseConfigured() && schedulersEnabled && process.env.MARKET_HOURS_ALERTS_ENABLED !== "false" ? startMarketHoursAlerts() : null;
const morningScanner = databaseConfigured() && schedulersEnabled && process.env.MORNING_SCAN_ENABLED !== "false" ? startMorningScanner() : null;
if (databaseConfigured() && !schedulersEnabled) {
  console.log("[schedulers] ENABLE_SCHEDULERS=false — legacy background trade, research and binary loops are OFF. Swing analysis has its own opt-in worker.");
}
// News mode and manual OCO run only where schedulers are on. The runtime
// elects one leader per OANDA account with a Postgres advisory lock, so a dev
// or read-only API sharing the database could otherwise win that lock and
// become the instance that submits orders and cancels the opposite leg, then
// stop watching when the machine sleeps. Read-only instances still serve the
// runtime status; they just never lead.
if (databaseConfigured() && schedulersEnabled && config.isConfigured && config.environment === "practice") {
  newsStraddleRuntime = startNewsStraddleRuntime(config, instrument => latestPrices.get(instrument as MajorInstrument) ?? null);
}
if (databaseConfigured() && schedulersEnabled) {
  pendingEntryMonitoringEnabled = config.isConfigured;
  if (pendingEntryMonitoringEnabled) {
    void recoverTriggeringManualEntries().catch((error) => console.error("[pending-entry] recovery failed", error));
    // News setups: disarm ended windows, reconcile orders in flight at a restart
    // (by client id, never resent) and run time exits. Every 5s and at startup.
    let newsSweepBusy = false;
    const sweepNews = () => {
      if (newsSweepBusy) return;
      newsSweepBusy = true;
      void sweepNewsStraddles()
        .then((result) => {
          if (Object.values(result).some(Boolean)) console.log(`[news-straddle] sweep ${JSON.stringify(result)}`);
        })
        .catch((error) => console.error("[news-straddle] sweep failed", error))
        .finally(() => { newsSweepBusy = false; });
    };
    sweepNews();
    setInterval(sweepNews, 5_000);
    // Poll OANDA to mirror manual orders back into the app: resting orders that
    // filled become open trades, cancellations close the entry, and closed
    // broker positions square the app trade. Serialised so slow polls never overlap.
    let reconcileBusy = false;
    setInterval(() => {
      if (reconcileBusy) return;
      reconcileBusy = true;
      void reconcileManualOandaOrders()
        .catch((error) => console.error("[pending-entry] OANDA reconciliation failed", error))
        .finally(() => { reconcileBusy = false; });
    }, 8_000);
    // Copy OANDA's opening-fill spread cost onto new fills. Manual fills had
    // no other writer, so their trade cards showed no spread cost.
    let entryCostBusy = false;
    const backfillEntryCosts = () => {
      if (entryCostBusy) return;
      entryCostBusy = true;
      void backfillPracticeEntryCosts()
        .catch((error) => console.error("[entry-costs] OANDA spread-cost backfill failed", error))
        .finally(() => { entryCostBusy = false; });
    };
    backfillEntryCosts();
    setInterval(backfillEntryCosts, 60_000);
  } else {
    console.log("[pending-entry] monitoring disabled because OANDA pricing is not configured");
  }
  // Approved trade plans: confirmation, status, notifications, and Auto trade orders (practice only).
  if (config.isConfigured && process.env.TRADE_PLAN_MONITOR_ENABLED !== "false") startTradePlanMonitor();
  else console.log("[trade-plan-monitor] off (OANDA not configured or TRADE_PLAN_MONITOR_ENABLED=false)");
  // Background research jobs: submit, poll OpenAI, validate, store, rebuild plans, notify. Survives restarts via the database.
  if (databaseConfigured() && process.env.RESEARCH_WORKER_ENABLED !== "false") stopAnalyzeResearchWorker = startResearchWorker();
  // Market research for pairs with accepted plans, only when stale: starts background jobs, budgeted.
  let researchBusy = false;
  setInterval(() => {
    if (researchBusy) return;
    researchBusy = true;
    void refreshDueResearch()
      .then((result) => { if (result.started) console.log(`[research] started ${result.started} background job(s)`); })
      .catch((error) => console.error("[research] scheduled refresh failed", error))
      .finally(() => { researchBusy = false; });
  }, 15 * 60_000);
  let collectionBusy = false;
  // Forex is shut Friday 17:00 ET to Sunday 17:00 ET. The loop keeps ticking so
  // the process stays warm on Railway, but while the market is closed it skips
  // the OANDA fetch and evaluation and just checks the clock. Nothing is held
  // over a weekend — day-trades force-exit at 16:45 ET — so there is nothing to
  // resolve. It resumes on its own the first cycle after the Sunday reopen; the
  // strategy fetches candle history fresh each run, so it is ready immediately.
  let marketWasOpen: boolean | null = null;
  const collect = async () => {
    if (collectionBusy) return;
    const marketOpen = getForexSessionStatus(new Date()).marketOpen;
    if (marketOpen !== marketWasOpen) {
      console.log(marketOpen
        ? "[paper-cycle] forex open — collector active"
        : "[paper-cycle] forex closed for the weekend — collector idle until the Sunday 17:00 ET reopen");
      marketWasOpen = marketOpen;
    }
    if (!marketOpen) return;
    collectionBusy = true;
    // Persist the economic calendar before evaluating. The feed publishes the
    // CURRENT WEEK only and was previously held in a 15-minute memory cache and
    // discarded, so no historical calendar existed to tag past trades against.
    // Writing it on every cycle is what accumulates that history. Research
    // only: it neither gates nor influences the collection that follows, so it
    // is wrapped to make certain a calendar outage cannot stop trading.
    try {
      // The full week, not getEconomicCalendar's snapshot: that one is filtered
      // to UPCOMING events for the pre-trade news gate, so it would never store
      // a release that has already happened — precisely the ones a trade needs
      // to be tagged against.
      const events = await getAllCalendarEvents();
      if (events.length) await ingestCalendarEvents(events);
    } catch (error) {
      console.error("[calendar-ingest] skipped", error);
    }
    if (!PAPER_COLLECTOR_ENABLED) {
      collectionBusy = false;
      return;
    }
    try {
      // The multi-strategy + adaptive engine is the active collector. Set
      // MULTISTRATEGY_ENABLED=false to fall back to the retired-but-preserved
      // liquidity strategy (rollback), which leaves it generating trades again.
      const result = MULTISTRATEGY_ENABLED ? await collectMultiStrategyCycle() : await collectPaperCycle();
      const label = MULTISTRATEGY_ENABLED ? "multi-strategy" : "paper-cycle";
      if ("reason" in result && result.reason) console.warn(`[${label}] collection skipped: ${result.reason}`);
      else if (result.opened || result.resolved) console.log(`[${label}] opened ${result.opened}, resolved ${result.resolved}`);
    } catch (error) {
      console.error("[paper-cycle] collection failed", error);
      const owner = await query<{ id: string }>("SELECT id FROM users WHERE role='owner' ORDER BY created_at LIMIT 1");
      if (owner.rows[0]) {
        await queueNotification({
          userId: owner.rows[0].id,
          kind: "system_issue",
          title: "Paper collector needs attention",
          message: "The paper collector hit a data error.",
          instrument: null,
          paperTradeId: null,
          dedupeKey: `paper_collector_failure:${new Date().toISOString().slice(0, 10)}`,
        }).catch(() => undefined);
      }
    } finally {
      collectionBusy = false;
    }
  };
  if (!PAPER_COLLECTOR_ENABLED) console.log("[paper-cycle] strategy collector OFF (PAPER_COLLECTOR_ENABLED is not true) — calendar ingest only");
  void collect();
  paperCollector = setInterval(() => void collect(), 60_000);

  // Between the 60s scans, catch closes the instant they happen. For a
  // broker-backed trade whose live price nears its target or stop, this asks the
  // broker whether its real order filled; for a paper-only trade, it closes at
  // the level the moment a live tick crosses it. Both book in seconds instead of
  // waiting for the next scan and the M15 candle to complete.
  const liveTick = (instrument: MajorInstrument) => {
    const tick = latestPrices.get(instrument);
    return tick ? { bid: tick.bid, ask: tick.ask } : null;
  };
  let fastResolveBusy = false;
  const fastResolve = async () => {
    if (fastResolveBusy) return;
    fastResolveBusy = true;
    try {
      await expirePendingManualEntries();
      if (!getForexSessionStatus(new Date()).marketOpen) return;
      // Submit any scheduled ("submit after") entries whose time has arrived.
      const activated = await activateDuePendingManualEntries();
      if (activated.submitted) console.log(`[pending-entry] activated ${activated.submitted} scheduled entr${activated.submitted === 1 ? "y" : "ies"}`);
      const brokerClosed = await fastResolveFilledTrades(liveTick);
      if (brokerClosed) console.log(`[paper-cycle] fast broker close booked ${brokerClosed}`);
      const paperClosed = await liveResolvePaperTrades(liveTick);
      if (paperClosed) console.log(`[paper-cycle] live paper close booked ${paperClosed}`);
    } catch (error) {
      console.error("[paper-cycle] fast resolver failed", error);
    } finally {
      fastResolveBusy = false;
    }
  };
  fastResolver = setInterval(() => void fastResolve(), 5_000);
  // Stage 8: background sweep of monitored range plans (PLANNED → READY / cancel).
  // Completed-candle driven, so a 30s cadence is ample and keeps monitoring alive
  // with no UI open. Never places an order.
  let planSweepBusy = false;
  setInterval(() => {
    if (planSweepBusy || !getForexSessionStatus(new Date()).marketOpen) return;
    planSweepBusy = true;
    void evaluateActivePlannedSetups()
      .catch((error) => console.error("[planned-setup] sweep failed", error))
      .finally(() => { planSweepBusy = false; });
  }, 30_000);
  // Automate: watch enabled pairs' pullback levels for a rejection or sweep on
  // each completed M15 candle. 60s cadence, so a confirmation acts within a
  // minute of the candle closing.
  let automateBusy = false;
  setInterval(() => {
    if (automateBusy || !pendingEntryMonitoringEnabled || !getForexSessionStatus(new Date()).marketOpen) return;
    automateBusy = true;
    void runPullbackAutomations(executableTick)
      .catch((error) => console.error("[automate] sweep failed", error))
      .finally(() => { automateBusy = false; });
  }, 60_000);
  stopDurableResearchWorker = startIdleResearchWorker(
    processNextResearchJob,
    error => console.error("[research] durable worker failed", error),
  );

  // Binary collection is retired by default. Drain any active predictions,
  // then stop polling. History endpoints remain available on demand.
  // Explicit BINARY_ENABLED=true restores both legacy prediction collectors.
  const binaryEnabled = binaryCollectionEnabled();
  let binaryBusy = false;
  let binaryResolveBusy = false;
  let binaryDrained = false;
  const resolveBinary = async () => {
    if (binaryResolveBusy || binaryDrained) return;
    binaryResolveBusy = true;
    try {
      const resolved = await resolveDueBinaryPredictions();
      if (resolved) console.log(`[binary] resolved ${resolved}`);
      if (!binaryEnabled) {
        const remaining = await query("SELECT 1 FROM binary_predictions WHERE status='active' LIMIT 1");
        if (!remaining.rows.length) {
          binaryDrained = true;
          if (binaryResolver) clearInterval(binaryResolver);
          binaryResolver = null;
          console.log("[binary] retired — no active predictions remain; settlement polling stopped. History retained.");
        }
      }
    } catch (error) {
      console.error("[binary] resolver failed", error);
    } finally {
      binaryResolveBusy = false;
    }
  };
  binaryResolver = setInterval(() => void resolveBinary(), 5_000);
  void resolveBinary();
  if (binaryEnabled) {
    const binary = async () => {
      if (binaryBusy) return;
      binaryBusy = true;
      try {
        const result = await collectBinaryCycle();
        if (result.opened || result.resolved) console.log(`[binary] opened ${result.opened}, resolved ${result.resolved}`);
      } catch (error) {
        console.error("[binary] cycle failed", error);
      } finally {
        binaryBusy = false;
      }
    };
    void binary();
    binaryCollector = setInterval(() => void binary(), 60_000);

    // Pattern V1 forward paper engine — an INDEPENDENT strategy on its own timer.
    //
    // Deliberately not chained to the binary collector above. It evaluates every
    // newly closed M1 candle for every supported symbol and opens its own 10-
    // minute UP prediction whenever the frozen rule fires, whether or not the
    // baseline produced anything at that instant. The two may disagree on the
    // same symbol and minute; both rows are kept, because the disagreement is
    // itself the evidence.
    //
    // FROZEN: no adaptive selector, logistic model, inversion or suppression may
    // influence whether it fires. Resolution is the EXISTING binary resolver,
    // which settles every active row regardless of model, so Pattern V1 gets the
    // same price source, the same 10-minute mark and the same tie convention as
    // the baseline. Paper only: it writes a prediction row and places no order.
    let patternBusy = false;
    const patternV1 = async () => {
      if (patternBusy) return;
      patternBusy = true;
      try {
        const result = await collectPatternV1Cycle();
        if (result.opened || result.duplicates) {
          console.log(`[pattern-v1] evaluated ${result.evaluated}, fired ${result.fired}, `
            + `opened ${result.opened}, duplicates ${result.duplicates}`);
        }
      } catch (error) {
        console.error("[pattern-v1] cycle failed", error);
      } finally {
        patternBusy = false;
      }
    };
    void patternV1();
    patternV1Collector = setInterval(() => void patternV1(), 60_000);
  } else {
    console.log("[binary] retired — baseline, logistic shadow, adaptive and Pattern V1 collection are OFF.");
  }

  // Breakout-confidence-v1 forward paper engine.
  // Trained on 8,316 breakout opportunities (EUR/GBP/USD_JPY, 2016-2025).
  // Walk-forward: +0.141R/trade, 68% winrate, 36/37 windows beat baseline.
  //
  // Runs on a 60-second cadence like the multi-strategy collector — breakout
  // fires on M15 bar closes and we want to catch them before paper-cycle's
  // own breakout arm claims the one-trade-per-instrument lock.
  //
  // Off by default. Opt in with BREAKOUT_CONFIDENCE_V1_ENABLED=true; keep
  // BREAKOUT_CONFIDENCE_V1_DRY_RUN=true for watch mode.
  let breakoutV1Busy = false;
  const breakoutV1 = async () => {
    if (breakoutV1Busy) return;
    breakoutV1Busy = true;
    try {
      const result = await collectBreakoutConfidenceV1Cycle();
      if (!result.ran) return;
      if (result.setupsFired || result.tradesOpened || result.errors) {
        console.log(`[breakout-confidence-v1] pairs=${result.pairsChecked} setups=${result.setupsFired} opened=${result.tradesOpened} skipped=${result.skipped} errors=${result.errors}`);
      }
    } catch (error) {
      console.error("[breakout-confidence-v1] cycle failed", error);
    } finally {
      breakoutV1Busy = false;
    }
  };
  void breakoutV1();
  breakoutConfidenceV1Collector = setInterval(() => void breakoutV1(), 60_000);

  // Nightly news re-tag. The calendar feed carries the current week only and
  // its rollover is not synchronised with the Sunday 17:00 ET reopen, so a
  // trade opened before the new week is published gets tagged NO_NEWS for lack
  // of data and would keep that tag forever. This refreshes the calendar and
  // recomputes the last week of tags once a day so the record self-corrects.
  //
  // RESEARCH ONLY: it annotates completed trades and takes no part in any
  // decision. The 15-minute tick is only a cheap "is it due yet" check — the
  // function itself enforces once-a-day through a durable research_runs marker,
  // so a restart cannot make it run repeatedly. It also runs while the market
  // is closed, which is exactly when a weekend rollover needs correcting.
  let retagBusy = false;
  const retag = async () => {
    if (retagBusy) return;
    retagBusy = true;
    try {
      await nightlyNewsRetagIfDue();
    } catch (error) {
      console.error("[news-retag] failed", error);
    } finally {
      retagBusy = false;
    }
  };
  void retag();
  newsRetagger = setInterval(() => void retag(), 15 * 60_000);

  // News prediction journal: freezes a beat/miss call before each release and
  // scores it afterwards, so the signal picker learns from its own record.
  // Display only; no trading decision reads it.
  let newsJournalBusy = false;
  const newsJournal = async () => {
    if (newsJournalBusy) return;
    newsJournalBusy = true;
    try {
      await runNewsPredictionJournal();
    } catch (error) {
      console.error("[news-predictions] failed", error);
    } finally {
      newsJournalBusy = false;
    }
  };
  void newsJournal();
  newsPredictionJournal = setInterval(() => void newsJournal(), 5 * 60_000);
}

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return; // SIGTERM can arrive twice during a dev reload.
  shuttingDown = true;
  pricingStream?.stop();
  stopCashCloseMonitor();
  const newsStopped = newsStraddleRuntime?.stop() ?? Promise.resolve();
  const swingStopped = swingIntelligence.stop();
  const newsRemindersStopped = stopNewsReminders?.() ?? Promise.resolve();
  const marketHoursAlertsStopped = stopMarketHoursAlerts?.() ?? Promise.resolve();
  stopRecordingContext?.();
  stopPairTrendsScanner?.();
  stopRiskExcursions?.();
  const recordingClosed = marketRecorder?.close() ?? Promise.resolve();
  const observerClosed = marketObserver?.stop() ?? Promise.resolve();
  clearInterval(heartbeat);
  clearInterval(throttleFlush);
  clearInterval(candleCacheCleanup);
  if (morningScanner) clearInterval(morningScanner);
  stopDurableResearchWorker?.();
  stopAnalyzeResearchWorker?.();
  if (paperCollector) clearInterval(paperCollector);
  if (fastResolver) clearInterval(fastResolver);
  if (binaryCollector) clearInterval(binaryCollector);
  if (binaryResolver) clearInterval(binaryResolver);
  if (newsRetagger) clearInterval(newsRetagger);
  if (newsPredictionJournal) clearInterval(newsPredictionJournal);
  if (patternV1Collector) clearInterval(patternV1Collector);
  if (breakoutConfidenceV1Collector) clearInterval(breakoutConfidenceV1Collector);
  // Hard-close sockets so server.close() resolves at once. A graceful 1001
  // leaves keep-alive/WebSocket connections lingering, which holds the port
  // open long enough that a fast dev reload (tsx watch) fails with EADDRINUSE.
  // terminate() drops them immediately; clients simply reconnect.
  wss.clients.forEach((socket) => socket.terminate());
  wss.close();
  server.close(() => { void Promise.allSettled([recordingClosed, observerClosed, newsStopped, swingStopped, newsRemindersStopped, marketHoursAlertsStopped]).finally(() => process.exit(0)); });
  // Fallback: exit even if a handle is still open, so the port is always freed
  // promptly for the next boot. unref() so it never itself keeps us alive.
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

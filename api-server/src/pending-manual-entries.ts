import { oandaAccountIdentity } from "../../frontend/src/lib/oanda/client.js";
import { getPricing, getCandles, getAccountSummary, getInstrumentMarginRates, submitPracticeEntryOrder, replacePracticeEntryOrder, cancelPracticeOrder, closePracticeTrade, getPracticeOrderState, getPracticeTradeState, setPracticeTradeLevels } from "../../frontend/src/lib/oanda/client.js";
import { currenciesOf, isKnownInstrument, precisionFor } from "../../frontend/src/lib/instruments/catalog.js";
import { calculateAtrValues } from "../../frontend/src/lib/strategy/indicators.js";
import { calculatePositionSize, DEFAULT_RISK_POLICY, usdPerUnitOfCurrency } from "../../frontend/src/lib/risk/engine.js";
import type { MajorInstrument, MarketPriceTick } from "./market-stream-types.js";
import { query, transaction } from "./database.js";
import { displayPair, queueNotification } from "./notifications.js";
import { randomUUID } from "node:crypto";
import { createPlannedRiskBudget, type InitialRiskPlan } from "../../frontend/src/lib/risk-metrics.js";
import { withRecordedSizingBudget } from "./risk-budget-submission.js";

/** STOP for buy/sell-stop (break beyond), LIMIT for buy/sell-limit (pullback). */
function oandaOrderKind(entryOrderType: string): "STOP" | "LIMIT" {
  return entryOrderType.endsWith("stop") ? "STOP" : "LIMIT";
}

type ManualEntryNotification =
  | "accepted"
  | "triggered"
  | "cancelled"
  | "expired"
  | "invalidated"
  | "failed"
  | "won"
  | "lost"
  | "breakeven";

async function notifyManualEntry(input: {
  userId: string;
  entryId: string;
  instrument: string;
  event: ManualEntryNotification;
  paperTradeId?: string | null;
  message?: string;
}) {
  const label = displayPair(input.instrument);
  const copy: Record<ManualEntryNotification, { title: string; message: string }> = {
    accepted: { title: `${label} entry accepted`, message: "Your pending entry is now being monitored." },
    triggered: { title: `${label} trade opened`, message: "Your entry was filled and the trade is now open." },
    cancelled: { title: `${label} entry cancelled`, message: "Your pending entry was cancelled." },
    expired: { title: `${label} entry expired`, message: "Your pending entry expired before it filled." },
    invalidated: { title: `${label} entry invalidated`, message: "Your pending entry was cancelled at its invalidation price." },
    failed: { title: `${label} entry needs attention`, message: "The entry triggered but the trade could not be opened." },
    won: { title: `${label} trade won`, message: "Target reached. Your trade is closed." },
    lost: { title: `${label} trade lost`, message: "Stop reached. Your trade is closed." },
    breakeven: { title: `${label} trade closed`, message: "Your trade closed at breakeven." },
  };
  const notification = copy[input.event];
  await queueNotification({
    userId: input.userId,
    kind: "trade_update",
    title: notification.title,
    message: input.message ?? notification.message,
    instrument: input.instrument,
    // notification_events.paper_trade_id references paper_strategy_trades, not
    // the manual paper_trades row, so a manual trade id there fails the insert
    // and the notification is silently lost. Manual trades link by pair only.
    paperTradeId: null,
    dedupeKey: `manual-entry:${input.entryId}:${input.event}`,
  }).catch((error) => console.error(`[pending-entry] notification failed for ${input.entryId}`, error));
}

/**
 * OANDA's reject / cancel code as a sentence a trader can act on. `units` adds
 * the size to the margin message when it is known. Unknown codes keep the code.
 */
export function brokerReasonText(code: string | null | undefined, units?: number | null) {
  const size = units ? ` for ${(units / 100_000).toFixed(2)} lots` : "";
  switch (code) {
    case "INSUFFICIENT_MARGIN":
      return `Not enough free margin${size}. Lower the size, add a stop (it shrinks the size), or close a trade.`;
    case "FIFO_VIOLATION_SAFEGUARD_VIOLATION":
      return "OANDA's FIFO rule blocked it: a new trade on a pair you already hold can't close before your older trade on that pair.";
    case "CLIENT_REQUEST":
      return "Cancelled from the app.";
    case "TIME_IN_FORCE_EXPIRED":
      return "The order expired before it filled.";
    case "MARKET_HALTED":
      return "The market was halted.";
    case "STOP_LOSS_ON_FILL_LOSS":
    case "TAKE_PROFIT_ON_FILL_LOSS":
      return "The stop or target was already on the wrong side of the price when the order filled.";
    case "BOUNDS_VIOLATION":
    case "PRICE_BOUND_VIOLATION":
      return "The price moved past the order's allowed range before it filled.";
    default:
      return code ? `OANDA reason: ${code}.` : "OANDA gave no reason.";
  }
}

/**
 * Place a manual pending entry as a real OANDA entry order, sized by risk % of
 * the account. Returns the resting broker order id, or throws with a reason.
 * With no stop/target the order carries neither; `sizingStop` (a 1×H1-ATR
 * distance) then only sets the units so the trade risks the usual amount.
 */
async function submitManualEntryToOanda(params: {
  userId: string;
  clientRequestId: string;
  instrument: MajorInstrument;
  direction: PendingManualEntryDirection;
  entryOrderType: string;
  entryPrice: number;
  stop: number | null;
  target: number | null;
  sizingStop: number;
  gtdTime: string | null;
}) {
  const entry = (await query<{ metadata: Record<string, any> }>("SELECT metadata FROM pending_manual_entries WHERE id=$1 AND user_id=$2", [params.clientRequestId, params.userId])).rows[0];
  if (!entry) throw new Error("Entry risk record is unavailable.");
  // The ticket's lots / % choice; entries made before it existed use Settings.
  const sizing = await manualPositionSize(params.userId, params.instrument, params.entryPrice, params.sizingStop, savedSizeChoice(entry.metadata));
  const { units, riskPercent } = sizing;
  const result = await withRecordedSizingBudget({ existingPlan: entry.metadata?.initialRiskPlan ?? null,
    positionKey: params.clientRequestId, recordedAt: new Date().toISOString(), accountId: sizing.reportingAccountId,
    balanceUsd: sizing.balance, riskPercent, riskAmountUsd: sizing.plannedRiskAmount,
    plannedNetRewardUsd: entry.metadata?.plannedNetRewardUsd ?? null,
  }, async plan => {
    const saved = await query(`UPDATE pending_manual_entries SET metadata=metadata || jsonb_build_object('initialRiskPlan',$3::jsonb,'riskReportingVersion',1,'reportingBrokerAccountId',$4::text) WHERE id=$1 AND user_id=$2 AND status='PENDING' AND metadata->>'initialRiskPlan' IS NULL`,
      [params.clientRequestId, params.userId, JSON.stringify(plan), sizing.reportingAccountId]);
    if (saved.rowCount !== 1) throw new Error("Entry changed before its risk budget could be recorded.");
  }, () => submitPracticeEntryOrder({
    instrument: params.instrument,
    direction: params.direction,
    kind: oandaOrderKind(params.entryOrderType),
    entryPrice: params.entryPrice,
    units,
    stop: params.stop,
    target: params.target,
    clientRequestId: params.clientRequestId,
    gtdTime: params.gtdTime,
  }));
  if (result.cancelReason) throw new Error(`OANDA rejected the order. ${brokerReasonText(result.cancelReason, units)}`);
  if (!result.orderId) throw new Error("OANDA accepted the request without an order identifier.");
  return { orderId: result.orderId, units, riskPercent };
}

/**
 * The risk % set in Settings; the default if none saved. A change waits as
 * "pending" until the strategy collector's next batch (so one research batch
 * keeps one size), but manual trades belong to no batch, so they use the latest
 * value — the one Settings shows.
 */
async function userRiskPercent(userId: string) {
  const result = await query<{ risk: string | null }>(
    `SELECT COALESCE(pending_configuration->>'riskPercent', active_configuration->>'riskPercent') AS risk
       FROM paper_risk_policies WHERE user_id=$1`,
    [userId],
  );
  const value = Number(result.rows[0]?.risk);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_RISK_POLICY.riskPercent;
}

/** USD value of one unit of the pair's quote currency, from a live USD pair. */
export async function quoteToUsdRate(instrument: MajorInstrument) {
  const { quote } = currenciesOf(instrument);
  if (quote === "USD") return 1;
  const candidates = [`${quote}_USD`, `USD_${quote}`].filter((name) => isKnownInstrument(name)) as MajorInstrument[];
  if (!candidates.length) return undefined;
  const prices = await getPricing(candidates).catch(() => null);
  if (!prices || prices.status.state !== "connected") return undefined;
  const mid = (name: string) => prices.data.find((price) => price.instrument === name)?.mid ?? null;
  return usdPerUnitOfCurrency(quote, mid) ?? undefined;
}

/**
 * Roughly what an order of `units` needs in margin (USD) against the free
 * margin OANDA reports now. OANDA checks at fill time, so this is a warning,
 * not a block. Null when the pair's margin rate or conversion is unknown.
 */
export async function estimateOrderMargin(instrument: MajorInstrument, units: number, entryPrice: number) {
  const [rates, rate, summary] = await Promise.all([getInstrumentMarginRates([instrument]), quoteToUsdRate(instrument), getAccountSummary()]);
  const marginRate = rates[instrument];
  const available = Number(summary.data?.marginAvailable);
  if (!marginRate || rate === undefined || !Number.isFinite(available) || summary.status.state !== "connected") return null;
  const required = units * entryPrice * rate * marginRate;
  return { marginRequired: Math.round(required), marginAvailable: Math.round(available), marginShort: required > available };
}

/**
 * Size a manual trade so that hitting the stop loses exactly the risk % set in
 * Settings: that %, the live quote-currency rate for crosses, and no paper lot
 * cap (the old 2-lot cap made every tight-stop trade risk well under 1%).
 * Shared by order placement and the ticket's size preview, so they agree.
 */
/**
 * The size chosen on the trade ticket: fixed lots, or a % of the account to
 * risk at the stop. Saved on the entry so activation and edits keep it.
 */
export type ManualSizeChoice = { mode: "lots"; lots: number } | { mode: "percent"; percent: number };

export const MAX_TICKET_LOTS = 100;
export const MAX_TICKET_RISK_PERCENT = 20;

/** Null when absent; throws on a malformed or out-of-range choice. */
export function parseSizeChoice(raw: unknown): ManualSizeChoice | null {
  if (raw === undefined || raw === null) return null;
  const value = raw as { mode?: unknown; lots?: unknown; percent?: unknown };
  if (value.mode === "lots") {
    const lots = Number(value.lots);
    if (!Number.isFinite(lots) || lots < 0.01 || lots > MAX_TICKET_LOTS) throw new Error(`Enter a size between 0.01 and ${MAX_TICKET_LOTS} lots.`);
    return { mode: "lots", lots: Math.round(lots * 100) / 100 };
  }
  if (value.mode === "percent") {
    const percent = Number(value.percent);
    if (!Number.isFinite(percent) || percent < 0.01 || percent > MAX_TICKET_RISK_PERCENT) throw new Error(`Enter a risk between 0.01% and ${MAX_TICKET_RISK_PERCENT}% of the account.`);
    return { mode: "percent", percent: Math.round(percent * 100) / 100 };
  }
  throw new Error("Choose lots or % of account for the size.");
}

/** A saved choice on an entry; a bad saved value falls back to the default. */
function savedSizeChoice(metadata: Record<string, unknown> | null | undefined) {
  try { return parseSizeChoice(metadata?.sizeChoice); } catch { return null; }
}

export async function manualPositionSize(userId: string, instrument: MajorInstrument, entryPrice: number, sizingStop: number, choice: ManualSizeChoice | null = null) {
  const [summary, policyPercent, rate] = await Promise.all([getAccountSummary(), choice ? Promise.resolve(null) : userRiskPercent(userId), quoteToUsdRate(instrument)]);
  const balance = Number(summary.data?.balance);
  if (!Number.isFinite(balance) || balance <= 0) {
    throw new Error("OANDA account balance is unavailable, so the order could not be sized.");
  }
  const reportingAccountId = summary.status.state === "connected" && summary.data.source === "oanda" && summary.data.currency === "USD" ? summary.data.id : "";
  if (choice?.mode === "lots") {
    // Fixed lots: the units are the choice; what that risks follows from the stop.
    if (rate === undefined) throw new Error("The quote currency conversion is unavailable, so the order could not be sized.");
    const units = Math.round(choice.lots * 100_000);
    const riskAmount = Math.abs(entryPrice - sizingStop) * units * rate;
    const riskPercent = Number(((riskAmount / balance) * 100).toFixed(2));
    return { units, lots: units / 100_000, riskPercent, riskAmount, balance, plannedRiskAmount: riskAmount, reportingAccountId, sizeChoice: choice };
  }
  const riskPercent = choice?.mode === "percent" ? choice.percent : policyPercent!;
  const sized = calculatePositionSize({
    instrument,
    accountBalance: balance,
    riskPercent,
    entry: entryPrice,
    stop: sizingStop,
    quoteToUsdRate: rate,
    applyPaperCap: false,
  });
  const units = sized?.units ?? 0;
  if (!(units >= 1)) throw new Error("Risk-based position size came out below one unit; widen the stop or raise risk.");
  return { units, lots: units / 100_000, riskPercent, riskAmount: sized!.estimatedRisk, balance,
    plannedRiskAmount: sized!.riskAmount, reportingAccountId, sizeChoice: choice };
}

/**
 * Swap a broker-backed pending entry's resting OANDA order for one with the new
 * entry/levels/expiry, re-sized so it still risks the policy %. Returns the
 * metadata to merge (new order id and units), or null for an entry that has no
 * resting order yet (scheduled), which just picks the new values up when it
 * activates. Call it while holding the row lock: the replace cancels the old
 * order id, and the reconciler must not see that before the new id is saved.
 */
async function replaceRestingBrokerOrder(row: EntryRow, next: {
  entryOrderType: string;
  entryPrice: number;
  stop: number | null;
  target: number | null;
  expiresAt: string | null;
  /** A size changed on the ticket; otherwise the entry's saved choice. */
  sizeChoice?: ManualSizeChoice | null;
}) {
  const orderId = brokerOrderIdOf(row);
  if (!orderId) return null;
  const meta = row.metadata as Record<string, unknown> | null;
  const savedSizingStop = meta?.sizingStop === undefined || meta.sizingStop === null ? null : numberOrNull(String(meta.sizingStop));
  const sizingStop = next.stop
    ?? (savedSizingStop !== null && next.entryPrice === Number(row.entry_price) ? savedSizingStop : null)
    ?? (await calculateManualTradeRisk(row.instrument, row.direction, next.entryPrice)).stop;
  const sizeChoice = next.sizeChoice ?? savedSizeChoice(meta);
  const { units } = await manualPositionSize(row.user_id, row.instrument, next.entryPrice, sizingStop, sizeChoice);
  let result: Awaited<ReturnType<typeof replacePracticeEntryOrder>>;
  try {
    result = await replacePracticeEntryOrder(orderId, {
      instrument: row.instrument,
      direction: row.direction,
      kind: oandaOrderKind(next.entryOrderType),
      entryPrice: next.entryPrice,
      units,
      stop: next.stop,
      target: next.target,
      // OANDA client order ids must be unique, so each replacement gets its own.
      clientRequestId: `${row.id}-r${Date.now()}`,
      gtdTime: next.expiresAt ? new Date(next.expiresAt).toISOString() : null,
    });
  } catch (error) {
    console.error(`[pending-entry] ${row.id} broker order replace failed`, error);
    throw new Error("OANDA did not accept the change. The order may have just filled — refresh and try again.");
  }
  if (result.cancelReason) throw new Error(`OANDA rejected the changed order. ${brokerReasonText(result.cancelReason, units)}`);
  if (!result.orderId) throw new Error("OANDA accepted the change without an order identifier.");
  return { brokerOrderId: result.orderId, units, sizingStop, noLevels: next.stop === null && next.target === null, ...(sizeChoice ? { sizeChoice } : {}) };
}

/**
 * Change the stop-loss / take-profit on a waiting entry without touching its
 * entry price, order type or expiry. Each level is optional and on its own side of
 * entry. A broker-backed entry has its resting OANDA order replaced first, so
 * the app never shows levels the broker does not hold.
 */
export async function updatePendingEntryLevels(userId: string, id: string, payload: Record<string, unknown>) {
  return transaction(async (client) => {
    const found = await client.query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, userId]);
    const existing = found.rows[0];
    if (!existing) throw new Error("Pending entry not found.");
    if (existing.status !== "PENDING") throw new Error("This entry is no longer waiting. Refresh and try again.");
    if (isNewsEntry(existing.metadata)) throw new Error("A news setup sets its stop and target from the fill. Cancel it and arm a new one to change them.");
    const entryPrice = Number(existing.entry_price);
    const precision = precisionFor(existing.instrument);
    const levels = optionalTradeLevels({
      stopPrice: payload.stopPrice === undefined ? existing.stop_price : payload.stopPrice,
      targetPrice: payload.targetPrice === undefined ? existing.target_price : payload.targetPrice,
    }, existing.direction, entryPrice);
    const stop = levels.stop === null ? null : Number(levels.stop.toFixed(precision));
    const target = levels.target === null ? null : Number(levels.target.toFixed(precision));
    if (stop === numberOrNull(existing.stop_price) && target === numberOrNull(existing.target_price)) return serialize(existing);
    const broker = await replaceRestingBrokerOrder(existing, {
      entryOrderType: existing.entry_order_type,
      entryPrice,
      stop,
      target,
      expiresAt: existing.expires_at,
    });
    // An Analyze plan is pulled when price reaches its target first, so its
    // cancellation level follows the target.
    const analyzePlan = isAnalyzePlan((existing.metadata as Record<string, unknown> | null)?.frozenContext);
    const invalidationPrice = analyzePlan ? target : numberOrNull(existing.invalidation_price);
    const side = analyzePlan
      ? (target === null ? null : existing.direction === "long" ? "above" : "below")
      : existing.invalidation_side;
    const updated = await client.query<EntryRow>(
      `UPDATE pending_manual_entries SET stop_price=$3,target_price=$4,invalidation_price=$5,invalidation_side=$6,
         metadata = metadata || $7::jsonb || jsonb_build_object('levelsEditedAt', now()),
         updated_at=now()
       WHERE id=$1 AND user_id=$2 AND status='PENDING' RETURNING ${SELECT_FIELDS}`,
      [id, userId, stop, target, invalidationPrice, side, JSON.stringify(broker ?? { noLevels: stop === null && target === null })],
    );
    if (!updated.rows[0]) throw new Error("The entry changed state while saving. Refresh and try again.");
    return serialize(updated.rows[0]);
  });
}

export type PendingManualEntryStatus = "PENDING" | "TRIGGERING" | "TRIGGERED" | "EXPIRED" | "INVALIDATED" | "CANCELLED" | "FAILED";
export type PendingManualEntryDirection = "long" | "short";

export type PendingManualEntry = {
  id: string;
  instrument: MajorInstrument;
  direction: PendingManualEntryDirection;
  entryPrice: number;
  entryOrderType: "buy_stop" | "buy_limit" | "sell_stop" | "sell_limit";
  currentPriceAtCreation: number;
  expirationType: "none" | "time";
  expiresAt: string | null;
  /** Submit-after time. When set and in the future the entry stays dormant (not sent to OANDA, not triggered) until it passes. Null = submit immediately. */
  activateAt: string | null;
  invalidationPrice: number | null;
  status: PendingManualEntryStatus;
  triggerPrice: number | null;
  stopPrice: number | null;
  targetPrice: number | null;
  paperTradeId: string | null;
  paperTradeStatus: "open" | "closed" | null;
  failureReason: string | null;
  triggeredAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
};

type EntryRow = {
  id: string;
  user_id: string;
  instrument: MajorInstrument;
  direction: PendingManualEntryDirection;
  entry_price: string;
  entry_order_type: PendingManualEntry["entryOrderType"];
  current_price_at_creation: string;
  expiration_type: "none" | "time";
  expires_at: string | null;
  activate_at: string | null;
  invalidation_price: string | null;
  invalidation_side: "above" | "below" | null;
  status: PendingManualEntryStatus;
  trigger_price: string | null;
  stop_price: string | null;
  target_price: string | null;
  paper_trade_id: string | null;
  paper_trade_status?: "open" | "closed" | null;
  failure_reason: string | null;
  last_observed_price: string | null;
  triggered_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  metadata: Record<string, unknown>;
};

const SELECT_FIELDS = `id,user_id,instrument,direction,entry_price::text,entry_order_type,
  current_price_at_creation::text,expiration_type,expires_at,activate_at::text AS activate_at,invalidation_price::text,invalidation_side,
  status,trigger_price::text,stop_price::text,target_price::text,paper_trade_id,failure_reason,
  last_observed_price::text,triggered_at,cancelled_at,created_at,updated_at,metadata`;

/** Row shape and helpers shared with News mode (news-straddle.ts), which stores its two lines in this table. */
export type PendingEntryRow = EntryRow;
export const PENDING_ENTRY_FIELDS = SELECT_FIELDS;
export function serializePendingManualEntry(row: EntryRow) {
  return serialize(row);
}

/** A News-mode line (two linked rows, watched by news-straddle.ts, never by the paths here). */
function isNewsEntry(metadata: Record<string, unknown> | null | undefined) {
  return metadata?.mode === "news";
}
const NOT_NEWS = "COALESCE(metadata->>'mode','') <> 'news'";

function numberOrNull(value: string | null) {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function serialize(row: EntryRow): PendingManualEntry {
  return {
    id: row.id,
    instrument: row.instrument,
    direction: row.direction,
    entryPrice: Number(row.entry_price),
    entryOrderType: row.entry_order_type,
    currentPriceAtCreation: Number(row.current_price_at_creation),
    expirationType: row.expiration_type,
    expiresAt: row.expires_at,
    activateAt: row.activate_at,
    invalidationPrice: numberOrNull(row.invalidation_price),
    status: row.status,
    triggerPrice: numberOrNull(row.trigger_price),
    stopPrice: numberOrNull(row.stop_price),
    targetPrice: numberOrNull(row.target_price),
    paperTradeId: row.paper_trade_id,
    paperTradeStatus: row.paper_trade_status ?? null,
    failureReason: row.failure_reason,
    triggeredAt: row.triggered_at,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    metadata: row.metadata ?? {},
  };
}

function finitePrice(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function executablePrice(direction: PendingManualEntryDirection, tick: MarketPriceTick) {
  return direction === "long" ? tick.ask : tick.bid;
}

export function inferPendingOrderType(direction: PendingManualEntryDirection, entryPrice: number, currentPrice: number): PendingManualEntry["entryOrderType"] {
  if (direction === "long") return entryPrice >= currentPrice ? "buy_stop" : "buy_limit";
  return entryPrice <= currentPrice ? "sell_stop" : "sell_limit";
}

export function decidePendingManualEntryEvent(input: {
  entryOrderType: PendingManualEntry["entryOrderType"];
  entryPrice: number;
  invalidationPrice: number | null;
  invalidationSide: "above" | "below" | null;
  previousPrice: number;
  currentPrice: number;
  expiresAt: string | null;
  tickTime: Date;
}): "expired" | "entry" | "invalidation" | null {
  if (input.expiresAt && Date.parse(input.expiresAt) <= input.tickTime.getTime()) return "expired";
  const entryHit = input.entryOrderType === "buy_stop" || input.entryOrderType === "sell_limit"
    ? input.currentPrice >= input.entryPrice
    : input.currentPrice <= input.entryPrice;
  const invalidationHit = input.invalidationPrice !== null && input.invalidationSide !== null
    ? input.invalidationSide === "above"
      ? input.currentPrice >= input.invalidationPrice
      : input.currentPrice <= input.invalidationPrice
    : false;
  if (entryHit && invalidationHit) {
    const entryProgress = crossingProgress(input.previousPrice, input.currentPrice, input.entryPrice);
    const invalidationProgress = crossingProgress(input.previousPrice, input.currentPrice, input.invalidationPrice!);
    return entryProgress <= invalidationProgress ? "entry" : "invalidation";
  }
  if (entryHit) return "entry";
  if (invalidationHit) return "invalidation";
  return null;
}

/**
 * Orders from an Analyze plan cancel themselves; this is not a user option.
 * Plans that filled in the Sep 27-30 forward test did so within two hours,
 * and ones that took longer mostly never filled because the trend ran
 * without pulling back. So a plan's order expires four hours after it starts
 * watching (24 hours for a swing plan; after any news hold), and is pulled if
 * price reaches the target first, since the move then happened without the
 * pullback.
 */
const ANALYZE_PLAN_LIFETIME_MS: Record<string, number> = {
  "trend-pullback-loose-v1": 4 * 60 * 60_000,
  // Swing plans read 1-hour candles and give the pullback more room to form.
  "trend-pullback-swing-v1": 24 * 60 * 60_000,
  // Market-regime analysis: M15 normal plans, and H4 swing plans whose larger
  // pullbacks take longer to arrive.
  "market-regime-normal-v1": 4 * 60 * 60_000,
  "market-regime-swing-v1": 48 * 60 * 60_000,
  // Analyze V2 enters at a confirmed trigger; an order lives as long as the
  // trigger stays valid (8 M15 candles normal, 4 H4 candles swing).
  "analyze-v2-normal": 2 * 60 * 60_000,
  "analyze-v2-swing": 16 * 60 * 60_000,
};

/** The order lifetime for an Analyze plan's context, or null when it is not one. */
function analyzePlanLifetime(context: unknown) {
  const setup = context && typeof context === "object" ? (context as { setup?: unknown }).setup : null;
  return typeof setup === "string" ? ANALYZE_PLAN_LIFETIME_MS[setup] ?? null : null;
}

function isAnalyzePlan(context: unknown) {
  return analyzePlanLifetime(context) !== null;
}

function analyzePlanExpiry(context: unknown, activateAt: string | null) {
  return new Date((activateAt ? Date.parse(activateAt) : Date.now()) + (analyzePlanLifetime(context) ?? 0)).toISOString();
}

function invalidationSide(invalidationPrice: number, currentPrice: number) {
  return invalidationPrice > currentPrice ? "above" as const : "below" as const;
}

function validateTick(tick: MarketPriceTick) {
  if (tick.source !== "oanda") throw new Error("A live OANDA quote is required for a pending entry.");
  const tickTime = Date.parse(tick.time);
  if (!Number.isFinite(tickTime) || Date.now() - tickTime > 30_000) throw new Error("The market price is stale. Wait for a fresh OANDA quote.");
  if (!(tick.bid > 0) || !(tick.ask > 0) || tick.ask < tick.bid) throw new Error("The executable OANDA quote is invalid.");
}

function parseExpiresAt(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("Choose a valid expiration.");
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= Date.now()) throw new Error("Expiration must be in the future.");
  if (timestamp > Date.now() + 30 * 24 * 60 * 60_000) throw new Error("Expiration cannot be more than 30 days away.");
  return new Date(timestamp).toISOString();
}

/**
 * Parse the optional "submit after" time. Empty means submit immediately. A time
 * only counts as scheduling when it is comfortably in the future; a value within
 * the next 30 seconds (or in the past) is treated as immediate so a clock skew
 * or a "now" pick doesn't leave the order dormant forever.
 */
function parseActivateAt(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("Choose a valid submit-after time.");
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error("Choose a valid submit-after time.");
  if (timestamp <= Date.now() + 30_000) return null; // now-ish → submit immediately
  if (timestamp > Date.now() + 30 * 24 * 60 * 60_000) throw new Error("Submit-after time cannot be more than 30 days away.");
  return new Date(timestamp).toISOString();
}

export function optionalTradeLevels(payload: Record<string, unknown>, direction: PendingManualEntryDirection, entryPrice: number) {
  const rawStop = payload.stopPrice;
  const rawTarget = payload.targetPrice;
  const stop = rawStop === null || rawStop === undefined || rawStop === "" ? null : finitePrice(rawStop);
  const target = rawTarget === null || rawTarget === undefined || rawTarget === "" ? null : finitePrice(rawTarget);
  if ((rawStop !== null && rawStop !== undefined && rawStop !== "" && stop === null) || (rawTarget !== null && rawTarget !== undefined && rawTarget !== "" && target === null)) {
    throw new Error("Enter valid stop and target prices.");
  }
  if (stop !== null && (direction === "long" ? stop >= entryPrice : stop <= entryPrice)) {
    throw new Error(`The stop must be ${direction === "long" ? "below" : "above"} the entry price.`);
  }
  if (target !== null && (direction === "long" ? target <= entryPrice : target >= entryPrice)) {
    throw new Error(`The target must be ${direction === "long" ? "above" : "below"} the entry price.`);
  }
  return { stop, target };
}

/** Active chart reads exclude history; a missing trade row stays visible for reconciliation. */
export function pendingManualEntryListQuery(userId: string, instrument?: string, scope: "active" | "all" = "all") {
  const values: unknown[] = [userId];
  const instrumentClause = instrument ? " AND instrument=$2" : "";
  if (instrument) values.push(instrument);
  const activeClause = scope === "active" ? ` AND (
        status IN ('PENDING','TRIGGERING') OR
        (status='TRIGGERED' AND NOT EXISTS (
          SELECT 1 FROM paper_trades trade
          WHERE trade.id=pending_manual_entries.paper_trade_id AND trade.status='closed'
        ))
      )` : "";
  return {
    text: `SELECT ${SELECT_FIELDS},
            (SELECT trade.status FROM paper_trades trade WHERE trade.id=pending_manual_entries.paper_trade_id) AS paper_trade_status
       FROM pending_manual_entries
      WHERE user_id=$1${instrumentClause}${activeClause}
      ORDER BY created_at DESC`,
    values,
  };
}

export async function pendingManualEntriesForUser(userId: string, instrument?: string, scope: "active" | "all" = "all") {
  const statement = pendingManualEntryListQuery(userId, instrument, scope);
  const result = await query<EntryRow>(statement.text, statement.values);
  return result.rows.map(serialize);
}

export async function expirePendingManualEntries(userId?: string) {
  const values: unknown[] = [];
  const userClause = userId ? " AND user_id=$1" : "";
  if (userId) values.push(userId);
  const result = await query(
    `UPDATE pending_manual_entries SET status='EXPIRED',updated_at=now()
     WHERE status='PENDING' AND expires_at IS NOT NULL AND expires_at<=now() AND ${NOT_NEWS}${userClause}`,
    values,
  );
  return result.rowCount;
}

/**
 * Submit scheduled ("submit after") entries to OANDA once their activate_at has
 * passed. Runs on a timer from the server. Each entry is claimed atomically
 * (execution -> 'submitting') so a second instance or a fast re-run can never
 * double-submit, then the resting broker order is placed using the stop/target
 * fixed at creation. Failures land the entry as FAILED with the reason.
 */
export async function activateDuePendingManualEntries() {
  const due = await query<EntryRow>(
    `UPDATE pending_manual_entries
        SET metadata = metadata || '{"execution":"submitting"}'::jsonb, updated_at=now()
      WHERE id IN (
        SELECT id FROM pending_manual_entries
         WHERE status='PENDING'
           AND COALESCE(metadata->>'execution','') = 'scheduled'
           AND (activate_at IS NULL OR activate_at <= now())
         ORDER BY activate_at NULLS FIRST
         FOR UPDATE SKIP LOCKED
      )
      RETURNING ${SELECT_FIELDS}`,
  );
  let submitted = 0;
  for (const row of due.rows) {
    const entryPrice = Number(row.entry_price);
    const levels = { stop: numberOrNull(row.stop_price), target: numberOrNull(row.target_price) };
    try {
      // No stop/target: size from the 1×H1-ATR distance, recomputed at activation.
      const sizingStop = levels.stop ?? (await calculateManualTradeRisk(row.instrument, row.direction, entryPrice)).stop;
      const broker = await submitManualEntryToOanda({
        userId: row.user_id,
        clientRequestId: row.id,
        instrument: row.instrument,
        direction: row.direction,
        entryOrderType: row.entry_order_type,
        entryPrice,
        ...levels,
        sizingStop,
        gtdTime: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      });
      await query(
        `UPDATE pending_manual_entries SET activate_at=NULL, metadata = metadata || $2::jsonb, updated_at=now()
          WHERE id=$1 AND status='PENDING'`,
        [row.id, JSON.stringify({ execution: "oanda_entry_order", brokerOrderId: broker.orderId, units: broker.units, riskPercent: broker.riskPercent, activatedAt: new Date().toISOString(), noLevels: levels.stop === null && levels.target === null, sizingStop })],
      );
      submitted += 1;
      console.log(`[pending-entry] ${row.id} scheduled entry submitted to OANDA (${row.instrument})`);
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 500) : "Scheduled OANDA submission failed.";
      await query(
        `UPDATE pending_manual_entries SET status='FAILED', failure_reason=$2,
                metadata = metadata || '{"execution":"oanda_rejected"}'::jsonb, updated_at=now()
          WHERE id=$1 AND status='PENDING'`,
        [row.id, reason],
      );
      await notifyManualEntry({ userId: row.user_id, entryId: row.id, instrument: row.instrument, event: "failed", message: reason }).catch(() => undefined);
    }
  }
  return { submitted };
}

/**
 * The Stage 5 frozen Analyze context, captured at accept and stored with the
 * entry so live monitoring can compare original-vs-current. Untrusted client
 * input: validated shape and capped size, else dropped (monitoring just becomes
 * unavailable for that trade).
 */
function sanitizeFrozenContext(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const context = value as Record<string, unknown>;
  if (context.version !== 1) return null;
  if (context.direction !== "long" && context.direction !== "short") return null;
  if (!context.frozen || typeof context.frozen !== "object") return null;
  try {
    const json = JSON.stringify(context);
    return json.length > 8000 ? null : json;
  } catch {
    return null;
  }
}

/**
 * The ticket's plan check (trend / news view / entry level), whitelisted so a
 * client cannot store arbitrary JSON. Null when not given.
 */
function planTagsOf(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const pick = (key: string, allowed: string[]) => (typeof raw[key] === "string" && allowed.includes(raw[key] as string) ? (raw[key] as string) : null);
  const tags = {
    trend: pick("trend", ["with", "against", "none"]),
    news: pick("news", ["supports", "against", "none"]),
    level: pick("level", ["at", "none"]),
  };
  return tags.trend || tags.news || tags.level ? JSON.stringify(tags) : null;
}

export async function createPendingManualEntry(userId: string, payload: Record<string, unknown>, tick: MarketPriceTick) {
  let initialRiskPlan: InitialRiskPlan | null = null;
  const reward = payload.plannedNetRewardUsd === undefined || payload.plannedNetRewardUsd === "" ? null : Number(payload.plannedNetRewardUsd);
  if (reward !== null && (!Number.isFinite(reward) || reward <= 0)) throw new Error("Planned net reward must be positive.");
  if (payload.plannedRiskValue !== undefined && payload.plannedRiskValue !== "") {
    const value = Number(payload.plannedRiskValue);
    if (!Number.isFinite(value) || value <= 0) throw new Error("Enter a positive planned risk budget.");
    const summary = await getAccountSummary();
    if (summary.status.state !== "connected" || summary.data.source !== "oanda" || summary.data.currency !== "USD" || !(summary.data.nav > 0)) throw new Error("Verified USD account equity is required to record a risk budget.");
    if (payload.plannedRiskUnit !== "usd" && payload.plannedRiskUnit !== "percent") throw new Error("Choose USD or percentage for the planned risk.");
    if (payload.plannedRiskUnit === "percent" && value > 100) throw new Error("Risk percentage must be at most 100.");
    initialRiskPlan = createPlannedRiskBudget({ value, unit: payload.plannedRiskUnit,
      equityBeforeEntryUsd: summary.data.nav, positionKey: randomUUID(), recordedAt: new Date().toISOString(),
      plannedNetRewardUsd: reward, brokerAccountId: summary.data.id });
  }
  validateTick(tick);
  const sizeChoice = parseSizeChoice(payload.size);
  const direction = payload.direction === "long" || payload.direction === "short" ? payload.direction : null;
  if (!direction) throw new Error("Choose LONG or SHORT.");
  if (payload.instrument !== tick.instrument) throw new Error("The selected instrument does not match the live quote.");
  // Several trades per pair are allowed, but only one way: the OANDA account
  // has hedging off, so an opposite order would net against the open position
  // instead of opening its own trade.
  const newsArmed = await query(
    "SELECT 1 FROM pending_manual_entries WHERE user_id=$1 AND instrument=$2 AND status IN ('PENDING','TRIGGERING') AND metadata->>'mode'='news' LIMIT 1",
    [userId, tick.instrument],
  );
  if (newsArmed.rows[0]) throw new Error("A news setup is armed on this pair. Cancel it first; it can open a trade either way.");
  const opposite = await oppositeDirectionOnPair(userId, tick.instrument, direction);
  if (opposite) {
    throw new Error(`You have ${opposite === "open" ? "an open" : "a pending"} ${direction === "long" ? "short" : "long"} on this pair. This account can't hold a long and a short together, so ${opposite === "open" ? "close" : "cancel"} it first.`);
  }
  const entryPrice = finitePrice(payload.entryPrice);
  if (entryPrice === null) throw new Error("Enter a valid entry price.");
  const currentPrice = executablePrice(direction, tick);
  const orderReferencePrice = finitePrice(payload.orderReferencePrice) ?? currentPrice;
  const levels = optionalTradeLevels(payload, direction, entryPrice);
  const expiresAt = parseExpiresAt(payload.expiresAt);
  const activateAt = parseActivateAt(payload.activateAt);
  if (activateAt && expiresAt && Date.parse(activateAt) >= Date.parse(expiresAt)) {
    throw new Error("The submit-after time must be before the expiration.");
  }
  const invalidationPrice = payload.invalidationPrice === null || payload.invalidationPrice === undefined || payload.invalidationPrice === ""
    ? null : finitePrice(payload.invalidationPrice);
  if (payload.invalidationPrice !== null && payload.invalidationPrice !== undefined && payload.invalidationPrice !== "" && invalidationPrice === null) {
    throw new Error("Enter a valid cancellation price.");
  }
  if (invalidationPrice !== null && Math.abs(invalidationPrice - currentPrice) < Number.EPSILON) {
    throw new Error("The cancellation price is already reached.");
  }
  if (invalidationPrice !== null && Math.abs(invalidationPrice - entryPrice) < Number.EPSILON) {
    throw new Error("Entry and cancellation prices must be different.");
  }
  // Without a stop, the ATR distance is a sizing reference only.
  const sizingStop = levels.stop ?? (await calculateManualTradeRisk(tick.instrument, direction, entryPrice)).stop;
  const noLevels = levels.stop === null && levels.target === null;
  const frozenContext = sanitizeFrozenContext(payload.analysisContext);
  const analyzePlan = frozenContext !== null && isAnalyzePlan(payload.analysisContext);
  const orderExpiresAt = analyzePlan ? analyzePlanExpiry(payload.analysisContext, activateAt) : expiresAt;
  const cancelPrice = analyzePlan ? levels.target : invalidationPrice;
  if (analyzePlan && levels.target !== null && (direction === "long" ? currentPrice >= levels.target : currentPrice <= levels.target)) {
    throw new Error("Price has already reached this plan's target. Run Analyze again.");
  }
  // pending_manual_entries.instrument references instruments(code); a pair
  // added to the catalog after the last seed migration would otherwise fail
  // the insert with a foreign-key error.
  await query(
    "INSERT INTO instruments(code,display_name,price_precision) VALUES($1,$2,$3) ON CONFLICT(code) DO NOTHING",
    [tick.instrument, displayPair(tick.instrument), precisionFor(tick.instrument)],
  );
  const result = await query<EntryRow>(
    `INSERT INTO pending_manual_entries(
       user_id,instrument,direction,entry_price,entry_order_type,current_price_at_creation,
       expiration_type,expires_at,activate_at,invalidation_price,invalidation_side,last_observed_price,last_observed_at,stop_price,target_price,metadata
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$16,$9,$10,$11,$12,$13,$14,jsonb_build_object('priceSource',$15::text,'createdFrom','chart','orderReferencePrice',$11::numeric,'frozenContext',$17::jsonb,'noLevels',$18::boolean,'sizingStop',$19::numeric,'execution',CASE WHEN $16::timestamptz IS NULL THEN 'submitting' ELSE 'scheduled' END,'tradeStyle',$20::text,'planTags',$21::jsonb,'initialRiskPlan',$22::jsonb,'riskReportingVersion',1,'reportingBrokerAccountId',$23::text,'plannedNetRewardUsd',$24::numeric,'sizeChoice',$25::jsonb))
     RETURNING ${SELECT_FIELDS}`,
    [userId, tick.instrument, direction, entryPrice, inferPendingOrderType(direction, entryPrice, orderReferencePrice), currentPrice,
      orderExpiresAt ? "time" : "none", orderExpiresAt, cancelPrice,
      cancelPrice === null ? null : invalidationSide(cancelPrice, orderReferencePrice), orderReferencePrice, tick.time, levels.stop, levels.target, tick.source, activateAt, frozenContext,
      noLevels, sizingStop,
      // Day or swing (held for days), chosen on the ticket; lets the journal and
      // weekly review score the two styles separately.
      payload.tradeStyle === "swing" ? "swing" : "day",
      planTagsOf(payload.planTags), initialRiskPlan === null ? null : JSON.stringify(initialRiskPlan), oandaAccountIdentity(), reward,
      sizeChoice === null ? null : JSON.stringify(sizeChoice)],
  );
  const entryRow = result.rows[0]!;
  markManualWorkArmed(tick.instrument);
  // Scheduled ("submit after") entry: stay dormant until the activation job runs
  // at activate_at. Do NOT place the OANDA order now, and flag it so the price
  // monitor leaves it alone until it becomes broker-backed.
  if (activateAt) {
    const scheduled = await query<EntryRow>(
      `UPDATE pending_manual_entries SET metadata = metadata || '{"execution":"scheduled"}'::jsonb, updated_at=now()
        WHERE id=$1 RETURNING ${SELECT_FIELDS}`,
      [entryRow.id],
    );
    return serialize(scheduled.rows[0] ?? entryRow);
  }
  // Submit the real (practice-only) OANDA entry order. On rejection the entry is
  // recorded as FAILED with the reason so the user sees why nothing rests at the
  // broker, rather than a silent paper-only fill.
  try {
    const broker = await submitManualEntryToOanda({
      userId,
      clientRequestId: entryRow.id,
      instrument: tick.instrument,
      direction,
      entryOrderType: entryRow.entry_order_type,
      entryPrice,
      ...levels,
      sizingStop,
      gtdTime: orderExpiresAt ? new Date(orderExpiresAt).toISOString() : null,
    });
    const updated = await query<EntryRow>(
      `UPDATE pending_manual_entries SET metadata = metadata || $2::jsonb, updated_at=now()
        WHERE id=$1 RETURNING ${SELECT_FIELDS}`,
      [entryRow.id, JSON.stringify({ execution: "oanda_entry_order", brokerOrderId: broker.orderId, units: broker.units, riskPercent: broker.riskPercent, riskModel: noLevels ? "NO_LEVELS" : "MANUAL_LEVELS" })],
    );
    return serialize(updated.rows[0] ?? entryRow);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 500) : "OANDA submission failed.";
    const failed = await query<EntryRow>(
      `UPDATE pending_manual_entries SET status='FAILED', failure_reason=$2,
              metadata = metadata || '{"execution":"oanda_rejected"}'::jsonb, updated_at=now()
        WHERE id=$1 AND status='PENDING' RETURNING ${SELECT_FIELDS}`,
      [entryRow.id, reason],
    );
    return serialize(failed.rows[0] ?? entryRow);
  }
}

export async function editPendingManualEntry(userId: string, id: string, payload: Record<string, unknown>, tick: MarketPriceTick) {
  validateTick(tick);
  return transaction(async (client) => {
    const found = await client.query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, userId]);
    const existing = found.rows[0];
    if (!existing) throw new Error("Pending entry not found.");
    if (existing.status !== "PENDING") throw new Error("Only a pending entry can be edited.");
    if (isNewsEntry(existing.metadata)) throw new Error("A news setup can't be edited. Cancel it and arm a new one.");
    if (existing.instrument !== tick.instrument) throw new Error("No fresh quote is available for this entry.");
    const direction = payload.direction === "long" || payload.direction === "short" ? payload.direction : existing.direction;
    const entryPrice = finitePrice(payload.entryPrice ?? existing.entry_price);
    if (entryPrice === null) throw new Error("Enter a valid entry price.");
    const currentPrice = executablePrice(direction, tick);
    const orderReferencePrice = finitePrice(payload.orderReferencePrice) ?? currentPrice;
    const levels = optionalTradeLevels(payload, direction, entryPrice);
    const requestedExpiresAt = parseExpiresAt(payload.expiresAt);
    // Only a still-dormant scheduled entry can have its submit-after time changed;
    // once it is broker-backed the resting order already exists.
    const stillScheduled = brokerOrderIdOf(existing) === null;
    const activateAt = stillScheduled && payload.activateAt !== undefined
      ? parseActivateAt(payload.activateAt)
      : existing.activate_at;
    if (activateAt && requestedExpiresAt && Date.parse(activateAt) >= Date.parse(requestedExpiresAt)) {
      throw new Error("The submit-after time must be before the expiration.");
    }
    const rawInvalidation = payload.invalidationPrice;
    const requestedInvalidation = rawInvalidation === null || rawInvalidation === undefined || rawInvalidation === "" ? null : finitePrice(rawInvalidation);
    if (rawInvalidation !== null && rawInvalidation !== undefined && rawInvalidation !== "" && requestedInvalidation === null) throw new Error("Enter a valid cancellation price.");
    // An Analyze plan keeps its automatic expiry and target cancel through edits.
    const existingContext = (existing.metadata as Record<string, unknown> | null)?.frozenContext;
    const analyzePlan = isAnalyzePlan(existingContext);
    const expiresAt = analyzePlan ? existing.expires_at ?? analyzePlanExpiry(existingContext, activateAt) : requestedExpiresAt;
    const invalidationPrice = analyzePlan
      ? levels.target
      : requestedInvalidation;
    if (invalidationPrice !== null && (invalidationPrice === currentPrice || invalidationPrice === entryPrice)) throw new Error("Cancellation must differ from the current and entry prices.");
    const entryOrderType = inferPendingOrderType(direction, entryPrice, orderReferencePrice);
    // A resting OANDA order must change with the app, or it fills at the old levels.
    if (brokerOrderIdOf(existing) && direction !== existing.direction) {
      throw new Error("Cancel this order and place a new one to switch direction.");
    }
    // A size changed on the ticket re-sizes the resting order too.
    const requestedSize = payload.size === undefined || payload.size === null ? undefined : parseSizeChoice(payload.size)!;
    const savedSize = savedSizeChoice(existing.metadata as Record<string, unknown> | null);
    const sizeChanged = requestedSize !== undefined && JSON.stringify(requestedSize) !== JSON.stringify(savedSize);
    const brokerChanged = sizeChanged
      || entryPrice !== Number(existing.entry_price)
      || entryOrderType !== existing.entry_order_type
      || levels.stop !== numberOrNull(existing.stop_price)
      || levels.target !== numberOrNull(existing.target_price)
      || (expiresAt === null ? null : Date.parse(expiresAt)) !== (existing.expires_at === null ? null : Date.parse(existing.expires_at));
    const broker = brokerChanged
      ? await replaceRestingBrokerOrder(existing, { entryOrderType, entryPrice, stop: levels.stop, target: levels.target, expiresAt, sizeChoice: requestedSize })
      : null;
    const updated = await client.query<EntryRow>(
      `UPDATE pending_manual_entries SET direction=$3,entry_price=$4,entry_order_type=$5,
         expiration_type=$6,expires_at=$7,invalidation_price=$8,invalidation_side=$9,
         last_observed_price=$10,last_observed_at=$11,stop_price=$12,target_price=$13,activate_at=$14,
         metadata = metadata || $15::jsonb,updated_at=now()
       WHERE id=$1 AND user_id=$2 AND status='PENDING' RETURNING ${SELECT_FIELDS}`,
      [id, userId, direction, entryPrice, entryOrderType, expiresAt ? "time" : "none", expiresAt,
        invalidationPrice, invalidationPrice === null ? null : invalidationSide(invalidationPrice, orderReferencePrice), orderReferencePrice, tick.time, levels.stop, levels.target, activateAt,
        // A scheduled entry (no resting order yet) still saves the new size for activation.
        JSON.stringify({ ...(broker ?? { noLevels: levels.stop === null && levels.target === null }), ...(requestedSize ? { sizeChoice: requestedSize } : {}) })],
    );
    return serialize(updated.rows[0]!);
  });
}

export function manualEntryUsesBroker(metadata: Record<string, unknown> | null): boolean {
  return Boolean(isNewsEntry(metadata) || metadata?.brokerOrderId || metadata?.brokerTradeId ||
    metadata?.execution === "submitting" || metadata?.execution === "scheduled" ||
    (typeof metadata?.execution === "string" && metadata.execution.startsWith("oanda_")));
}

function brokerOrderIdOf(row: EntryRow): string | null {
  const meta = row.metadata as Record<string, unknown> | null | undefined;
  const id = meta && typeof meta === "object" ? meta.brokerOrderId : null;
  return typeof id === "string" && id ? id : null;
}

function brokerTradeIdOf(row: EntryRow): string | null {
  const meta = row.metadata as Record<string, unknown> | null | undefined;
  const id = meta && typeof meta === "object" ? meta.brokerTradeId : null;
  return typeof id === "string" && id ? id : null;
}

/**
 * Whether this pair already holds the other direction for this user: "open"
 * for an open manual, strategy or imported position, "pending" for a resting
 * or in-flight manual order, else null. Same-direction trades may stack; the
 * account has hedging off, so opposite ones would net at the broker.
 */
async function oppositeDirectionOnPair(userId: string, instrument: string, direction: PendingManualEntryDirection): Promise<"open" | "pending" | null> {
  const other = direction === "long" ? "short" : "long";
  const result = await query<{ open: boolean; pending: boolean }>(
    `SELECT
       EXISTS (
         SELECT 1 FROM paper_strategy_trades
          WHERE user_id=$1 AND instrument=$2 AND status='open' AND direction=$4
         UNION ALL
         SELECT 1 FROM paper_trades
          WHERE user_id=$1 AND pair=$3 AND status='open' AND direction=$4
       ) AS open,
       EXISTS (
         SELECT 1 FROM pending_manual_entries
          WHERE user_id=$1 AND instrument=$2 AND direction=$4 AND status IN ('PENDING','TRIGGERING')
       ) AS pending`,
    [userId, instrument, instrument.replace("_", "/"), other],
  );
  const row = result.rows[0];
  return row?.open ? "open" : row?.pending ? "pending" : null;
}

export async function cancelPendingManualEntry(userId: string, id: string) {
  const found = await query<EntryRow>(
    `SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND user_id=$2 AND status='PENDING'`,
    [id, userId],
  );
  const entry = found.rows[0];
  if (!entry) throw new Error("The entry already changed state and cannot be cancelled.");
  if (isNewsEntry(entry.metadata)) return cancelNewsLines(userId, entry);
  const brokerOrderId = brokerOrderIdOf(entry);
  if (brokerOrderId) {
    // OANDA is the source of truth. If the resting order already FILLED, the app
    // is stale — the trade is live now, so cancelling is wrong. Reconcile it to an
    // open trade and tell the user to close it instead.
    const state = await getPracticeOrderState(brokerOrderId).catch(() => null);
    if (state?.state === "FILLED" && state.tradeId) {
      await openFilledManualTrade(entry, state.tradeId, state.fillPrice).catch(() => undefined);
      throw new Error("This trade is already active. You need to close the trade instead.");
    }
    // Still resting (or the broker already removed it) — cancel the OANDA order.
    // A broker that already dropped it must not trap the local entry, so failures
    // here are logged, not fatal.
    try {
      await cancelPracticeOrder(brokerOrderId);
    } catch (error) {
      console.error(`[pending-entry] ${id} broker order cancel failed`, error);
    }
  }
  const result = await query<EntryRow>(
    `UPDATE pending_manual_entries SET status='CANCELLED',cancelled_at=now(),updated_at=now()
     WHERE id=$1 AND user_id=$2 AND status='PENDING' RETURNING ${SELECT_FIELDS}`,
    [id, userId],
  );
  if (!result.rows[0]) throw new Error("The entry already changed state and cannot be cancelled.");
  const cancelled = serialize(result.rows[0]);
  await notifyManualEntry({
    userId,
    entryId: cancelled.id,
    instrument: cancelled.instrument,
    event: "cancelled",
  });
  return cancelled;
}

/**
 * Cancelling either line of a news setup takes both down, under the same
 * advisory lock the price monitor claims a side with, so a cancel and a
 * crossing can't interleave.
 */
async function cancelNewsLines(userId: string, entry: EntryRow) {
  if (entry.metadata?.configVersion === 3) {
    const { cancelNewsV3 } = await import("./news-straddle/service.js");
    const rows = await cancelNewsV3(userId, String(entry.metadata.straddleId));
    return rows.find(row => row.id === entry.id) ?? rows[0]!;
  }
  // The news state machine owns cancellation (both sides, under its setup lock).
  const { cancelNewsStraddle } = await import("./news-straddle.js");
  const straddleId = String((entry.metadata as Record<string, unknown>).straddleId ?? "");
  const rows = await cancelNewsStraddle(userId, straddleId);
  return rows.find((row) => row.id === entry.id) ?? rows[0]!;
}

/**
 * Manually close an active trade for a pair. OANDA is the source of truth: if the
 * broker position is already gone (a stop/target hit while the app was stale) the
 * close is refused with a clear message and the app trade is reconciled instead.
 */
export async function closeActiveManualTrade(userId: string, id: string, tick: MarketPriceTick | null) {
  const found = await query<EntryRow>(
    `SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND user_id=$2`,
    [id, userId],
  );
  const entry = found.rows[0];
  if (!entry) throw new Error("Trade not found.");
  if (entry.status !== "TRIGGERED" || !entry.paper_trade_id) throw new Error("This entry is not an active trade.");

  const tradeRow = await query<{ status: string; entry: string; stop: string; direction: PendingManualEntryDirection }>(
    `SELECT status, entry::text AS entry, stop::text AS stop, direction FROM paper_trades WHERE id=$1`,
    [entry.paper_trade_id],
  );
  const trade = tradeRow.rows[0];
  if (!trade || trade.status !== "open") throw new Error("This trade has already been closed.");
  const entryPrice = Number(trade.entry);
  const stopPrice = Number(trade.stop);

  const brokerTradeId = brokerTradeIdOf(entry);
  if (!brokerTradeId && manualEntryUsesBroker(entry.metadata)) {
    throw new Error("Broker trade confirmation is pending. Refresh before closing this trade.");
  }
  if (brokerTradeId) {
    // Confirm it is still open at OANDA before acting on possibly-stale app state.
    const state = await getPracticeTradeState(brokerTradeId).catch(() => null);
    if (!state || state.closed) {
      await reconcileManualOandaOrders().catch(() => undefined);
      throw new Error("This trade has already been closed.");
    }
    await closePracticeTrade(brokerTradeId); // throws on broker rejection
    const after = await getPracticeTradeState(brokerTradeId).catch(() => null);
    const { exit, pl, closedAt } = confirmedManualBrokerClose(after);
    const result = pl > 0 ? "win" : pl < 0 ? "loss" : "breakeven";
    const resultR = manualBrokerCloseResultR({ direction: trade.direction, entry: entryPrice, stop: stopPrice, exit });
    await query(
      `UPDATE paper_trades SET status='closed', result=$2, exit=$3, result_r=$4, paper_pl=$5, closed_at=$6, updated_at=now()
        WHERE id=$1 AND status='open'`,
      [entry.paper_trade_id, result, exit, resultR, pl, closedAt],
    );
    await notifyManualEntry({ userId, entryId: entry.id, instrument: entry.instrument, event: result === "win" ? "won" : result === "loss" ? "lost" : "breakeven", paperTradeId: entry.paper_trade_id });
  } else {
    // Paper-only trade (no broker leg): close at the current executable price.
    if (!tick || !(tick.bid > 0) || !(tick.ask > 0)) throw new Error("A live quote is required to close this trade.");
    const exit = trade.direction === "long" ? tick.bid : tick.ask;
    const resultR = manualBrokerCloseResultR({ direction: trade.direction, entry: entryPrice, stop: stopPrice, exit }) ?? 0;
    const result = resultR > 0 ? "win" : resultR < 0 ? "loss" : "breakeven";
    await query(
      `UPDATE paper_trades SET status='closed', result=$2, exit=$3, result_r=$4, closed_at=now(), updated_at=now()
        WHERE id=$1 AND status='open'`,
      [entry.paper_trade_id, result, exit, resultR],
    );
    await notifyManualEntry({ userId, entryId: entry.id, instrument: entry.instrument, event: result === "win" ? "won" : result === "loss" ? "lost" : "breakeven", paperTradeId: entry.paper_trade_id });
  }
  return { closed: true };
}

export function confirmedManualBrokerClose(state: Awaited<ReturnType<typeof getPracticeTradeState>>) {
  if (!state?.closed || state.averageClosePrice == null || !Number.isFinite(state.averageClosePrice)
    || state.realizedPL == null || !Number.isFinite(state.realizedPL) || !state.closeTime
    || !Number.isFinite(Date.parse(state.closeTime))) {
    throw new Error("OANDA closure details are not confirmed yet. Refresh the position; the journal will update after broker confirmation.");
  }
  return { exit: state.averageClosePrice, pl: state.realizedPL, closedAt: state.closeTime };
}

/**
 * Move, add or remove the stop and target on an active manual trade (dragged
 * on the chart). `undefined` keeps a level, null removes it. Each level must
 * sit on its own side of the price the trade would close at now. OANDA-backed
 * trades change the broker's own SL/TP first, so the app never shows a level
 * the broker does not hold. paper_trades.stop is the 1R reference and follows
 * the stop while it still sits on the losing side of entry. The paper resolver
 * uses the entry's optional levels to decide whether to close a simulated trade.
 */
export async function updateActiveManualTradeLevels(userId: string, id: string, payload: Record<string, unknown>, tick: MarketPriceTick) {
  validateTick(tick);
  const found = await query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND user_id=$2`, [id, userId]);
  const entry = found.rows[0];
  if (!entry) throw new Error("Trade not found.");
  if (entry.status !== "TRIGGERED" || !entry.paper_trade_id) throw new Error("This entry is not an active trade.");
  if (entry.instrument !== tick.instrument) throw new Error("No fresh quote is available for this trade.");
  const tradeRow = await query<{ status: string }>("SELECT status FROM paper_trades WHERE id=$1", [entry.paper_trade_id]);
  if (tradeRow.rows[0]?.status !== "open") throw new Error("This trade has already been closed.");

  const precision = precisionFor(entry.instrument);
  const read = (raw: unknown, label: string): number | null | undefined => {
    if (raw === undefined) return undefined;
    if (raw === null || raw === "") return null;
    const price = finitePrice(raw);
    if (price === null) throw new Error(`Enter a valid ${label} price.`);
    return Number(price.toFixed(precision));
  };
  const currentStop = numberOrNull(entry.stop_price);
  const currentTarget = numberOrNull(entry.target_price);
  const requestedStop = read(payload.stopPrice, "stop");
  const requestedTarget = read(payload.targetPrice, "target");
  const stop = requestedStop === undefined ? currentStop : requestedStop;
  const target = requestedTarget === undefined ? currentTarget : requestedTarget;

  // The price this trade would close at right now: bid for a long, ask for a short.
  const exit = entry.direction === "long" ? tick.bid : tick.ask;
  if (stop !== null && (entry.direction === "long" ? stop >= exit : stop <= exit)) {
    throw new Error(`The stop must be ${entry.direction === "long" ? "below" : "above"} the current price.`);
  }
  if (target !== null && (entry.direction === "long" ? target <= exit : target >= exit)) {
    throw new Error(`The target must be ${entry.direction === "long" ? "above" : "below"} the current price.`);
  }

  const brokerTradeId = brokerTradeIdOf(entry);
  if (!brokerTradeId && manualEntryUsesBroker(entry.metadata)) {
    throw new Error("Broker trade confirmation is pending. Refresh before changing protection.");
  }
  if (brokerTradeId) {
    const state = await getPracticeTradeState(brokerTradeId).catch(() => null);
    if (!state || state.closed) {
      await reconcileManualOandaOrders().catch(() => undefined);
      throw new Error("This trade has already been closed.");
    }
    // Send only what changed; cancelling an order the trade lacks is rejected.
    await setPracticeTradeLevels(brokerTradeId, entry.instrument, {
      ...(stop !== currentStop ? { stop } : {}),
      ...(target !== currentTarget ? { target } : {}),
    });
  }

  const noLevels = stop === null && target === null;
  const updated = await transaction(async (client) => {
    const result = await client.query<EntryRow>(
      `UPDATE pending_manual_entries SET stop_price=$3,target_price=$4,
         metadata = metadata || jsonb_build_object('noLevels', $5::boolean, 'levelsEditedAt', now()),
         updated_at=now()
       WHERE id=$1 AND user_id=$2 AND status='TRIGGERED' RETURNING ${SELECT_FIELDS}`,
      [id, userId, stop, target, noLevels],
    );
    if (!brokerTradeId && !noLevels) {
      await client.query(
        "UPDATE paper_trades SET stop=COALESCE($2,stop),target=COALESCE($3,target),updated_at=now() WHERE id=$1 AND status='open'",
        [entry.paper_trade_id, stop, target],
      );
    } else if (brokerTradeId && stop !== null) {
      // R follows the stop the trade holds now, so a stop moved further out
      // is measured as the bigger risk it is. A stop at or past entry risks
      // nothing, so the last stop that did stays the 1R reference.
      await client.query(
        `UPDATE paper_trades SET stop=$2,updated_at=now()
          WHERE id=$1 AND status='open'
            AND CASE direction WHEN 'long' THEN $2::numeric < entry ELSE $2::numeric > entry END`,
        [entry.paper_trade_id, stop],
      );
    }
    return result.rows[0];
  });
  if (!updated) throw new Error("The trade changed state while saving. Refresh and try again.");
  return serialize(updated);
}

/** Result R from the actual broker exit against the manual entry/stop geometry. */
export function manualBrokerCloseResultR(input: {
  direction: PendingManualEntryDirection;
  entry: number;
  stop: number;
  exit: number;
}) {
  const risk = Math.abs(input.entry - input.stop);
  if (!(risk > 0) || !Number.isFinite(input.exit)) return null;
  const reward = input.direction === "long" ? input.exit - input.entry : input.entry - input.exit;
  return Number((reward / risk).toFixed(4));
}

function crossingProgress(previous: number, current: number, level: number) {
  if (previous === current) return 0;
  const progress = (level - previous) / (current - previous);
  return progress >= 0 && progress <= 1 ? progress : 0;
}

export async function calculateManualTradeRisk(instrument: MajorInstrument, direction: PendingManualEntryDirection, entry: number) {
  const candles = await getCandles(instrument as never, "H1", 64);
  if (candles.status.state !== "connected") throw new Error("OANDA H1 candles are unavailable for stop calculation.");
  const complete = candles.data.candles.filter((candle) => candle.complete);
  const atr = calculateAtrValues(complete, 14).at(-1);
  if (atr === null || atr === undefined || !Number.isFinite(atr) || atr <= 0) throw new Error("A trustworthy H1 ATR14 stop could not be calculated.");
  const precision = precisionFor(instrument);
  const rounded = (value: number) => Number(value.toFixed(precision));
  const stop = rounded(direction === "long" ? entry - atr : entry + atr);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) throw new Error("The calculated stop distance is invalid.");
  const target = rounded(direction === "long" ? entry + 2 * risk : entry - 2 * risk);
  return { stop, target, atr14: atr, rewardRisk: 2, model: "H1_ATR14_1R" };
}

async function finalizeTriggeredEntry(id: string) {
  try {
    const found = await query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 AND status='TRIGGERING'`, [id]);
    const entry = found.rows[0];
    if (!entry || entry.trigger_price === null) return;
    if (manualEntryUsesBroker(entry.metadata)) return;
    const triggerPrice = Number(entry.trigger_price);
    const storedStop = numberOrNull(entry.stop_price);
    const storedTarget = numberOrNull(entry.target_price);
    const hasSingleLevel = (storedStop === null) !== (storedTarget === null);
    const hasStoredLevels = storedStop !== null && storedTarget !== null && (entry.direction === "long"
      ? storedStop < triggerPrice && storedTarget > triggerPrice
      : storedStop > triggerPrice && storedTarget < triggerPrice);
    const risk = hasStoredLevels
      ? { stop: storedStop!, target: storedTarget!, atr14: null, rewardRisk: Math.abs(storedTarget! - triggerPrice) / Math.abs(triggerPrice - storedStop!), model: "MANUAL_LEVELS" }
      : await calculateManualTradeRisk(entry.instrument, entry.direction, triggerPrice);
    // The journal needs a sizing stop and a target placeholder even when
    // either executable level is absent on the entry itself.
    const noLevels = storedStop === null && storedTarget === null && entry.metadata?.noLevels === true;
    const stop = hasSingleLevel ? storedStop : noLevels ? null : risk.stop;
    const target = hasSingleLevel ? storedTarget : noLevels ? null : risk.target;
    const triggered = await transaction(async (client) => {
      const locked = await client.query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 FOR UPDATE`, [id]);
      if (locked.rows[0]?.status !== "TRIGGERING") return null;
      const trade = await client.query<{ id: string }>(
        `INSERT INTO paper_trades(user_id,legacy_id,origin,pair,direction,status,result,opened_at,entry,stop,target,reason,notes)
         VALUES($1,$2,'manual',$3,$4,'open','open',$5,$6,$7,$8,'Pending manual entry triggered',$9)
         ON CONFLICT(user_id,legacy_id) DO UPDATE SET updated_at=paper_trades.updated_at RETURNING id`,
        [entry.user_id, `pending-entry:${entry.id}`, entry.instrument.replace("_", "/"), entry.direction, entry.triggered_at,
          triggerPrice, stop ?? risk.stop, target ?? risk.target, `Backend OANDA-price trigger. Risk model ${risk.model}. Broker execution not submitted.`],
      );
      await client.query(
        `UPDATE pending_manual_entries SET status='TRIGGERED',stop_price=$2,target_price=$3,paper_trade_id=$4,
           metadata=metadata || $5::jsonb,updated_at=now() WHERE id=$1 AND status='TRIGGERING'`,
        [id, stop, target, trade.rows[0]!.id, JSON.stringify({ riskModel: noLevels ? "NO_LEVELS" : hasSingleLevel ? "MANUAL_LEVELS" : risk.model, atr14: risk.atr14, rewardRisk: hasSingleLevel || noLevels ? null : risk.rewardRisk, execution: "simulated_paper" })],
      );
      return trade.rows[0]!.id;
    });
    if (triggered) {
      await notifyManualEntry({
        userId: entry.user_id,
        entryId: entry.id,
        instrument: entry.instrument,
        event: "triggered",
        paperTradeId: triggered,
      });
    }
  } catch (error) {
    console.error(`[pending-entry] ${id} finalization failed`, error);
    await query(
      "UPDATE pending_manual_entries SET status='FAILED',failure_reason=$2,updated_at=now() WHERE id=$1 AND status='TRIGGERING'",
      [id, error instanceof Error ? error.message.slice(0, 500) : "Pending-entry trigger failed."],
    );
    const failed = await query<{ user_id: string; instrument: MajorInstrument }>(
      "SELECT user_id,instrument FROM pending_manual_entries WHERE id=$1",
      [id],
    );
    if (failed.rows[0]) {
      await notifyManualEntry({
        userId: failed.rows[0].user_id,
        entryId: id,
        instrument: failed.rows[0].instrument,
        event: "failed",
      });
    }
  }
}

/**
 * Which pairs have anything for the per-tick monitor to do: a PENDING manual
 * entry or an open manual paper trade. The tick loop used to open a database
 * transaction for every pair several times a second even when nothing was
 * armed. This cached set lets it skip those pairs.
 *
 * The set is a superset (it ignores the scheduled/news/broker filters the
 * real queries apply), refreshed by one query at most every ARMED_REFRESH_MS,
 * and creation paths mark their pair at once so a new entry is never skipped
 * while a refresh is in flight. If the refresh fails, every pair is checked.
 */
const ARMED_REFRESH_MS = 2_000;
const ARMED_PIN_MS = 10_000;
let armedInstruments: Set<string> | null = null;
let armedLoadedAt = 0;
let armedRefresh: Promise<void> | null = null;
const armedPins = new Map<string, number>();

export function markManualWorkArmed(instrument: string) {
  armedPins.set(instrument, Date.now());
  armedInstruments?.add(instrument);
}

export async function hasArmedManualWork(instrument: string): Promise<boolean> {
  if (Date.now() - armedLoadedAt >= ARMED_REFRESH_MS) {
    armedRefresh ??= query<{ instrument: string }>(
      `SELECT instrument FROM pending_manual_entries WHERE status='PENDING'
       UNION
       SELECT replace(pair,'/','_') FROM paper_trades WHERE origin='manual' AND status='open'`,
    )
      .then((result) => { armedInstruments = new Set(result.rows.map((row) => row.instrument)); })
      .catch((error) => { armedInstruments = null; console.error("[pending-entry] armed-pair refresh failed; checking every pair", error); })
      .finally(() => { armedLoadedAt = Date.now(); armedRefresh = null; });
    await armedRefresh;
  }
  const pinnedAt = armedPins.get(instrument);
  if (pinnedAt !== undefined) {
    if (Date.now() - pinnedAt < ARMED_PIN_MS) return true;
    armedPins.delete(instrument);
  }
  return armedInstruments === null || armedInstruments.has(instrument);
}

export async function evaluatePendingManualEntries(tick: MarketPriceTick) {
  if (!(tick.bid > 0) || !(tick.ask > 0)) return { changed: 0 };
  const { claimed, toCancel, terminal } = await transaction(async (client) => {
    const pending = await client.query<EntryRow>(
      `SELECT ${SELECT_FIELDS} FROM pending_manual_entries
       WHERE instrument=$1 AND status='PENDING'
         -- Scheduled ("submit after") entries wait for the activation job; the
         -- monitor must not paper-trigger them before they are broker-backed.
         AND COALESCE(metadata->>'execution','') NOT IN ('scheduled','submitting')
         -- News-mode lines are watched by news-straddle.ts.
         AND ${NOT_NEWS}
       ORDER BY created_at FOR UPDATE SKIP LOCKED`,
      [tick.instrument],
    );
    const claimed: string[] = [];
    // Broker order ids to cancel after the transaction — never call OANDA while
    // holding row locks.
    const toCancel: string[] = [];
    const terminal: Array<{ entry: EntryRow; event: "expired" | "invalidated" }> = [];
    const tickTime = Number.isFinite(Date.parse(tick.time)) ? new Date(tick.time) : new Date();
    for (const row of pending.rows) {
      const price = executablePrice(row.direction, tick);
      // An OANDA-backed entry: the broker owns the trigger, fill, SL and TP, so
      // this monitor must NOT open a paper trade for it. It still watches the
      // user's "cancel if price reaches" and expiry to pull the resting order.
      const brokerOrderId = brokerOrderIdOf(row);
      // Once price has reached a broker order's entry it may already be filled
      // at OANDA; the reconciler (every 8s) records that. Until it does, a
      // cancel level must not be applied, or a fast fill-then-target (an
      // Analyze plan's cancel level is its target) would be marked cancelled.
      const entryTouched = brokerOrderId !== null && (row.metadata as Record<string, unknown> | null)?.entryTouched === true;
      const event = decidePendingManualEntryEvent({
        entryOrderType: row.entry_order_type,
        entryPrice: Number(row.entry_price),
        invalidationPrice: entryTouched ? null : numberOrNull(row.invalidation_price),
        invalidationSide: row.invalidation_side,
        previousPrice: Number(row.last_observed_price ?? row.current_price_at_creation),
        currentPrice: price,
        expiresAt: row.expires_at,
        tickTime,
      });
      if (event === "expired") {
        await client.query("UPDATE pending_manual_entries SET status='EXPIRED',updated_at=now(),last_observed_price=$2,last_observed_at=$3 WHERE id=$1 AND status='PENDING'", [row.id, price, tickTime]);
        if (brokerOrderId) toCancel.push(brokerOrderId);
        terminal.push({ entry: row, event: "expired" });
        continue;
      }
      if (event === "invalidation") {
        await client.query("UPDATE pending_manual_entries SET status='INVALIDATED',cancelled_at=$2,last_observed_price=$3,last_observed_at=$2,updated_at=now() WHERE id=$1 AND status='PENDING'", [row.id, tickTime, price]);
        if (brokerOrderId) toCancel.push(brokerOrderId);
        terminal.push({ entry: row, event: "invalidated" });
      } else if (event === "entry" && !brokerOrderId && !manualEntryUsesBroker(row.metadata)) {
        const updated = await client.query("UPDATE pending_manual_entries SET status='TRIGGERING',trigger_price=$2,triggered_at=$3,last_observed_price=$2,last_observed_at=$3,updated_at=now() WHERE id=$1 AND status='PENDING' RETURNING id", [row.id, price, tickTime]);
        if (updated.rows[0]) claimed.push(row.id);
      } else if (event === "entry" && brokerOrderId && !entryTouched) {
        // An OANDA-backed entry whose level was hit: the broker fills it, so
        // only record the observation and that the entry was reached.
        await client.query(
          `UPDATE pending_manual_entries SET last_observed_price=$2,last_observed_at=$3,metadata = metadata || '{"entryTouched":true}'::jsonb,updated_at=now()
            WHERE id=$1 AND status='PENDING'`,
          [row.id, price, tickTime],
        );
      } else {
        // A plain "hold", or an entry already recorded as reached.
        await client.query("UPDATE pending_manual_entries SET last_observed_price=$2,last_observed_at=$3,updated_at=now() WHERE id=$1 AND status='PENDING'", [row.id, price, tickTime]);
      }
    }
    return { claimed, toCancel, terminal };
  });
  for (const item of terminal) {
    await notifyManualEntry({
      userId: item.entry.user_id,
      entryId: item.entry.id,
      instrument: item.entry.instrument,
      event: item.event,
    });
  }
  for (const orderId of toCancel) {
    try {
      await cancelPracticeOrder(orderId);
    } catch (error) {
      console.error(`[pending-entry] broker order ${orderId} cancel failed`, error);
    }
  }
  for (const id of claimed) await finalizeTriggeredEntry(id);
  return { changed: claimed.length + toCancel.length };
}

/** Resume entries claimed immediately before a process restart. */
export async function recoverTriggeringManualEntries() {
  const rows = await query<{ id: string }>(`SELECT id FROM pending_manual_entries WHERE status='TRIGGERING' AND ${NOT_NEWS} ORDER BY updated_at`);
  for (const row of rows.rows) await finalizeTriggeredEntry(row.id);
  return rows.rowCount;
}

/**
 * Close an open manual trade once price reaches its stop or target. Manual
 * trades are opened by finalizeTriggeredEntry but were never resolved, so they
 * hung on "open" forever with no result. This marks the outcome from the level
 * that was hit (paper fill at the level), giving a definite win/loss and R.
 * OANDA-backed trades let the broker's own SL/TP square the position; this
 * covers the paper trades that have no broker leg.
 */
export async function resolveOpenManualTrades(tick: MarketPriceTick) {
  if (!(tick.bid > 0) || !(tick.ask > 0)) return { closed: 0 };
  const pair = tick.instrument.replace("_", "/");
  const closed = await transaction(async (client) => {
    // OANDA-backed trades (their entry carries a brokerTradeId) are squared by
    // the broker's own SL/TP and mirrored back by reconcileManualOandaOrders —
    // this paper resolver only closes trades that have no broker leg.
    const open = await client.query<{ id: string; user_id: string; direction: PendingManualEntryDirection; entry: string; risk_stop: string; stop: string | null; target: string | null }>(
      `SELECT t.id, t.user_id, t.direction, t.entry::text AS entry, t.stop::text AS risk_stop,
              (CASE WHEN e.id IS NULL THEN t.stop ELSE e.stop_price END)::text AS stop,
              (CASE WHEN e.id IS NULL THEN t.target ELSE e.target_price END)::text AS target
         FROM paper_trades t
         LEFT JOIN pending_manual_entries e ON e.paper_trade_id = t.id
        WHERE t.origin='manual' AND t.status='open' AND t.pair=$1
          AND t.entry IS NOT NULL AND t.stop IS NOT NULL AND t.target IS NOT NULL
          AND (e.metadata->>'brokerTradeId') IS NULL
          AND (e.metadata->>'brokerOrderId') IS NULL
          AND COALESCE(e.metadata->>'execution','') IN ('','simulated_paper')
          -- No SL/TP chosen: its stored levels are only a sizing reference.
          AND COALESCE(e.metadata->>'noLevels','false') <> 'true'
        FOR UPDATE OF t SKIP LOCKED`,
      [pair],
    );
    const events: Array<{ id: string; userId: string; result: "win" | "loss" }> = [];
    for (const row of open.rows) {
      const entry = Number(row.entry), stop = numberOrNull(row.stop), target = numberOrNull(row.target);
      // Exit at the price you could actually close on: bid for a long, ask for a short.
      const exitQuote = row.direction === "long" ? tick.bid : tick.ask;
      let hit: { exit: number; result: "win" | "loss" } | null = null;
      if (row.direction === "long") {
        if (stop !== null && exitQuote <= stop) hit = { exit: stop, result: "loss" };
        else if (target !== null && exitQuote >= target) hit = { exit: target, result: "win" };
      } else {
        if (stop !== null && exitQuote >= stop) hit = { exit: stop, result: "loss" };
        else if (target !== null && exitQuote <= target) hit = { exit: target, result: "win" };
      }
      if (!hit) continue;
      const risk = Math.abs(entry - Number(row.risk_stop));
      const reward = row.direction === "long" ? hit.exit - entry : entry - hit.exit;
      const resultR = risk > 0 ? Number((reward / risk).toFixed(4)) : 0;
      await client.query(
        `UPDATE paper_trades SET status='closed', result=$2, exit=$3, result_r=$4, closed_at=now(), updated_at=now()
          WHERE id=$1 AND status='open'`,
        [row.id, hit.result, hit.exit, resultR],
      );
      events.push({ id: row.id, userId: row.user_id, result: hit.result });
    }
    return events;
  });
  for (const event of closed) {
    await notifyManualEntry({
      userId: event.userId,
      entryId: event.id,
      instrument: tick.instrument,
      event: event.result === "win" ? "won" : "lost",
      paperTradeId: event.id,
    });
  }
  return { closed: closed.length };
}

/** Open the app-side trade for a manual OANDA order that just filled. */
async function openFilledManualTrade(entry: EntryRow, brokerTradeId: string, fillPrice: number | null) {
  const state = await getPracticeTradeState(brokerTradeId).catch(() => null);
  const openPrice = state?.entryPrice ?? fillPrice ?? Number(entry.entry_price);
  // Missing broker levels are represented only as references in paper_trades.
  const meta = entry.metadata as Record<string, unknown> | null;
  const activeStop = numberOrNull(entry.stop_price);
  const activeTarget = numberOrNull(entry.target_price);
  const sizingStop = meta?.sizingStop === undefined || meta.sizingStop === null ? null : numberOrNull(String(meta.sizingStop));
  const stop = activeStop ?? sizingStop ?? openPrice;
  const target = activeTarget ?? openPrice;
  markManualWorkArmed(entry.instrument);
  const opened = await transaction(async (client) => {
    const locked = await client.query<EntryRow>(`SELECT ${SELECT_FIELDS} FROM pending_manual_entries WHERE id=$1 FOR UPDATE`, [entry.id]);
    if (locked.rows[0]?.status !== "PENDING") return null;
    const trade = await client.query<{ id: string }>(
      `INSERT INTO paper_trades(user_id,legacy_id,origin,pair,direction,status,result,opened_at,entry,stop,target,reason,notes)
       VALUES($1,$2,'manual',$3,$4,'open','open',now(),$5,$6,$7,'Manual OANDA order filled',$8)
       ON CONFLICT(user_id,legacy_id) DO UPDATE SET updated_at=paper_trades.updated_at RETURNING id`,
      [entry.user_id, `pending-entry:${entry.id}`, entry.instrument.replace("_", "/"), entry.direction,
        openPrice, stop, target, `Filled from OANDA order; broker trade ${brokerTradeId} @ ${openPrice}.`],
    );
    await client.query(
      `UPDATE pending_manual_entries
          SET status='TRIGGERED', trigger_price=$2, triggered_at=now(), paper_trade_id=$3,
              metadata = metadata || jsonb_build_object('brokerTradeId', $4::text, 'execution', 'oanda_filled'),
              updated_at=now()
        WHERE id=$1 AND status='PENDING'`,
      [entry.id, openPrice, trade.rows[0]!.id, brokerTradeId],
    );
    return trade.rows[0]!.id;
  });
  if (opened) {
    const digits = entry.instrument.includes("JPY") ? 3 : 5;
    await notifyManualEntry({
      userId: entry.user_id,
      entryId: entry.id,
      instrument: entry.instrument,
      event: "triggered",
      paperTradeId: opened,
      message: `${entry.direction === "long" ? "Long" : "Short"} filled at ${openPrice.toFixed(digits)}. Stop ${activeStop?.toFixed(digits) ?? "not set"}, target ${activeTarget?.toFixed(digits) ?? "not set"}.`,
    });
  }
}

/**
 * Mirror manual OANDA orders back into the app: a resting order that filled
 * becomes an open trade (so it shows in the app with the broker's live P&L), a
 * cancelled/expired order closes the entry, and a broker position that has since
 * closed squares the app trade. Runs on a short interval from the server.
 */
export async function reconcileManualOandaOrders() {
  let filled = 0, cancelled = 0, closedTrades = 0;

  // 1) Resting orders → detect fill or cancellation.
  const resting = await query<EntryRow>(
    `SELECT ${SELECT_FIELDS} FROM pending_manual_entries
      WHERE status='PENDING' AND metadata->>'brokerOrderId' IS NOT NULL`,
  );
  for (const entry of resting.rows) {
    const orderId = brokerOrderIdOf(entry);
    if (!orderId) continue;
    try {
      const state = await getPracticeOrderState(orderId);
      if (!state) continue;
      if (state.state === "FILLED" && state.tradeId) {
        await openFilledManualTrade(entry, state.tradeId, state.fillPrice);
        filled += 1;
      } else if (state.state === "CANCELLED") {
        // OANDA cancelled it, not the app (an app cancel already left PENDING):
        // keep why, so the entry and its notification can say so.
        const units = Number(entry.metadata?.units);
        const reason = state.cancelReason ? `OANDA cancelled the order. ${brokerReasonText(state.cancelReason, Number.isFinite(units) ? units : null)}` : null;
        const cancelledEntry = await query<{ id: string }>(
          // Only if this is still the entry's order: an edit replaces the order
          // (cancelling the old id) and stores the new id under the same row lock.
          `UPDATE pending_manual_entries SET status='CANCELLED',cancelled_at=now(),updated_at=now(),
                  failure_reason=COALESCE($3, failure_reason),
                  metadata = metadata || jsonb_build_object('brokerCancelReason', $4::text)
            WHERE id=$1 AND status='PENDING' AND metadata->>'brokerOrderId'=$2 RETURNING id`,
          [entry.id, orderId, reason, state.cancelReason ?? null],
        );
        if (cancelledEntry.rows[0]) {
          cancelled += 1;
          await notifyManualEntry({
            userId: entry.user_id,
            entryId: entry.id,
            instrument: entry.instrument,
            event: "cancelled",
            ...(reason ? { message: reason } : {}),
          });
        }
      }
    } catch (error) {
      console.error(`[pending-entry] reconcile order ${orderId} failed`, error);
    }
  }

  // 2) Open trades with a broker leg → square the app trade once OANDA closes it.
  const open = await query<{ id: string; user_id: string; pair: string; direction: PendingManualEntryDirection; entry: string; stop: string; broker_trade_id: string }>(
    `SELECT t.id, t.user_id, t.pair, t.direction, t.entry::text AS entry, t.stop::text AS stop, e.metadata->>'brokerTradeId' AS broker_trade_id
       FROM paper_trades t
       JOIN pending_manual_entries e ON e.paper_trade_id = t.id
      WHERE t.origin='manual' AND t.status='open' AND e.metadata->>'brokerTradeId' IS NOT NULL`,
  );
  for (const row of open.rows) {
    try {
      const state = await getPracticeTradeState(row.broker_trade_id);
      if (!state?.closed) continue;
      const entry = Number(row.entry);
      const exit = state.averageClosePrice ?? entry;
      const pl = state.realizedPL ?? 0;
      const result = pl > 0 ? "win" : pl < 0 ? "loss" : "breakeven";
      const resultR = manualBrokerCloseResultR({ direction: row.direction, entry, stop: Number(row.stop), exit });
      const updated = await query<{ id: string }>(
        `UPDATE paper_trades SET status='closed', result=$2, exit=$3, result_r=$4, paper_pl=$5, closed_at=$6, updated_at=now()
          WHERE id=$1 AND status='open' RETURNING id`,
        [row.id, result, exit, resultR, state.realizedPL, state.closeTime ?? new Date().toISOString()],
      );
      if (updated.rows[0]) {
        closedTrades += 1;
        await notifyManualEntry({
          userId: row.user_id,
          entryId: row.id,
          instrument: row.pair.replace("/", "_"),
          event: result === "win" ? "won" : result === "loss" ? "lost" : "breakeven",
          paperTradeId: row.id,
        });
      }
    } catch (error) {
      console.error(`[pending-entry] reconcile trade ${row.broker_trade_id} failed`, error);
    }
  }

  return { filled, cancelled, closedTrades };
}

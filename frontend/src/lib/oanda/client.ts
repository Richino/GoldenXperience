import { CANDLE_ALIGNMENT, candleAligned } from "../strategy/candle-clock";
import {
  createMockCandles,
  formatPair,
  mockAccount,
  mockOpenPositions,
  mockPrices,
} from "@/lib/mock-data";
import type {
  AccountSummary,
  AccountBalanceHistoryPoint,
  CandleSeries,
  ConnectionStatus,
  HomeCurrencyConversion,
  MajorInstrument,
  OpenPosition,
  PriceQuote,
} from "@/types/forex";
import { precisionFor } from "@/lib/instruments/catalog";

const PRACTICE_URL = "https://api-fxpractice.oanda.com";
const LIVE_URL = "https://api-fxtrade.oanda.com";

interface OandaConfig {
  accountId: string;
  token: string;
  environment: "practice" | "live";
  baseUrl: string;
  timeoutMs: number;
}

interface OandaAccountResponse {
  account: {
    id: string;
    alias?: string;
    currency: string;
    balance: string;
    NAV: string;
    unrealizedPL: string;
    marginUsed: string;
    marginAvailable: string;
    openTradeCount: number;
    hedgingEnabled: boolean;
  };
}

interface OandaTransactionsResponse {
  pages?: string[];
  transactions?: Array<{
    id: string;
    time: string;
    type: string;
    accountBalance?: string;
    /** The original order this fill or cancellation resolved. */
    orderID?: string;
    price?: string;
    pl?: string;
    financing?: string;
    tradeOpened?: {
      tradeID?: string;
      halfSpreadCost?: string;
      guaranteedExecutionFee?: string;
    };
    tradesClosed?: Array<{
      tradeID?: string;
      price?: string;
      realizedPL?: string;
      financing?: string;
    }>;
    commission?: string;
    guaranteedExecutionFee?: string;
    halfSpreadCost?: string;
    /** Why an ORDER_CANCEL happened, e.g. INSUFFICIENT_MARGIN or CLIENT_REQUEST. */
    reason?: string;
  }>;
}

type OandaOrderFillTransaction = {
  id?: string;
  price?: string;
  commission?: string;
  guaranteedExecutionFee?: string;
  halfSpreadCost?: string;
  tradeOpened?: {
    tradeID?: string;
    price?: string;
    guaranteedExecutionFee?: string;
    halfSpreadCost?: string;
  };
  /** The book the order filled against. */
  fullPrice?: { bids?: Array<{ price?: string }>; asks?: Array<{ price?: string }> };
};

interface OandaClosedTradesResponse {
  trades?: Array<{
    id: string;
    instrument: MajorInstrument;
    price: string;
    initialUnits: string;
    openTime: string;
    closeTime?: string;
    averageClosePrice?: string;
    realizedPL?: string;
  }>;
}

/** A broker-confirmed closed Practice trade, including OANDA's own trade id. */
export type ClosedPracticeTrade = {
  brokerTradeId: string;
  instrument: MajorInstrument;
  direction: "long" | "short";
  openedAt: string;
  closedAt: string;
  entry: number;
  exit: number;
  realizedPL: number | null;
};

interface OandaPricingResponse {
  homeConversions?: Array<{ currency: string; accountGain: string; accountLoss: string }>;
  prices: Array<{
    instrument: MajorInstrument;
    time: string;
    status: string;
    closeoutBid: string;
    closeoutAsk: string;
    bids?: Array<{ price: string }>;
    asks?: Array<{ price: string }>;
  }>;
}

interface OandaOpenTradesResponse {
  trades: Array<{
    id: string;
    instrument: MajorInstrument;
    price: string;
    openTime: string;
    currentUnits: string;
    unrealizedPL: string;
    stopLossOrder?: { price?: string };
  }>;
}

type OandaOrderResponse = {
  orderCreateTransaction?: { id?: string };
  orderFillTransaction?: OandaOrderFillTransaction;
  // OANDA answers 201 for an order it accepted AND immediately cancelled — an
  // INSUFFICIENT_MARGIN rejection arrives as a success status carrying this
  // transaction. Reading only the create/fill transactions made a rejected
  // order indistinguishable from a filled one.
  orderCancelTransaction?: { id?: string; reason?: string };
  /** On a replace, the broker accepted then cancelled the replacement itself. */
  replacingOrderCancelTransaction?: { id?: string; reason?: string };
};

interface OandaCandlesResponse {
  instrument: MajorInstrument;
  granularity: string;
  candles: Array<{
    time: string;
    volume: number;
    complete: boolean;
    mid?: { o: string; h: string; l: string; c: string };
    bid?: { o: string; h: string; l: string; c: string };
    ask?: { o: string; h: string; l: string; c: string };
  }>;
}

export type ResearchCandle = { time: string; volume: number; complete: boolean; mid: { open: number; high: number; low: number; close: number }; bid: { open: number; high: number; low: number; close: number }; ask: { open: number; high: number; low: number; close: number } };

export class OandaRequestError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "OandaRequestError";
  }
}

function getConfig(): OandaConfig | null {
  const accountId = process.env.OANDA_ACCOUNT_ID?.trim();
  const token =
    process.env.OANDA_API_KEY?.trim() || process.env.OANDA_API_TOKEN?.trim();

  if (!accountId || !token) {
    return null;
  }

  const environment =
    process.env.OANDA_ENVIRONMENT === "live" ? "live" : "practice";
  const parsedTimeout = Number(process.env.OANDA_REQUEST_TIMEOUT_MS);

  return {
    accountId,
    token,
    environment,
    baseUrl: environment === "practice" ? PRACTICE_URL : LIVE_URL,
    timeoutMs:
      Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? parsedTimeout
        : 8_000,
  };
}

async function requestOanda<T>(path: string, options: { method?: "GET" | "POST" | "PUT"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const config = getConfig();

  if (!config) {
    throw new OandaRequestError("OANDA credentials are not configured.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);

  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
      signal: options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal,
    });

    if (!response.ok) {
      const body = (await response.text()).slice(0, 240);
      throw new OandaRequestError(
        `OANDA returned ${response.status}${body ? `: ${body}` : ""}`,
        response.status,
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof OandaRequestError) {
      throw error;
    }

    const message =
      error instanceof Error && error.name === "AbortError"
        ? "OANDA request timed out."
        : "OANDA could not be reached.";
    throw new OandaRequestError(message);
  } finally {
    clearTimeout(timeout);
  }
}

/** Non-secret account identity for binding reporting evidence across rotations. */
export function oandaAccountIdentity() { return getConfig()?.accountId ?? null; }

/** Shared authenticated transport for account-scoped practice strategy operations. */
export async function requestPracticeAccount<T>(suffix: string, options: { method?: "GET" | "POST" | "PUT"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const config = getConfig();
  if (!config || config.environment !== "practice") throw new OandaRequestError("News execution is locked to a configured OANDA practice account.");
  if (!suffix.startsWith("/") || suffix.includes("://") || suffix.includes("..")) throw new OandaRequestError("Invalid account API path.");
  return requestOanda<T>(`/v3/accounts/${encodeURIComponent(config.accountId)}${suffix}`, options);
}

export type PracticeMarketOrder = {
  instrument: MajorInstrument;
  direction: "long" | "short";
  units: number;
  stop: number;
  target: number;
  clientRequestId: string;
  /** Worst acceptable fill price; the order is cancelled rather than filled beyond it (slippage cap). */
  priceBound?: number;
  /** Client id set on the trade the order opens, so it can be found again by that id. */
  tradeClientId?: string;
};

export function signedPracticeUnits(direction: "long" | "short", units: number) {
  const absoluteUnits = Math.floor(Math.abs(units));
  return direction === "long" ? absoluteUnits : -absoluteUnits;
}

export async function submitPracticeMarketOrder(order: PracticeMarketOrder) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  const units = Math.floor(Math.abs(order.units));
  if (!Number.isFinite(units) || units < 1) throw new OandaRequestError("Calculated practice order size is invalid.");
  const precision = precisionFor(order.instrument);
  const response = await requestOanda<OandaOrderResponse>(`/v3/accounts/${encodeURIComponent(config.accountId)}/orders`, {
    method: "POST",
    body: {
      order: {
        type: "MARKET",
        instrument: order.instrument,
        units: String(signedPracticeUnits(order.direction, units)),
        timeInForce: "FOK",
        positionFill: "DEFAULT",
        stopLossOnFill: { price: order.stop.toFixed(precision), timeInForce: "GTC" },
        takeProfitOnFill: { price: order.target.toFixed(precision), timeInForce: "GTC" },
        clientExtensions: { id: `gx-${order.clientRequestId}`, tag: "goldenxperience-practice" },
        ...(order.priceBound !== undefined ? { priceBound: order.priceBound.toFixed(precision) } : {}),
        ...(order.tradeClientId ? { tradeClientExtensions: { id: order.tradeClientId, tag: "goldenxperience-practice" } } : {}),
      },
    },
  });
  return {
    orderId: response.orderCreateTransaction?.id ?? response.orderFillTransaction?.id ?? null,
    tradeId: response.orderFillTransaction?.tradeOpened?.tradeID ?? null,
    fillPrice: response.orderFillTransaction?.price ? Number(response.orderFillTransaction.price) : null,
    // OANDA reports this from the actual order-fill ledger, in the account's
    // home currency. It is not a quote-time or strategy spread estimate.
    entryHalfSpreadCost: transactionNumberOrNull(response.orderFillTransaction?.tradeOpened?.halfSpreadCost ?? response.orderFillTransaction?.halfSpreadCost),
    entryCommission: transactionNumberOrNull(response.orderFillTransaction?.commission),
    entryGuaranteedExecutionFee: transactionNumberOrNull(response.orderFillTransaction?.tradeOpened?.guaranteedExecutionFee ?? response.orderFillTransaction?.guaranteedExecutionFee),
    /** Set when the broker refused the order. A live order never carries one. */
    cancelReason: response.orderCancelTransaction?.reason ?? null,
  };
}

export type PracticeNewsMarketOrder = {
  instrument: MajorInstrument;
  direction: "long" | "short";
  units: number;
  /** Stop distance in price units, measured by OANDA from the actual fill. */
  stopDistance: number;
  /** Provisional take-profit price; moved to fill ± target once the fill is known. */
  target: number;
  /** Worst acceptable fill; OANDA cancels the order (BOUNDS_VIOLATION) rather than fill beyond it. */
  priceBound: number;
  clientRequestId: string;
  tradeClientId: string;
};

/**
 * A news breakout entry: market, fill-or-kill, bounded by `priceBound`, with
 * the stop set as a distance so it sits the chosen pips from the real fill
 * rather than from the line that triggered it. Practice account only.
 */
export async function submitPracticeNewsMarketOrder(order: PracticeNewsMarketOrder) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  const units = Math.floor(Math.abs(order.units));
  if (!Number.isFinite(units) || units < 1) throw new OandaRequestError("Calculated practice order size is invalid.");
  if (!(order.stopDistance > 0)) throw new OandaRequestError("The stop distance is invalid.");
  const precision = precisionFor(order.instrument);
  const response = await requestOanda<OandaOrderResponse>(`/v3/accounts/${encodeURIComponent(config.accountId)}/orders`, {
    method: "POST",
    body: {
      order: {
        type: "MARKET",
        instrument: order.instrument,
        units: String(signedPracticeUnits(order.direction, units)),
        timeInForce: "FOK",
        positionFill: "DEFAULT",
        priceBound: order.priceBound.toFixed(precision),
        stopLossOnFill: { distance: order.stopDistance.toFixed(precision), timeInForce: "GTC" },
        takeProfitOnFill: { price: order.target.toFixed(precision), timeInForce: "GTC" },
        clientExtensions: { id: `gx-${order.clientRequestId}`.slice(0, 127), tag: "goldenxperience-news" },
        tradeClientExtensions: { id: order.tradeClientId.slice(0, 127), tag: "goldenxperience-news" },
      },
    },
  });
  const fill = response.orderFillTransaction;
  const bestBid = transactionNumberOrNull(fill?.fullPrice?.bids?.[0]?.price);
  const bestAsk = transactionNumberOrNull(fill?.fullPrice?.asks?.[0]?.price);
  return {
    orderId: response.orderCreateTransaction?.id ?? fill?.id ?? null,
    tradeId: fill?.tradeOpened?.tradeID ?? null,
    fillPrice: fill?.price ? Number(fill.price) : null,
    /** Bid/ask OANDA filled against, when it reported them. */
    fillSpread: bestBid !== null && bestAsk !== null && bestAsk >= bestBid ? bestAsk - bestBid : null,
    cancelReason: response.orderCancelTransaction?.reason ?? null,
  };
}

export type PracticeTradeEntryCosts = {
  halfSpreadCost: number | null;
  commission: number | null;
  guaranteedExecutionFee: number | null;
};

export type PracticeOrderFillCost = PracticeTradeEntryCosts & { brokerTradeId: string };

function orderFillCostsFromTransactions(transactions: NonNullable<OandaTransactionsResponse["transactions"]>): PracticeOrderFillCost[] {
  return transactions.flatMap((transaction) => {
    const tradeId = transaction.type === "ORDER_FILL" ? transaction.tradeOpened?.tradeID : null;
    if (!tradeId) return [];
    return [{
      // OANDA's JSON examples use string IDs, but some SDK/proxy paths expose
      // them as numbers. The database stores IDs as text, so normalize before
      // matching a historical ledger fill.
      brokerTradeId: String(tradeId),
      halfSpreadCost: transactionNumberOrNull(transaction.tradeOpened?.halfSpreadCost ?? transaction.halfSpreadCost),
      commission: transactionNumberOrNull(transaction.commission),
      guaranteedExecutionFee: transactionNumberOrNull(transaction.tradeOpened?.guaranteedExecutionFee ?? transaction.guaranteedExecutionFee),
    }];
  });
}

/**
 * Read recent immutable ORDER_FILL ledger pages once, then let callers match
 * a trade by `tradeOpened.tradeID`. This is the only safe historical backfill:
 * it preserves OANDA's fill-time account-currency cost and never derives a
 * value from a later quote.
 */
export async function getRecentPracticeOrderFillCosts(pageCount?: number): Promise<PracticeOrderFillCost[]> {
  const config = getConfig();
  if (!config) return [];
  const accountPath = `/v3/accounts/${encodeURIComponent(config.accountId)}`;
  const index = await requestOanda<OandaTransactionsResponse>(`${accountPath}/transactions?pageSize=1000`);
  const allPagePaths = index.pages ?? [];
  const pagePaths = (pageCount === undefined ? allPagePaths : allPagePaths.slice(0, Math.max(1, pageCount))).map((page) => {
    const url = new URL(page, config.baseUrl);
    if (url.origin !== config.baseUrl) throw new OandaRequestError("OANDA returned an unexpected transaction page.");
    return `${url.pathname}${url.search}`;
  });
  // This is only used by a maintenance backfill. Keep the broker polite while
  // still allowing accounts with more than five ledger pages to be complete.
  const pages: OandaTransactionsResponse[] = [];
  for (let offset = 0; offset < pagePaths.length; offset += 3) {
    pages.push(...await Promise.all(pagePaths.slice(offset, offset + 3).map((page) => requestOanda<OandaTransactionsResponse>(page))));
  }
  if (!pages.length) pages.push(index);
  return orderFillCostsFromTransactions(pages.flatMap((page) => page.transactions ?? []));
}

/** All fill costs after a known OANDA transaction ID, including newer pages
 * that a stale transaction index can omit. */
export async function getPracticeOrderFillCostsSince(transactionId: string): Promise<PracticeOrderFillCost[]> {
  const config = getConfig();
  if (!config || !/^\d+$/.test(transactionId)) return [];
  const response = await requestOanda<OandaTransactionsResponse>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/transactions/sinceid?id=${encodeURIComponent(transactionId)}`,
  );
  return orderFillCostsFromTransactions(response.transactions ?? []);
}

export type PracticeEntryOrder = {
  instrument: MajorInstrument;
  direction: "long" | "short";
  /** STOP for a break beyond the price, LIMIT for a pullback to it. */
  kind: "STOP" | "LIMIT";
  entryPrice: number;
  units: number;
  /** Null sends no stop-loss / take-profit: the trade runs until closed by hand. */
  stop: number | null;
  target: number | null;
  clientRequestId: string;
  /** RFC3339 expiry for a GTD order; omit for good-till-cancelled. */
  gtdTime?: string | null;
};

/**
 * Place a real (practice-only) pending entry order — a STOP or LIMIT resting at
 * `entryPrice` with a stop-loss and take-profit attached. OANDA holds it in its
 * pending orders and fills it natively, so a manual pending entry becomes a
 * genuine broker order rather than a simulated paper fill.
 */
export async function submitPracticeEntryOrder(order: PracticeEntryOrder) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  const response = await requestOanda<OandaOrderResponse>(`/v3/accounts/${encodeURIComponent(config.accountId)}/orders`, {
    method: "POST",
    body: { order: practiceEntryOrderBody(order) },
  });
  return {
    /** The resting order's id — cancel it with cancelPracticeOrder. */
    orderId: response.orderCreateTransaction?.id ?? null,
    /** Set only if it filled immediately (price already through the level). */
    tradeId: response.orderFillTransaction?.tradeOpened?.tradeID ?? null,
    fillPrice: response.orderFillTransaction?.price ? Number(response.orderFillTransaction.price) : null,
    /** Set when the broker refused or cancelled the order. */
    cancelReason: response.orderCancelTransaction?.reason ?? null,
  };
}

/**
 * Replace a resting practice entry order: OANDA cancels it and creates the new
 * one in a single request. The replacement has a NEW order id, which the caller
 * must store. A rejected replacement throws and leaves the original resting.
 */
export async function replacePracticeEntryOrder(orderId: string, order: PracticeEntryOrder) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  if (!orderId) throw new OandaRequestError("Broker order identifier is unavailable.");
  const response = await requestOanda<OandaOrderResponse>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/orders/${encodeURIComponent(orderId)}`,
    { method: "PUT", body: { order: practiceEntryOrderBody(order) } },
  );
  return {
    orderId: response.orderCreateTransaction?.id ?? null,
    tradeId: response.orderFillTransaction?.tradeOpened?.tradeID ?? null,
    fillPrice: response.orderFillTransaction?.price ? Number(response.orderFillTransaction.price) : null,
    // orderCancelTransaction here is the ORIGINAL order being replaced; only a
    // cancel of the replacement itself means the broker refused the change.
    cancelReason: response.replacingOrderCancelTransaction?.reason ?? null,
  };
}

function practiceEntryOrderBody(order: PracticeEntryOrder) {
  const units = Math.floor(Math.abs(order.units));
  if (!Number.isFinite(units) || units < 1) throw new OandaRequestError("Calculated practice order size is invalid.");
  const precision = precisionFor(order.instrument);
  return {
    type: order.kind,
    instrument: order.instrument,
    units: String(signedPracticeUnits(order.direction, units)),
    price: order.entryPrice.toFixed(precision),
    timeInForce: order.gtdTime ? "GTD" : "GTC",
    ...(order.gtdTime ? { gtdTime: order.gtdTime } : {}),
    positionFill: "DEFAULT",
    ...(order.stop !== null ? { stopLossOnFill: { price: order.stop.toFixed(precision), timeInForce: "GTC" } } : {}),
    ...(order.target !== null ? { takeProfitOnFill: { price: order.target.toFixed(precision), timeInForce: "GTC" } } : {}),
    clientExtensions: { id: `gx-${order.clientRequestId}`.slice(0, 127), tag: "goldenxperience-manual" },
  };
}

/** Cancel a resting practice order by its OANDA order id. */
export async function cancelPracticeOrder(orderId: string) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  if (!orderId) throw new OandaRequestError("Broker order identifier is unavailable.");
  const response = await requestOanda<{ orderCancelTransaction?: { id?: string } }>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/orders/${encodeURIComponent(orderId)}/cancel`,
    { method: "PUT" },
  );
  return response.orderCancelTransaction?.id ?? null;
}

export function confirmedPracticeCloseFill(response: {
  orderFillTransaction?: { id?: string };
  orderCreateTransaction?: { id?: string };
  orderCancelTransaction?: { reason?: string };
  orderRejectTransaction?: { rejectReason?: string };
}) {
  const reason = response.orderCancelTransaction?.reason ?? response.orderRejectTransaction?.rejectReason;
  if (reason === "FIFO_VIOLATION") {
    throw new OandaRequestError("OANDA rejected this close: close the oldest position for this pair first (FIFO). The position remains open.");
  }
  if (response.orderCancelTransaction || response.orderRejectTransaction || !response.orderFillTransaction?.id) {
    throw new OandaRequestError(`OANDA did not confirm a closing fill${reason ? `: ${reason}` : ""}. Refresh the position before retrying.`);
  }
  return response.orderFillTransaction.id;
}

export async function closePracticeTrade(brokerTradeId: string) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  if (!brokerTradeId) throw new OandaRequestError("Broker trade identifier is unavailable.");
  const response = await requestOanda<Parameters<typeof confirmedPracticeCloseFill>[0]>(`/v3/accounts/${encodeURIComponent(config.accountId)}/trades/${encodeURIComponent(brokerTradeId)}/close`, {
    method: "PUT",
    body: { units: "ALL" },
  });
  return confirmedPracticeCloseFill(response);
}

/**
 * Set, move or remove the stop-loss / take-profit on an open practice trade.
 * A price places or replaces that order, null cancels it, and a key left out
 * is not touched (OANDA rejects cancelling an order the trade does not have).
 */
export async function setPracticeTradeLevels(
  brokerTradeId: string,
  instrument: MajorInstrument,
  levels: { stop?: number | null; target?: number | null },
) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  if (config.environment !== "practice") throw new OandaRequestError("Automatic execution is locked to OANDA practice accounts.");
  if (!brokerTradeId) throw new OandaRequestError("Broker trade identifier is unavailable.");
  const precision = precisionFor(instrument);
  const order = (price: number | null) => (price === null ? null : { price: price.toFixed(precision), timeInForce: "GTC" });
  const body: Record<string, unknown> = {};
  if (levels.stop !== undefined) body.stopLoss = order(levels.stop);
  if (levels.target !== undefined) body.takeProfit = order(levels.target);
  if (Object.keys(body).length === 0) return;
  await requestOanda<unknown>(`/v3/accounts/${encodeURIComponent(config.accountId)}/trades/${encodeURIComponent(brokerTradeId)}/orders`, {
    method: "PUT",
    body,
  });
}

export interface PracticeTradeState {
  /** Only present on a direct broker read, never inferred from a closed ledger event. */
  instrument?: string;
  unrealizedPL?: number | null;
  /** OANDA reports OPEN, CLOSED or CLOSE_WHEN_TRADEABLE. */
  state: string;
  closed: boolean;
  /** Price the position actually closed at, averaged over its closing fills. */
  averageClosePrice: number | null;
  /** Cash the broker actually booked, in the account currency. */
  realizedPL: number | null;
  closeTime: string | null;
  entryPrice: number | null;
  initialUnits: number | null;
  openTime: string | null;
  /** OANDA ledger transaction that opened this trade. */
  openTransactionId: string | null;
  financing: number | null;
}

function transactionNumberOrNull(value: string | undefined) {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Resolve a closed trade from OANDA's immutable transaction ledger. OANDA can
 * remove a terminal trade from /trades/:id; its closing fill remains the
 * authoritative source for the actual exit, P/L, and close time.
 */
export function practiceTradeStateFromTransactions(
  brokerTradeId: string,
  transactions: NonNullable<OandaTransactionsResponse["transactions"]>,
): PracticeTradeState | null {
  for (const transaction of [...transactions].reverse()) {
    const closed = transaction.tradesClosed?.find((trade) => trade.tradeID === brokerTradeId);
    if (!closed) continue;
    return {
      state: "CLOSED",
      closed: true,
      averageClosePrice: transactionNumberOrNull(closed.price ?? transaction.price),
      realizedPL: transactionNumberOrNull(closed.realizedPL ?? transaction.pl),
      closeTime: transaction.time ?? null,
      entryPrice: null,
      initialUnits: null,
      openTime: null,
      openTransactionId: null,
      financing: transactionNumberOrNull(closed.financing ?? transaction.financing),
    };
  }
  return null;
}

async function getPracticeTradeStateFromTransactions(config: OandaConfig, brokerTradeId: string) {
  const response = await requestOanda<OandaTransactionsResponse>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/transactions/sinceid?id=${encodeURIComponent(brokerTradeId)}`,
  );
  return practiceTradeStateFromTransactions(brokerTradeId, response.transactions ?? []);
}

/**
 * The broker's own record of a trade it executed.
 *
 * This is the authority on whether a position is still open and what it earned.
 * Reading it beats inferring an outcome from candles: the broker knows the
 * moment its own stop or take-profit fills, and it reports the price it filled
 * at rather than the level the order was resting on — which differ by whatever
 * the market gapped or slipped.
 */
export async function getPracticeTradeState(brokerTradeId: string): Promise<PracticeTradeState | null> {
  const config = getConfig();
  if (!config || !brokerTradeId) return null;

  let response: {
    trade?: {
      state?: string;
      instrument?: string;
      unrealizedPL?: string;
      averageClosePrice?: string;
      realizedPL?: string;
      closeTime?: string;
      price?: string;
      initialUnits?: string;
      openTime?: string;
      openTransactionID?: string;
      financing?: string;
    };
  };
  try {
    response = await requestOanda<typeof response>(`/v3/accounts/${encodeURIComponent(config.accountId)}/trades/${encodeURIComponent(brokerTradeId)}`);
  } catch (error) {
    if (error instanceof OandaRequestError && error.status === 404) {
      return getPracticeTradeStateFromTransactions(config, brokerTradeId);
    }
    throw error;
  }

  const trade = response.trade;
  if (!trade?.state) return null;

  return {
    state: trade.state,
    instrument: trade.instrument,
    unrealizedPL: transactionNumberOrNull(trade.unrealizedPL),
    closed: trade.state === "CLOSED",
    averageClosePrice: transactionNumberOrNull(trade.averageClosePrice),
    realizedPL: transactionNumberOrNull(trade.realizedPL),
    closeTime: trade.closeTime ?? null,
    entryPrice: transactionNumberOrNull(trade.price),
    initialUnits: transactionNumberOrNull(trade.initialUnits),
    openTime: trade.openTime ?? null,
    openTransactionId: trade.openTransactionID ?? null,
    financing: transactionNumberOrNull(trade.financing),
  };
}

export interface PracticeOrderState {
  /** OANDA reports PENDING, FILLED, TRIGGERED or CANCELLED. */
  state: string;
  /** The trade the order opened, set once it FILLED. */
  tradeId: string | null;
  /** Price the order filled at, when known. */
  fillPrice: number | null;
  /** OANDA's reason for a CANCELLED order (e.g. INSUFFICIENT_MARGIN), when known. */
  cancelReason?: string | null;
}

/**
 * Resolve a terminal order event from OANDA's immutable transaction ledger.
 * OANDA can remove a filled/cancelled pending order from the order endpoint,
 * but its fill/cancel transaction remains and names the original order ID.
 */
export function practiceOrderStateFromTransactions(
  orderId: string,
  transactions: NonNullable<OandaTransactionsResponse["transactions"]>,
): PracticeOrderState | null {
  for (const transaction of [...transactions].reverse()) {
    if (transaction.orderID !== orderId) continue;
    if (transaction.type === "ORDER_FILL") {
      const fillPrice = transaction.price !== undefined && Number.isFinite(Number(transaction.price))
        ? Number(transaction.price)
        : null;
      return {
        state: "FILLED",
        tradeId: transaction.tradeOpened?.tradeID ?? null,
        fillPrice,
      };
    }
    if (transaction.type === "ORDER_CANCEL") {
      return { state: "CANCELLED", tradeId: null, fillPrice: null, cancelReason: transaction.reason ?? null };
    }
  }
  return null;
}

async function getPracticeOrderStateFromTransactions(config: OandaConfig, orderId: string) {
  const response = await requestOanda<OandaTransactionsResponse>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/transactions/sinceid?id=${encodeURIComponent(orderId)}`,
  );
  return practiceOrderStateFromTransactions(orderId, response.transactions ?? []);
}

/**
 * The broker's state for a resting entry order — used to mirror a manual OANDA
 * order back into the app: PENDING while it waits, FILLED (with a trade id) once
 * price reaches it, CANCELLED if it was pulled or expired.
 */
export async function getPracticeOrderState(orderId: string): Promise<PracticeOrderState | null> {
  const config = getConfig();
  if (!config || !orderId) return null;
  type OrderBody = { state?: string; tradeOpenedID?: string; fillingTransactionID?: string; cancellingTransactionID?: string; price?: string };
  let response: { order?: OrderBody };
  try {
    response = await requestOanda<{ order?: OrderBody }>(`/v3/accounts/${encodeURIComponent(config.accountId)}/orders/${encodeURIComponent(orderId)}`);
  } catch (error) {
    // A terminal order may no longer be available from /orders/:id. Its ledger
    // event is authoritative and is the only safe source for deciding whether
    // to open the app-side trade or mark the entry cancelled.
    if (error instanceof OandaRequestError && error.status === 404) {
      return getPracticeOrderStateFromTransactions(config, orderId);
    }
    throw error;
  }
  const order = response.order;
  if (!order?.state) return null;
  const fillPrice = order.price !== undefined && Number.isFinite(Number(order.price)) ? Number(order.price) : null;
  // A cancelled order names the transaction that cancelled it; that carries
  // OANDA's reason. Best effort: the state stands even if the lookup fails.
  let cancelReason: string | null = null;
  if (order.state === "CANCELLED" && order.cancellingTransactionID) {
    cancelReason = await requestOanda<{ transaction?: { reason?: string } }>(
      `/v3/accounts/${encodeURIComponent(config.accountId)}/transactions/${encodeURIComponent(order.cancellingTransactionID)}`,
    ).then((result) => result.transaction?.reason ?? null, () => null);
  }
  return {
    state: order.state,
    tradeId: order.tradeOpenedID ?? null,
    fillPrice,
    cancelReason,
  };
}

/** Per-instrument margin rates (0.02 = 50:1) for the account. Empty if the lookup fails. */
export async function getInstrumentMarginRates(instruments: string[]): Promise<Record<string, number>> {
  const config = getConfig();
  if (!config || !instruments.length) return {};
  const response = await requestOanda<{ instruments?: Array<{ name: string; marginRate?: string }> }>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/instruments?instruments=${instruments.map(encodeURIComponent).join(",")}`,
  ).catch(() => null);
  return Object.fromEntries((response?.instruments ?? []).flatMap((item) => {
    const rate = Number(item.marginRate);
    return Number.isFinite(rate) && rate > 0 ? [[item.name, rate]] : [];
  }));
}

/**
 * Look an order up by the client id GX gave it ("gx-…"). Used after a lost
 * response: the order either exists (and says whether it filled) or the
 * broker never received it (null). Never used to decide to resend.
 */
export async function getPracticeOrderByClientId(clientId: string): Promise<(PracticeOrderState & { cancelReason: string | null }) | null> {
  const config = getConfig();
  if (!config || !clientId) return null;
  try {
    const response = await requestOanda<{ order?: { state?: string; tradeOpenedID?: string; price?: string; cancellingTransactionID?: string } }>(
      `/v3/accounts/${encodeURIComponent(config.accountId)}/orders/@${encodeURIComponent(clientId)}`,
    );
    const order = response.order;
    if (!order?.state) return null;
    return {
      state: order.state,
      tradeId: order.tradeOpenedID ?? null,
      fillPrice: transactionNumberOrNull(order.price),
      cancelReason: order.state === "CANCELLED" ? "CANCELLED" : null,
    };
  } catch (error) {
    if (error instanceof OandaRequestError && error.status === 404) return null;
    throw error;
  }
}

export interface PracticeTradeProtection {
  state: string;
  instrument: string | null;
  currentUnits: number | null;
  entryPrice: number | null;
  openTime: string | null;
  /** Resting stop-loss price, null when the broker holds none. */
  stopLoss: number | null;
  takeProfit: number | null;
  realizedPL: number | null;
  averageClosePrice: number | null;
  closeTime: string | null;
}

/** A trade with the protective orders the broker actually holds on it. */
export async function getPracticeTradeProtection(tradeSpecifier: string): Promise<PracticeTradeProtection | null> {
  const config = getConfig();
  if (!config || !tradeSpecifier) return null;
  type Order = { price?: string; state?: string };
  let response: { trade?: { state?: string; instrument?: string; currentUnits?: string; price?: string; openTime?: string; realizedPL?: string; averageClosePrice?: string; closeTime?: string; stopLossOrder?: Order; takeProfitOrder?: Order } };
  try {
    response = await requestOanda<typeof response>(`/v3/accounts/${encodeURIComponent(config.accountId)}/trades/${encodeURIComponent(tradeSpecifier).replace(/^%40/, "@")}`);
  } catch (error) {
    if (error instanceof OandaRequestError && error.status === 404) return null;
    throw error;
  }
  const trade = response.trade;
  if (!trade?.state) return null;
  const resting = (order?: Order) => (order && (order.state === undefined || order.state === "PENDING") ? transactionNumberOrNull(order.price) : null);
  return {
    state: trade.state,
    instrument: trade.instrument ?? null,
    currentUnits: transactionNumberOrNull(trade.currentUnits),
    entryPrice: transactionNumberOrNull(trade.price),
    openTime: trade.openTime ?? null,
    stopLoss: resting(trade.stopLossOrder),
    takeProfit: resting(trade.takeProfitOrder),
    realizedPL: transactionNumberOrNull(trade.realizedPL),
    averageClosePrice: transactionNumberOrNull(trade.averageClosePrice),
    closeTime: trade.closeTime ?? null,
  };
}

/** Instruments with an open trade on the account, straight from the broker (no demo fallback). */
export async function getPracticeOpenTradeInstruments(): Promise<string[]> {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  const response = await requestOanda<OandaOpenTradesResponse>(`/v3/accounts/${encodeURIComponent(config.accountId)}/openTrades`);
  return [...new Set(response.trades.map((trade) => trade.instrument))];
}

/** "practice", "live", or null when OANDA is not configured. */
export function oandaEnvironment() {
  return getConfig()?.environment ?? null;
}

function buildStatus(
  state: ConnectionStatus["state"],
  message: string,
): ConnectionStatus {
  const config = getConfig();
  const environment = config?.environment ?? "practice";

  return {
    state,
    source: state === "connected" ? "oanda" : "mock",
    environment,
    label:
      state === "connected"
        ? `OANDA ${environment === "practice" ? "Practice" : "Live"}`
        : state === "not_configured"
          ? "Demo data"
          : "OANDA unavailable",
    message,
    checkedAt: new Date().toISOString(),
  };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown OANDA error.";
}

export function isOandaConfigured() {
  return getConfig() !== null;
}

/** Live account discovery; never substitute the static demo universe on failure. */
export async function getSupportedForexInstruments(signal?: AbortSignal) {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  const response = await requestOanda<{ instruments: Array<{ name: string; type: string; pipLocation: number; displayPrecision: number }> }>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/instruments`, { signal },
  );
  return response.instruments.filter(i => i.type === "CURRENCY" && /^[A-Z]{3}_[A-Z]{3}$/.test(i.name));
}

export async function getAccountSummary(): Promise<{
  data: AccountSummary;
  status: ConnectionStatus;
}> {
  const config = getConfig();

  if (!config) {
    return {
      data: mockAccount,
      status: buildStatus(
        "not_configured",
        "Add server-side practice credentials to replace demo account data.",
      ),
    };
  }

  try {
    const response = await requestOanda<OandaAccountResponse>(
      `/v3/accounts/${encodeURIComponent(config.accountId)}/summary`,
    );
    const account = response.account;

    return {
      data: {
        id: account.id,
        alias: account.alias || "OANDA practice",
        currency: account.currency,
        balance: Number(account.balance),
        nav: Number(account.NAV),
        unrealizedPL: Number(account.unrealizedPL),
        marginUsed: Number.isFinite(Number(account.marginUsed)) ? Number(account.marginUsed) : 0,
        marginAvailable: Number(account.marginAvailable),
        openTradeCount: account.openTradeCount,
        hedgingEnabled: account.hedgingEnabled,
        source: "oanda",
      },
      status: buildStatus("connected", "Practice account data is live."),
    };
  } catch (error) {
    return {
      data: mockAccount,
      status: buildStatus("error", errorMessage(error)),
    };
  }
}

/** Account and per-trade cash values from one broker response, never mixed polls. */
export async function getAccountSnapshot() {
  const config = getConfig();
  if (!config) throw new OandaRequestError("OANDA credentials are not configured.");
  const { account } = await requestOanda<OandaAccountResponse & { account: {
    lastTransactionID: string;
    trades: OandaOpenTradesResponse["trades"];
    orders: Array<{ id: string; price?: string; instrument?: string }>;
  } }>(`/v3/accounts/${encodeURIComponent(config.accountId)}`);
  const checkedAt = new Date().toISOString();
  const data: AccountSummary = {
    id: account.id, alias: account.alias || "OANDA practice", currency: account.currency,
    balance: Number(account.balance), nav: Number(account.NAV), unrealizedPL: Number(account.unrealizedPL),
    marginUsed: Number(account.marginUsed), marginAvailable: Number(account.marginAvailable),
    openTradeCount: account.openTradeCount, hedgingEnabled: account.hedgingEnabled, source: "oanda",
  };
  if (![data.balance, data.nav, data.unrealizedPL, data.marginUsed, data.marginAvailable].every(Number.isFinite) || !Array.isArray(account.trades)) {
    throw new OandaRequestError("Incomplete broker account snapshot.");
  }
  // Resting orders' pairs are priced too, so their TP / SL can show money in
  // the account currency before they fill (a USD/CHF order needs CHF's rate).
  const pricedInstruments = [...new Set([
    ...account.trades.map(trade => trade.instrument),
    ...(account.orders ?? []).flatMap(order => order.instrument ? [order.instrument] : []),
  ])];
  const pricing = pricedInstruments.length
    ? await getPricing(pricedInstruments, { includeHomeConversions: true })
    : null;
  if (account.trades.length && pricing && pricing.status.state !== "connected") throw new OandaRequestError("Position pricing unavailable.");
  const prices = new Map(pricing?.data.map(quote => [quote.instrument, quote]));
  const positions: OpenPosition[] = account.trades.map(trade => {
    const units = Number(trade.currentUnits);
    const quote = prices.get(trade.instrument);
    const stopId = (trade as typeof trade & { stopLossOrderID?: string }).stopLossOrderID;
    return {
      id: trade.id, instrument: trade.instrument, pair: formatPair(trade.instrument),
      direction: units >= 0 ? "long" : "short", units: Math.abs(units), entryPrice: Number(trade.price),
      stopPrice: stopId ? Number(account.orders?.find(order => order.id === stopId)?.price) || null : null,
      currentPrice: quote?.mid ?? Number(trade.price), currentBid: quote?.bid ?? null, currentAsk: quote?.ask ?? null,
      unrealizedPL: Number(trade.unrealizedPL), openedAt: trade.openTime, source: "oanda",
    };
  });
  if (positions.length !== data.openTradeCount || positions.some(position => ![position.units, position.entryPrice, position.unrealizedPL].every(Number.isFinite))) {
    throw new OandaRequestError("Incomplete broker position snapshot.");
  }
  return { data, positions, homeConversions: pricing?.homeConversions ?? {}, checkedAt, lastTransactionID: account.lastTransactionID, status: buildStatus("connected", "Account and positions updated together.") };
}

/**
 * Returns real balance movements from OANDA's transaction ledger.
 *
 * The dashboard used to add internal `paper_pl` estimates backwards from the
 * broker's current NAV. That made the plotted amounts look authoritative even
 * when broker fills, financing, or manual transactions did not equal those
 * estimates. Each point below is an actual OANDA-reported account balance.
 */
export async function getAccountBalanceHistory(options: { signal?: AbortSignal } = {}): Promise<{
  data: AccountBalanceHistoryPoint[];
  status: ConnectionStatus;
}> {
  const config = getConfig();
  if (!config) {
    return {
      data: [],
      status: buildStatus("not_configured", "Add server-side practice credentials to load broker account history."),
    };
  }

  try {
    const accountPath = `/v3/accounts/${encodeURIComponent(config.accountId)}`;
    // OANDA can default to a recent window; request the full chart horizon.
    const historyEnd = Date.now();
    const query = new URLSearchParams({
      pageSize: "1000",
      from: new Date(historyEnd - 365 * 24 * 60 * 60_000).toISOString(),
      to: new Date(historyEnd).toISOString(),
    });
    const index = await requestOanda<OandaTransactionsResponse>(`${accountPath}/transactions?${query}`, options);
    const pagePaths = (index.pages ?? []).map((page) => {
      const url = new URL(page, config.baseUrl);
      if (url.origin !== config.baseUrl) throw new OandaRequestError("OANDA returned an unexpected transaction page.");
      return `${url.pathname}${url.search}`;
    });
    const pages: OandaTransactionsResponse[] = [];
    for (let offset = 0; offset < pagePaths.length; offset += 5) {
      pages.push(...await Promise.all(
        pagePaths.slice(offset, offset + 5).map((page) => requestOanda<OandaTransactionsResponse>(page, options)),
      ));
    }
    if (!pagePaths.length) pages.push(index);
    const transactions = pages
      .flatMap((page) => page.transactions ?? [])
      .map((transaction) => ({ ...transaction, balance: Number(transaction.accountBalance) }))
      .filter((transaction) => Number.isFinite(transaction.balance) && Number.isFinite(new Date(transaction.time).getTime()))
      .sort((left, right) => new Date(left.time).getTime() - new Date(right.time).getTime() || Number(left.id) - Number(right.id));

    let precedingBalance: number | null = null;
    const data: AccountBalanceHistoryPoint[] = [];
    for (const transaction of transactions) {
      const change = precedingBalance === null ? 0 : transaction.balance - precedingBalance;
      precedingBalance = transaction.balance;
      // Account configuration and order creation events commonly repeat the
      // same balance; drawing them would fabricate flat "trades" in the chart.
      if (Math.abs(change) < 0.000_001) continue;
      data.push({
        id: transaction.id,
        time: transaction.time,
        balance: transaction.balance,
        change,
        type: transaction.type,
      });
    }

    return { data, status: buildStatus("connected", "Practice account history is live.") };
  } catch (error) {
    return {
      data: [],
      status: buildStatus("error", errorMessage(error)),
    };
  }
}

/**
 * Retrieves the broker's closed Practice trades rather than inferring trades
 * from account-balance movements. This is intentionally read-only; callers
 * can reconcile only rows that GoldenXperience did not place itself.
 */
export async function getClosedPracticeTrades(): Promise<ClosedPracticeTrade[]> {
  const config = getConfig();
  if (!config || config.environment !== "practice") return [];

  const response = await requestOanda<OandaClosedTradesResponse>(
    `/v3/accounts/${encodeURIComponent(config.accountId)}/trades?state=CLOSED&count=500`,
  );

  return (response.trades ?? [])
    .map((trade) => {
      const entry = Number(trade.price);
      const exit = Number(trade.averageClosePrice);
      const units = Number(trade.initialUnits);
      const openedAt = new Date(trade.openTime).toISOString();
      const closedAt = trade.closeTime ? new Date(trade.closeTime).toISOString() : null;
      if (
        !trade.id ||
        !trade.instrument ||
        !Number.isFinite(entry) ||
        !Number.isFinite(exit) ||
        !Number.isFinite(units) ||
        !Number.isFinite(new Date(openedAt).getTime()) ||
        !closedAt ||
        !Number.isFinite(new Date(closedAt).getTime())
      ) {
        return null;
      }
      const realizedPL = Number(trade.realizedPL);
      return {
        brokerTradeId: trade.id,
        instrument: trade.instrument,
        direction: units >= 0 ? "long" : "short",
        openedAt,
        closedAt,
        entry,
        exit,
        realizedPL: Number.isFinite(realizedPL) ? realizedPL : null,
      };
    })
    .filter((trade): trade is ClosedPracticeTrade => trade !== null)
    .sort((left, right) => new Date(right.closedAt).getTime() - new Date(left.closedAt).getTime());
}

export async function getPricing(
  instruments: MajorInstrument[],
  options: { signal?: AbortSignal; includeHomeConversions?: boolean } = {},
): Promise<{
  data: PriceQuote[];
  status: ConnectionStatus;
  homeConversions?: Record<string, HomeCurrencyConversion>;
}> {
  const config = getConfig();

  if (!config) {
    return {
      data: mockPrices.filter((price) => instruments.includes(price.instrument)),
      status: buildStatus(
        "not_configured",
        "Showing stable demo quotes until OANDA is configured.",
      ),
    };
  }

  try {
    const query = new URLSearchParams({ instruments: instruments.join(",") });
    if (options.includeHomeConversions) query.set("includeHomeConversions", "true");
    const response = await requestOanda<OandaPricingResponse>(
      `/v3/accounts/${encodeURIComponent(config.accountId)}/pricing?${query}`, options,
    );
    const homeConversions = Object.fromEntries((response.homeConversions ?? []).flatMap((rate) => {
      const gain = Number(rate.accountGain);
      const loss = Number(rate.accountLoss);
      return Number.isFinite(gain) && gain > 0 && Number.isFinite(loss) && loss > 0
        ? [[rate.currency, { gain, loss }] as const]
        : [];
    }));

    return {
      data: response.prices.map((price) => {
        const bid = Number(price.bids?.[0]?.price ?? price.closeoutBid);
        const ask = Number(price.asks?.[0]?.price ?? price.closeoutAsk);

        return {
          instrument: price.instrument,
          displayName: formatPair(price.instrument),
          bid,
          ask,
          mid: (bid + ask) / 2,
          changePercent: 0,
          status: price.status.toLowerCase(),
          time: price.time,
          source: "oanda",
        };
      }),
      status: buildStatus("connected", "Live practice pricing is available."),
      ...(options.includeHomeConversions ? { homeConversions } : {}),
    };
  } catch (error) {
    return {
      data: mockPrices.filter((price) => instruments.includes(price.instrument)),
      status: buildStatus("error", errorMessage(error)),
    };
  }
}

const candleFlights = new Map<string, Promise<{ data: CandleSeries; status: ConnectionStatus }>>();
/**
 * Candles for one pair. `price` "M" (default) is the mid, used by every
 * strategy and analysis; "B" is the bid, used only to draw the chart the way
 * MT5 does, so a sell level is crossed exactly when it executes.
 */
export function getCandles(instrument: MajorInstrument, granularity = "M15", count = 64, options: { to?: string; signal?: AbortSignal; price?: "M" | "B" } = {}) {
  if (options.signal) return loadCandles(instrument, granularity, count, options);
  const config = getConfig();
  const key = `${config?.accountId}:${config?.environment}:${instrument}:${granularity}:${count}:${options.to ?? ""}:${options.price ?? "M"}:${CANDLE_ALIGNMENT.version}`;
  const existing = candleFlights.get(key);
  if (existing) return existing;
  const request = loadCandles(instrument, granularity, count, options);
  candleFlights.set(key, request);
  void request.finally(() => { if (candleFlights.get(key) === request) candleFlights.delete(key); }).catch(() => {});
  return request;
}

async function loadCandles(
  instrument: MajorInstrument,
  granularity = "M15",
  count = 64,
  options: { to?: string; signal?: AbortSignal; price?: "M" | "B" } = {},
): Promise<{
  data: CandleSeries;
  status: ConnectionStatus;
}> {
  if (!getConfig()) {
    return {
      data: createMockCandles(instrument, count, granularity, options.to),
      status: buildStatus(
        "not_configured",
        "Showing generated candle data until OANDA is configured.",
      ),
    };
  }

  try {
    const params = new URLSearchParams({
      price: options.price ?? "M",
      granularity,
      count: String(Math.min(5000, Math.max(1, count))),
      dailyAlignment: String(CANDLE_ALIGNMENT.dailyAlignment),
      alignmentTimezone: CANDLE_ALIGNMENT.alignmentTimezone,
      smooth: "false",
      ...(granularity === "W" ? { weeklyAlignment: "Friday" } : {}),
    });

    if (options.to) {
      params.set("to", options.to);
    }

    const requestedAt = new Date().toISOString();
    let response!: OandaCandlesResponse;
    let attempts = 0;
    for (;;) {
      attempts++;
      try {
        response = await requestOanda<OandaCandlesResponse>(`/v3/instruments/${instrument}/candles?${params.toString()}`, { signal: options.signal });
        break;
      } catch (error) {
        if (options.signal?.aborted || attempts >= 3 || (error instanceof OandaRequestError && error.status && error.status !== 429 && error.status < 500)) throw error;
        await new Promise(resolve => setTimeout(resolve, 150 * attempts));
      }
    }
    if (response.instrument !== instrument || response.granularity !== granularity || !Array.isArray(response.candles)) throw new OandaRequestError("Candle instrument/granularity response mismatch.");

    const component = options.price === "B" ? "bid" : "mid";
    const candles = response.candles.flatMap((candle) => {
      const ohlc = candle[component];
      return ohlc
        ? [
            {
              time: candle.time,
              open: Number(ohlc.o),
              high: Number(ohlc.h),
              low: Number(ohlc.l),
              close: Number(ohlc.c),
              volume: candle.volume,
              complete: candle.complete,
            },
          ]
        : [];
    });

    if (candles.length !== response.candles.length) throw new OandaRequestError(`OANDA candles are missing ${component} prices.`);
    const seen = new Set<number>();
    for (const c of candles) {
      const at = Date.parse(c.time);
      if (!Number.isFinite(at) || typeof c.complete !== "boolean" || ![c.open,c.high,c.low,c.close].every(n => Number.isFinite(n) && n > 0) || c.high < Math.max(c.open,c.close) || c.low > Math.min(c.open,c.close) || c.low > c.high || seen.has(at)) throw new OandaRequestError("Malformed or duplicate OANDA candles rejected.");
      seen.add(at);
      if (!candleAligned(at, granularity)) throw new OandaRequestError(`OANDA ${granularity} candle timestamp does not match requested NY17 alignment.`);
    }
    candles.sort((a,b) => Date.parse(a.time)-Date.parse(b.time));
    return {
      data: {
        provenance: { requestedAt, receivedAt: new Date().toISOString(), alignmentVersion: CANDLE_ALIGNMENT.version, cache: "MISS", cacheAgeMs: 0, attempts },
        instrument,
        granularity: response.granularity,
        candles,
        source: "oanda",
      },
      status: buildStatus("connected", "OANDA candles loaded."),
    };
  } catch (error) {
    return {
      data: { instrument, granularity, candles: [], source: "oanda" },
      status: buildStatus("error", errorMessage(error)),
    };
  }
}

export async function getResearchCandles(instrument: MajorInstrument, granularity: string, count: number, options: { to?: string; from?: string; signal?: AbortSignal } = {}): Promise<ResearchCandle[]> {
  if (!getConfig()) throw new OandaRequestError("OANDA credentials are not configured.");
  const params = new URLSearchParams({ price: "MBA", granularity });
  if (!(options.from && options.to)) params.set("count", String(count));
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  const response = await requestOanda<OandaCandlesResponse>(`/v3/instruments/${instrument}/candles?${params}`, { signal: options.signal });
  return response.candles.flatMap((c) => c.mid && c.bid && c.ask ? [{ time: c.time, volume: c.volume, complete: c.complete, mid: { open: Number(c.mid.o), high: Number(c.mid.h), low: Number(c.mid.l), close: Number(c.mid.c) }, bid: { open: Number(c.bid.o), high: Number(c.bid.h), low: Number(c.bid.l), close: Number(c.bid.c) }, ask: { open: Number(c.ask.o), high: Number(c.ask.h), low: Number(c.ask.l), close: Number(c.ask.c) } }] : []);
}

export async function getOpenPositions(): Promise<{
  data: OpenPosition[];
  status: ConnectionStatus;
}> {
  const config = getConfig();

  if (!config) {
    return {
      data: mockOpenPositions,
      status: buildStatus(
        "not_configured",
        "Showing a demo open position until OANDA is configured.",
      ),
    };
  }

  try {
    const response = await requestOanda<OandaOpenTradesResponse>(
      `/v3/accounts/${encodeURIComponent(config.accountId)}/openTrades`,
    );

    if (response.trades.length === 0) {
      return {
        data: [],
        status: buildStatus("connected", "No open positions."),
      };
    }

    const instruments = [
      ...new Set(response.trades.map((trade) => trade.instrument)),
    ];
    const pricing = await getPricing(instruments);
    const priceByInstrument = new Map(
      pricing.data.map((price) => [price.instrument, price]),
    );

    const data: OpenPosition[] = response.trades.map((trade) => {
      const currentUnits = Number(trade.currentUnits);

      return {
        id: trade.id,
        instrument: trade.instrument,
        pair: formatPair(trade.instrument),
        direction: currentUnits >= 0 ? "long" : "short",
        units: Math.abs(currentUnits),
        entryPrice: Number(trade.price),
        stopPrice: trade.stopLossOrder?.price == null ? null : Number(trade.stopLossOrder.price),
        currentPrice:
          priceByInstrument.get(trade.instrument)?.mid ?? Number(trade.price),
        currentBid: priceByInstrument.get(trade.instrument)?.bid ?? null,
        currentAsk: priceByInstrument.get(trade.instrument)?.ask ?? null,
        unrealizedPL: Number(trade.unrealizedPL),
        openedAt: trade.openTime,
        source: "oanda",
      };
    });

    return {
      data,
      status: buildStatus("connected", "Live open positions loaded."),
    };
  } catch (error) {
    return {
      data: mockOpenPositions,
      status: buildStatus("error", errorMessage(error)),
    };
  }
}

export async function testOandaConnection(): Promise<ConnectionStatus> {
  const result = await getAccountSummary();
  return result.status;
}

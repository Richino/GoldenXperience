"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/api/url";
import { verifiedAccountSummary } from "@/lib/account-summary";
import { useForegroundRefresh } from "@/lib/use-foreground-refresh";
import type { AccountBalanceHistoryPoint, AccountSummary, ConnectionStatus, HomeCurrencyConversion } from "@/types/forex";

export interface OpenPositionFill {
  /** The pair this broker trade is on. */
  instrument?: string;
  /** Only populated when financing and transaction costs are complete. */
  unrealizedNetPnlUsd?: number | null;
  brokerTradeId: string;
  price: number;
  units: number;
  stopPrice: number | null;
  /** Mid from the broker's last pricing read — used when the tick stream has not
   *  delivered this pair yet, so a row can still mark to market. */
  currentPrice: number;
  /** Broker bid/ask from the same pricing read; null when not returned. */
  currentBid: number | null;
  currentAsk: number | null;
  /** Account-currency unrealised P&L from the broker. Prefer this over
   *  recomputing `move × units` so JPY/CAD pairs never show quote cash as USD. */
  unrealizedPL: number;
}

/**
 * The broker's live positions, keyed by instrument.
 *
 * Fill price and size barely change once a position is open, so a slow poll is
 * enough — streamed quotes then mark the value on every tick. `currentPrice`
 * and `unrealizedPL` ride along as a fallback when the stream is quiet for a
 * pair, so a journal row does not sit on "Open" with no figure.
 *
 * Empty when practice execution is off, and callers fall back to the paper
 * model in that case.
 */
export function useOpenPositionSnapshot(enabled = true) {
  const [snapshot, setSnapshot] = useState<{
    fills: Record<string, OpenPositionFill>;
    currency: string | null;
    homeConversions: Record<string, HomeCurrencyConversion>;
    /** Broker balance movements (fills, financing…) from the same snapshot. */
    history: AccountBalanceHistoryPoint[];
  }>({ fills: {}, currency: null, homeConversions: {}, history: [] });
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const response = await fetch(apiUrl("/api/oanda/account-snapshot"), {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        data?: AccountSummary;
        status?: ConnectionStatus;
        homeConversions?: Record<string, HomeCurrencyConversion>;
        positions?: Array<{
          instrument: string;
          id: string;
          entryPrice: number;
          stopPrice?: number | null;
          units: number;
          currentPrice: number;
          currentBid?: number | null;
          currentAsk?: number | null;
          unrealizedPL: number;
          unrealizedNetPnlUsd?: number | null;
        }>;
        history?: AccountBalanceHistoryPoint[];
      };
      const nextFills: Record<string, OpenPositionFill> = {};
      const tradesPerPair = new Map<string, number>();
      for (const position of payload.positions ?? []) tradesPerPair.set(position.instrument, (tradesPerPair.get(position.instrument) ?? 0) + 1);
      for (const position of payload.positions ?? []) {
        const fill = {
          instrument: position.instrument,
          brokerTradeId: position.id,
          price: position.entryPrice,
          units: Math.abs(position.units),
          stopPrice: position.stopPrice ?? null,
          currentPrice: position.currentPrice,
          currentBid: position.currentBid ?? null,
          currentAsk: position.currentAsk ?? null,
          unrealizedPL: position.unrealizedPL,
          unrealizedNetPnlUsd: position.unrealizedNetPnlUsd ?? null,
        };
        // Exact broker IDs are the authoritative lookup. The bare instrument
        // alias (for older rows without an ID) is set only when the pair has a
        // single open trade: with several, any one trade's figures would be wrong.
        nextFills[`broker:${position.id}`] = fill;
        if (tradesPerPair.get(position.instrument) === 1) nextFills[position.instrument] = fill;
      }
      const account = verifiedAccountSummary(payload);
      setSnapshot((current) => ({
        fills: nextFills,
        currency: account?.currency ?? null,
        homeConversions: account ? payload.homeConversions ?? {} : {},
        // Keep the last good history if a poll arrives without one.
        history: Array.isArray(payload.history) ? payload.history : current.history,
      }));
    } catch {
      // A missing broker snapshot leaves the paper model in place.
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [enabled, load]);

  useForegroundRefresh(load);

  return { ...snapshot, loading };
}

export function useOpenPositionFills() {
  return useOpenPositionSnapshot().fills;
}

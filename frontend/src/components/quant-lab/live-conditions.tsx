"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/api/url";
import type { LiveConditionsSnapshot } from "@/lib/quant-intraday-trend/types";
import { format } from "./types";
import styles from "./intraday-trend.module.css";

export function LiveConditions({ model = "intraday" }: { model?: "intraday" | "swing" }) {
  const [read, setRead] = useState<LiveConditionsSnapshot | null>(null);
  const [error, setError] = useState(false);
  const timeframe = model === "swing" ? "H1" : "M5";
  useEffect(() => {
    let controller: AbortController | null = null;
    let timer: number | undefined;
    let active = true;
    function stop() {
      controller?.abort();
      controller = null;
      window.clearTimeout(timer);
    }
    async function poll() {
      if (!active || document.visibilityState !== "visible" || controller) return;
      const request = new AbortController();
      controller = request;
      try {
        const response = await fetch(apiUrl("/api/quant-lab/" + model + "-trend"), {
          cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) throw new Error("Conditions unavailable");
        const result: LiveConditionsSnapshot = await response.json();
        if (!request.signal.aborted) { setRead(result); setError(false); }
      } catch {
        if (!request.signal.aborted) setError(true);
      } finally {
        if (controller === request) {
          controller = null;
          if (active && document.visibilityState === "visible") timer = window.setTimeout(poll, 20_000);
        }
      }
    }
    function updateVisibility() {
      stop();
      void poll();
    }
    void poll();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      active = false;
      stop();
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, [model]);
  const c = error ? null : read?.conditions;
  const rows = [
    ["Pair", "EUR/USD"], ["Current midpoint", format(error ? null : read?.currentPrice, 5)],
    [timeframe + " trend", c?.trend === 1 ? "Rising" : c?.trend === -1 ? "Falling" : c?.trend === 0 ? "Flat" : "—"],
    ["EMA slope per bar", c?.slope == null ? "—" : format(c.slope / 0.0001, 2) + " pips"],
    ["Breakout high", format(c?.high, 5)], ["Breakout low", format(c?.low, 5)],
    ["Efficiency ratio", format(c?.efficiency, 3)], ["Current session", c?.session ?? "—"],
    ["Upper noise band", format(c?.upper, 5)], ["Lower noise band", format(c?.lower, 5)],
    ["Live spread", !error && read?.spreadPips != null ? format(read.spreadPips, 2) + " pips" : "—"],
    [timeframe + " signal direction", c?.direction === 1 ? "Long" : c?.direction === -1 ? "Short" : "—"],
    ...(model === "intraday" ? [["Indicative invalidation", format(c?.invalidation, 5)]] : []),
    ["Last complete bar (UTC)", c ? new Date(c.time).toISOString().slice(11, 16) : "—"],
  ];
  return (
    <section className={styles.panel} aria-labelledby="qite-live">
      <div className={styles.panelHead}>
        <h2 id="qite-live">Live conditions</h2>
        <span className={!error && read?.eligible ? styles.positive : styles.neutral}>
          {error || !read ? "Unavailable" : read.eligible ? "Entry conditions met" : "Entry ineligible"}
        </span>
      </div>
      <dl className={styles.conditions}>
        {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className={styles.note} role="status">{error ? "Unable to reach the live conditions API." : read?.reason ?? "Loading verified OANDA conditions…"}</p>
    </section>
  );
}

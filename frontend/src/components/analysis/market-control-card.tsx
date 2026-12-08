"use client";

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { MobileSheet } from "@/components/ui/mobile-sheet";
import { apiUrl } from "@/lib/api/url";
import { displayNameFor, pipSizeFor, precisionFor } from "@/lib/instruments/catalog";
import { tabVisible } from "@/lib/visible";
import type { MarketControlHistoryPoint, MarketControlTimeframeView, MarketControlView, MARKET_CONTROL_VALIDATION } from "@/lib/market-control/view-model";
import styles from "./market-control.module.css";

interface Snapshot {
  instrument: string;
  confirmed: MarketControlView | null;
  provisional: MarketControlView | null;
  history: MarketControlHistoryPoint[];
  spread: { bid: number; ask: number; pips: number } | null;
  validation: typeof MARKET_CONTROL_VALIDATION;
  live: boolean;
  generatedAt: string;
}

/** Candles close every 15 minutes at the fastest; a minute is plenty. */
const POLL_MS = 60_000;

const words = (value: string) => value.charAt(0) + value.slice(1).replaceAll("_", " ").toLowerCase();
const signed = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
const pct = (v: number) => `${v.toFixed(1)}%`;
const COMPONENTS = ["structure", "momentum", "pressure", "trend", "levels"] as const;
const COMPONENT_LABEL: Record<(typeof COMPONENTS)[number], string> = {
  structure: "Structure · 35%",
  momentum: "Momentum · 25%",
  pressure: "Pressure (est.) · 20%",
  trend: "Trend · 10%",
  levels: "Levels · 10%",
};

function tone(score: number) {
  return score >= 0.1 ? styles.up : score <= -0.1 ? styles.down : styles.flat;
}

/**
 * Market Control: a deterministic, price-only description of which side has
 * been in control. It is not a forecast: the out-of-sample record ships with
 * every read and is shown on the card.
 */
export function MarketControlCard({ instrument, bid, ask, variant = "card" }: {
  instrument: string; bid: number | null; ask: number | null;
  /** "strip": one tappable line for the phone chart, which has no side column. */
  variant?: "card" | "strip";
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"confirmed" | "provisional">("confirmed");

  useEffect(() => {
    // Per-effect flags: Strict Mode runs the effect twice, and a shared ref
    // would let the discarded first run block the second run's fetch.
    let active = true;
    let pending = false;
    // The first read always loads; later polls skip while the tab is hidden.
    const refresh = async (force = false) => {
      if (pending || (!force && !tabVisible())) return;
      pending = true;
      try {
        const response = await fetch(apiUrl(`/api/market-control?instrument=${encodeURIComponent(instrument)}`), { cache: "no-store" });
        const body = (await response.json()) as Snapshot & { error?: string };
        if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
        if (active) {
          setSnapshot(body);
          setError(null);
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "Market control is unavailable.");
      } finally {
        pending = false;
      }
    };
    void refresh(true);
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    // Coming back to the tab refreshes at once instead of waiting for the next tick.
    const onVisible = () => { if (tabVisible()) void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [instrument]);

  const view = snapshot && snapshot.instrument === instrument ? (mode === "provisional" ? snapshot.provisional : snapshot.confirmed) ?? snapshot.confirmed : null;
  const pip = pipSizeFor(instrument);
  const liveSpread = bid !== null && ask !== null && ask > bid ? (ask - bid) / pip : snapshot?.spread?.pips ?? null;
  const stamp = view ? new Date(view.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;

  const sheet = (
    <MobileSheet open={open && Boolean(view)} onClose={() => setOpen(false)} title={`Market control · ${displayNameFor(instrument)}`} eyebrow="Price-only read · no AI, no news" lockPageScroll={false} className={styles.sheet}>
      {view && snapshot ? <Details snapshot={snapshot} view={view} mode={mode} setMode={setMode} instrument={instrument} liveSpread={liveSpread} showFacts={variant === "strip"} /> : null}
    </MobileSheet>
  );

  if (variant === "strip") {
    const buyer = view?.buyerControl ?? 50;
    return (
      <>
        <button type="button" className={`${styles.strip} pressable`} onClick={() => setOpen(true)} disabled={!view}
          aria-label={view ? `Market control: buyers ${pct(buyer)}, sellers ${pct(100 - buyer)}, ${words(view.classification)}, ${words(view.phase)}. Open details.` : "Market control loading"}>
          <span className={styles.stripLabel}>Control</span>
          {view ? <>
            <span className={`metric-number ${styles.up}`}>{Math.round(buyer)}%</span>
            <span className={styles.stripBar} aria-hidden="true"><span style={{ width: `${buyer}%` }} /></span>
            <span className={`metric-number ${styles.down}`}>{Math.round(100 - buyer)}%</span>
            <span className={styles.stripText}>{words(view.classification)} · {words(view.phase)}</span>
          </> : <span className={styles.stripText}>{error ?? (snapshot && !snapshot.live ? "Live candles unavailable" : "Reading candles…")}</span>}
          <ChevronRight aria-hidden="true" className={styles.stripChevron} />
        </button>
        {sheet}
      </>
    );
  }

  return (
    <section className={`nl-cside-card ${styles.card}`} aria-labelledby="mc-title">
      <div className="nl-cside-head">
        <h2 id="mc-title">Market control</h2>
        <span className="nl-cside-tag metric-number">{view ? (view.provisional ? "Live · provisional" : `Confirmed · ${stamp}`) : "Price only"}</span>
      </div>
      {error && !view ? <p className="nl-cside-note is-caution">{error}</p> : null}
      {!view && !error ? <p className="nl-cside-empty">{snapshot && !snapshot.live ? "Live candles are unavailable." : "Reading candles…"}</p> : null}
      {view ? (
        <>
          <ControlBar buyer={view.buyerControl} />
          <p className={styles.headline}>
            <b>{words(view.classification)}</b> · {words(view.phase)}
          </p>
          <dl className={styles.facts}>
            <div><dt>Trend strength (H4)</dt><dd>{view.trendStrength === null ? "—" : `${Math.round(view.trendStrength * 100)}%`}</dd></div>
            <div><dt>Momentum (H1)</dt><dd>{view.momentum ? `${view.momentum.direction}, ${view.momentum.state}` : "—"}</dd></div>
            <div><dt>Reversal risk</dt><dd>{words(view.reversalRisk)}</dd></div>
            <div><dt>Spread</dt><dd className="metric-number">{liveSpread === null ? "—" : `${liveSpread.toFixed(1)} pips`}</dd></div>
            <div><dt>Volatility</dt><dd>{words(snapshot?.provisional?.risk.volatility ?? view.risk.volatility)}</dd></div>
          </dl>
          <p className={styles.caveat}>Describes the chart now, not a forecast. Tested out of sample, it called direction no better than a coin flip.</p>
          <button type="button" className={`${styles.more} pressable`} onClick={() => setOpen(true)}>How this is scored</button>
        </>
      ) : null}
      {sheet}
    </section>
  );
}

function ControlBar({ buyer }: { buyer: number }) {
  return (
    <div className={styles.control}>
      <div className={styles.controlLabels + " metric-number"}>
        <span className={styles.up}>Buyers {pct(buyer)}</span>
        <span className={styles.down}>Sellers {pct(100 - buyer)}</span>
      </div>
      <div className={styles.bar} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(buyer)} aria-label="Buyer control">
        <span className={styles.barBuy} style={{ width: `${buyer}%` }} />
        <i className={styles.barMid} aria-hidden="true" />
      </div>
    </div>
  );
}

function Details({ snapshot, view, mode, setMode, instrument, liveSpread, showFacts }: {
  snapshot: Snapshot; view: MarketControlView; mode: "confirmed" | "provisional"; setMode(m: "confirmed" | "provisional"): void; instrument: string; liveSpread: number | null;
  /** The phone strip shows only the bar, so the sheet repeats the card's facts. */
  showFacts?: boolean;
}) {
  const [openTf, setOpenTf] = useState<string | null>(null);
  const digits = precisionFor(instrument);
  const v = snapshot.validation;
  return (
    <div className={styles.details}>
      <div className={styles.toggle} role="tablist" aria-label="Read type">
        <button type="button" role="tab" aria-selected={mode === "confirmed"} onClick={() => setMode("confirmed")}>Confirmed</button>
        <button type="button" role="tab" aria-selected={mode === "provisional"} disabled={!snapshot.provisional} onClick={() => setMode("provisional")}>Live · provisional</button>
      </div>
      <p className={styles.note}>
        {view.provisional ? "Provisional: forming candles can still change this read." : `Confirmed as of ${new Date(view.asOf).toLocaleString()}. Changes only when a candle closes.`}
      </p>
      <ControlBar buyer={view.buyerControl} />
      <p className={styles.headline}><b>{words(view.classification)}</b> · {words(view.phase)} · market score {signed(view.marketScore)}</p>
      {view.phaseReasons.length ? <p className={styles.note}>{view.phaseReasons.join(" ")}</p> : null}
      {showFacts ? <>
        <dl className={styles.facts}>
          <div><dt>Trend strength (H4)</dt><dd>{view.trendStrength === null ? "—" : `${Math.round(view.trendStrength * 100)}%`}</dd></div>
          <div><dt>Momentum (H1)</dt><dd>{view.momentum ? `${view.momentum.direction}, ${view.momentum.state}` : "—"}</dd></div>
          <div><dt>Reversal risk</dt><dd>{words(view.reversalRisk)}</dd></div>
        </dl>
        <p className={styles.caveat}>Describes the chart now, not a forecast. Tested out of sample, it called direction no better than a coin flip.</p>
      </> : null}

      <h3>Buyer control over the last {snapshot.history.length} 4-hour closes</h3>
      <HistoryChart points={snapshot.history} />

      <h3>Timeframes</h3>
      <div className={styles.tfTable} role="table" aria-label="Timeframe scores">
        <div className={styles.tfHead} role="row"><span role="columnheader">TF</span><span role="columnheader">Weight</span><span role="columnheader">Score</span>{COMPONENTS.map((c) => <span key={c} role="columnheader">{c}</span>)}</div>
        {view.timeframes.map((tf) => (
          <div key={tf.timeframe} className={styles.tfGroup}>
            <button type="button" className={styles.tfRow} role="row" aria-expanded={openTf === tf.timeframe} onClick={() => setOpenTf(openTf === tf.timeframe ? null : tf.timeframe)}>
              <span role="cell"><b>{tf.timeframe}</b></span>
              <span role="cell" className="metric-number">{Math.round(tf.weight * 100)}%</span>
              <span role="cell" className={`metric-number ${tone(tf.score)}`}><b>{signed(tf.score)}</b></span>
              {COMPONENTS.map((c) => <span key={c} role="cell" className={`metric-number ${tone(tf.components[c])}`}>{signed(tf.components[c])}</span>)}
            </button>
            {openTf === tf.timeframe ? <Inspector tf={tf} digits={digits} /> : null}
          </div>
        ))}
      </div>
      <p className={styles.note}>Each component runs from −1 (sellers) to +1 (buyers). Select a timeframe to see what went into it.</p>

      <h3>Levels near price (H4, H1)</h3>
      {view.keyLevels.length ? (
        <ul className={styles.levels}>
          {view.keyLevels.map((l, i) => (
            <li key={`${l.timeframe}-${l.price}-${i}`}>
              <span className={`metric-number ${l.kind === "support" ? styles.up : styles.down}`}>{l.price.toFixed(digits)}</span>
              <span>{l.timeframe} {l.kind}{l.flipped ? " (broken, now flipped)" : ""}</span>
              <span className={styles.note}>{l.distanceAtr.toFixed(1)} ATR away · {l.touches} touches · strength {Math.round(l.strength * 100)}% · {l.sources.join(", ")}</span>
            </li>
          ))}
        </ul>
      ) : <p className={styles.note}>No strong level within 4 ATR.</p>}
      <p className={styles.note}>These are where price has reacted before. They are not entry zones: no pullback or breakout setup passed validation.</p>

      <h3>Conditions</h3>
      <dl className={styles.facts}>
        <div><dt>Session</dt><dd>{view.risk.session}</dd></div>
        <div><dt>Spread</dt><dd className="metric-number">{liveSpread === null ? "—" : `${liveSpread.toFixed(1)} pips`}{snapshot.provisional?.risk.spreadRatio ? ` · ${snapshot.provisional.risk.spreadRatio.toFixed(1)}× recent` : ""}</dd></div>
        <div><dt>ATR vs last week (H1)</dt><dd className="metric-number">{(snapshot.provisional?.risk.atrExpansion ?? view.risk.atrExpansion).toFixed(2)}×</dd></div>
        <div><dt>Volatility</dt><dd>{words(snapshot.provisional?.risk.volatility ?? view.risk.volatility)}</dd></div>
      </dl>
      {(snapshot.provisional?.risk.flags ?? view.risk.flags).length ? <ul>{(snapshot.provisional?.risk.flags ?? view.risk.flags).map((f) => <li key={f}>{f}</li>)}</ul> : <p className={styles.note}>No abnormal spread, volatility or session conditions.</p>}
      <p className={styles.note}>{view.risk.disclaimer}</p>

      <details className={styles.math}>
        <summary>The math behind this score</summary>
        <ul className="metric-number">{view.explanation.map((line) => <li key={line}>{line}</li>)}</ul>
        <p className={styles.note}>Engine {view.configVersion}. Weights and thresholds are the spec&apos;s starting hypotheses, not fitted values. Pressure is estimated from candle shape; forex has no central order book, so it is not real buyer or seller volume.</p>
      </details>

      <div className={styles.validation}>
        <h3>How it tested</h3>
        <p>{v.summary}</p>
        <p className={styles.note}>
          {v.instrument.replace("_", "/")}, {v.period}. Untouched test period accuracy: 12h {pct(v.testAccuracy["12h"] * 100)}, 24h {pct(v.testAccuracy["24h"] * 100)}, 48h {pct(v.testAccuracy["48h"] * 100)}, 3 days {pct(v.testAccuracy["72h"] * 100)}, 5 days {pct(v.testAccuracy["5d"] * 100)}. Walk-forward at 24h: {pct(v.walkForward24h.accuracy * 100)} over {v.walkForward24h.trades} trades, {v.walkForward24h.netPipsPerTrade} pips per trade after spread, profit factor {v.walkForward24h.profitFactor.toFixed(2)}.
        </p>
      </div>
    </div>
  );
}

function Inspector({ tf, digits }: { tf: MarketControlTimeframeView; digits: number }) {
  const rows: Array<[string, string]> = [
    ["Structure", `${tf.structure.state}${tf.structure.lastEvent ? ` · last ${tf.structure.lastEvent} ${tf.structure.barsSinceEvent} bars ago` : ""} · swing sequence ${signed(tf.structure.sequence)} · range position ${signed(tf.structure.rangePosition)}`],
    ["Momentum", `${tf.momentum.state} · ROC ${Object.entries(tf.momentum.roc).map(([k, v]) => `${k}b ${signed(v)}`).join(", ")} · EMA20 slope ${signed(tf.momentum.emaSlope)} · candle direction ${signed(tf.momentum.candleConsistency)}`],
    ["Pressure (estimate)", `${Object.entries(tf.pressure.parts).map(([k, v]) => `${k} ${signed(v)}`).join(" · ")}${tf.pressure.volumeWeighted ? " · weighted by tick volume" : ""}`],
    ["Trend", `ADX ${tf.trend.adx?.toFixed(1) ?? "—"} (+DI ${tf.trend.plusDi?.toFixed(1) ?? "—"}, −DI ${tf.trend.minusDi?.toFixed(1) ?? "—"}) · strength ${Math.round(tf.trend.strength * 100)}% · EMA order ${signed(tf.trend.parts.emaAlignment ?? 0)} · efficiency ${signed(tf.trend.parts.efficiency ?? 0)}`],
    ["Levels", `support ${tf.levels.support ? `${tf.levels.support.price.toFixed(digits)} (${tf.levels.support.distanceAtr.toFixed(1)} ATR)` : "—"} · resistance ${tf.levels.resistance ? `${tf.levels.resistance.price.toFixed(digits)} (${tf.levels.resistance.distanceAtr.toFixed(1)} ATR)` : "—"}`],
  ];
  return (
    <div className={styles.inspector}>
      {rows.map(([label, text], i) => {
        const key = COMPONENTS[i]!;
        return (
          <div key={label}>
            <span className={styles.inspectorLabel}>{label}</span>
            <span className={`metric-number ${tone(tf.components[key])}`}>{signed(tf.components[key])} × {COMPONENT_LABEL[key].split("· ")[1]} = {signed(tf.contributions[key])}</span>
            <span className={styles.note}>{text}</span>
          </div>
        );
      })}
    </div>
  );
}

function HistoryChart({ points }: { points: MarketControlHistoryPoint[] }) {
  if (points.length < 2) return <p className={styles.note}>Not enough history yet.</p>;
  const W = 600;
  const Hh = 140;
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => Hh - (v / 100) * Hh;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.buyer).toFixed(1)}`).join(" ");
  const area = `${line} L${W},${y(50)} L0,${y(50)} Z`;
  const first = new Date(points[0]!.t);
  const last = new Date(points.at(-1)!.t);
  const fmt = (d: Date) => d.toLocaleDateString([], { month: "short", day: "numeric" });
  return (
    <figure className={styles.history}>
      <svg viewBox={`0 0 ${W} ${Hh}`} preserveAspectRatio="none" role="img" aria-label={`Buyer control from ${points[0]!.buyer}% to ${points.at(-1)!.buyer}%`}>
        <rect x="0" y={y(55)} width={W} height={y(45) - y(55)} className={styles.neutralBand} />
        <line x1="0" x2={W} y1={y(50)} y2={y(50)} className={styles.midLine} />
        <path d={area} className={styles.area} />
        <path d={line} className={styles.line} vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="metric-number">
        <span>{fmt(first)}</span>
        <span>Shaded: neutral (45–55%). Above the line: buyers. Below: sellers.</span>
        <span>{fmt(last)}</span>
      </figcaption>
    </figure>
  );
}

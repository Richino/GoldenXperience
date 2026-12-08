"use client";

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { MobileSheet } from "@/components/ui/mobile-sheet";
import { apiUrl } from "@/lib/api/url";
import { displayNameFor, pipSizeFor, precisionFor } from "@/lib/instruments/catalog";
import { tabVisible } from "@/lib/visible";
import { SETUP_RECORD, type MarketControlHistoryPoint, type MarketControlTimeframeView, type MarketControlView, type MARKET_CONTROL_VALIDATION } from "@/lib/market-control/view-model";
import type { SetupRead, TradeSetup } from "@/lib/market-control/trade-setup-generator";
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

  const current = snapshot && snapshot.instrument === instrument ? snapshot : null;
  // The card always shows the confirmed read: entries move on candle closes only.
  const card = current?.confirmed ?? null;
  const detailView = current ? (mode === "provisional" ? current.provisional : current.confirmed) ?? current.confirmed : null;
  const pip = pipSizeFor(instrument);
  const liveSpread = bid !== null && ask !== null && ask > bid ? (ask - bid) / pip : current?.spread?.pips ?? null;
  const stamp = card ? new Date(card.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  const setups = card?.setups ?? null;
  const digits = precisionFor(instrument);
  const lead = setups ? leadSetup(setups) : null;

  const sheet = (
    <MobileSheet open={open && Boolean(card)} onClose={() => setOpen(false)} title={`Entries · ${displayNameFor(instrument)}`} eyebrow={stamp ? `From the 15m close at ${stamp} · price only` : "Price only"} lockPageScroll={false} className={styles.sheet}>
      {card && current && detailView ? <div className={styles.details}>
        <ControlLine view={card} />
        <Setups setups={setups} digits={digits} full />
        <details className={styles.math}>
          <summary>More detail: how the chart reads</summary>
          <Details snapshot={current} view={detailView} mode={mode} setMode={setMode} instrument={instrument} liveSpread={liveSpread} />
        </details>
      </div> : null}
    </MobileSheet>
  );

  if (variant === "strip") {
    return (
      <>
        <button type="button" className={`${styles.strip} pressable`} onClick={() => setOpen(true)} disabled={!card}
          aria-label={card ? `${controlText(card)}. ${lead ? `${ORDER[lead.orderType]} ${lead.entry.toFixed(digits)}, ${STATUS[lead.status]}` : setups?.reason ?? ""}. Open entries.` : "Market control loading"}>
          {card ? <>
            <span className={`${styles.stripSide} ${card.buyerControl >= 50 ? styles.up : styles.down}`}>{controlShort(card)}</span>
            <span className={styles.stripText}>
              {lead ? <><b className="metric-number">{ORDER[lead.orderType]} {lead.entry.toFixed(digits)}</b> · {STATUS[lead.status]}</> : "No setup"}
            </span>
          </> : <span className={styles.stripText}>{error ?? (current && !current.live ? "Live candles unavailable" : "Reading chart…")}</span>}
          <ChevronRight aria-hidden="true" className={styles.stripChevron} />
        </button>
        {sheet}
      </>
    );
  }

  return (
    <section className={`nl-cside-card ${styles.card}`} aria-labelledby="mc-title">
      <div className="nl-cside-head">
        <h2 id="mc-title">Entries</h2>
        <span className="nl-cside-tag metric-number">{stamp ? `15m close · ${stamp}` : "Price only"}</span>
      </div>
      {error && !card ? <p className="nl-cside-note is-caution">{error}</p> : null}
      {!card && !error ? <p className="nl-cside-empty">{current && !current.live ? "Live candles are unavailable." : "Reading chart…"}</p> : null}
      {card ? (
        <>
          <ControlLine view={card} />
          <Setups setups={setups} digits={digits} />
          <button type="button" className={`${styles.more} pressable`} onClick={() => setOpen(true)}>Details</button>
        </>
      ) : null}
      {sheet}
    </section>
  );
}

const ORDER: Record<TradeSetup["orderType"], string> = { BUY_LIMIT: "Buy limit", SELL_LIMIT: "Sell limit", BUY_STOP: "Buy stop", SELL_STOP: "Sell stop" };
const STATUS: Record<TradeSetup["status"], string> = {
  WAITING_FOR_PULLBACK: "Waiting for pullback",
  WAITING_FOR_BREAKOUT: "Waiting for breakout",
  WAITING_FOR_CONFIRMATION: "Waiting for 15m confirmation",
  ENTRY_CONFIRMED: "Entry confirmed",
  OVEREXTENDED: "Overextended, wait",
  INVALIDATED: "Invalidated",
  NO_TRADE: "No trade",
};
const READY = new Set<TradeSetup["status"]>(["ENTRY_CONFIRMED"]);
const LIVE = new Set<TradeSetup["status"]>(["WAITING_FOR_PULLBACK", "WAITING_FOR_BREAKOUT", "WAITING_FOR_CONFIRMATION", "ENTRY_CONFIRMED"]);

/** The setup to headline: a confirmed one first, then any still live, pullback before continuation. */
function leadSetup(read: SetupRead): TradeSetup | null {
  const list = [read.pullback, read.continuation].filter((x): x is TradeSetup => x !== null);
  return list.find((x) => READY.has(x.status)) ?? list.find((x) => LIVE.has(x.status)) ?? list[0] ?? null;
}

const controlShort = (v: MarketControlView) => (v.buyerControl >= 50 ? `Buyers ${Math.round(v.buyerControl)}%` : `Sellers ${Math.round(v.sellerControl)}%`);
const controlText = (v: MarketControlView) => `${v.buyerControl >= 50 ? "Buyers" : "Sellers"} in control, ${Math.round(Math.max(v.buyerControl, v.sellerControl))}%, ${words(v.phase).toLowerCase()}`;

function ControlLine({ view }: { view: MarketControlView }) {
  const buyers = view.buyerControl >= 50;
  return (
    <div className={styles.controlLine}>
      <p className={styles.headline}>
        <b className={buyers ? styles.up : styles.down}>{buyers ? "Buyers" : "Sellers"} in control · {Math.round(Math.max(view.buyerControl, view.sellerControl))}%</b> · {words(view.phase).toLowerCase()}
      </p>
      <div className={styles.bar} aria-hidden="true"><span className={styles.barBuy} style={{ width: `${view.buyerControl}%` }} /><i className={styles.barMid} /></div>
    </div>
  );
}

function Setups({ setups, digits, full = false }: { setups: SetupRead | null; digits: number; full?: boolean }) {
  if (!setups || !setups.side) return <p className={styles.note}>{setups?.reason ?? "No setup."}</p>;
  const list = [setups.pullback, setups.continuation].filter((x): x is TradeSetup => x !== null);
  if (!list.length) return <p className={styles.note}>No clean pullback level or swing to break right now.</p>;
  const px = (v: number) => v.toFixed(digits);
  return (
    <div className={styles.setups}>
      {list.map((x) => {
        const rec = SETUP_RECORD[x.kind];
        return (
          <article key={x.kind} className={`${styles.setup} ${READY.has(x.status) ? styles.ready : LIVE.has(x.status) ? "" : styles.dim}`}>
            <header>
              <span className={styles.setupKind}>{x.kind === "PULLBACK" ? "Pullback" : "Continuation"} · <b className={x.side === "long" ? styles.up : styles.down}>{ORDER[x.orderType]}</b></span>
              <span className={styles.status}>{STATUS[x.status]}</span>
            </header>
            <dl className={`${styles.levelsGrid} metric-number`}>
              <div><dt>Entry</dt><dd>{px(x.entry)}</dd></div>
              <div><dt>Stop</dt><dd className={styles.down}>{px(x.stop)}</dd></div>
              <div><dt>TP1</dt><dd className={styles.up}>{px(x.tp1)}</dd></div>
              <div><dt>TP2</dt><dd className={styles.up}>{px(x.tp2)}</dd></div>
            </dl>
            <p className={styles.note}>
              {x.zone ? <>Zone {px(x.zone.low)}–{px(x.zone.high)} · </> : null}R:R {x.rr1.toFixed(1)} / {x.rr2.toFixed(1)}
            </p>
            {full ? <>
              <p className={styles.note}><b>Next:</b> {x.confirmation}</p>
              <p className={styles.note}><b>Cancel if:</b> {x.invalidation}</p>
              <p className={styles.note}><b>Built from:</b> {x.basis}</p>
            </> : <p className={styles.note}>{x.confirmation}</p>}
            <p className={styles.record}>
              Past {rec.trades} trades: hit {rec.target} {(rec.winRate * 100).toFixed(0)}% · {rec.avgR >= 0 ? "+" : "−"}{Math.abs(rec.avgR).toFixed(2)}R avg · {rec.verdict}
            </p>
          </article>
        );
      })}
    </div>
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

function Details({ snapshot, view, mode, setMode, instrument, liveSpread }: {
  snapshot: Snapshot; view: MarketControlView; mode: "confirmed" | "provisional"; setMode(m: "confirmed" | "provisional"): void; instrument: string; liveSpread: number | null;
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

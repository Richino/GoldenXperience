"use client";

import { type CSSProperties, useEffect, useState } from "react";
import { Check, ChevronRight, RefreshCw } from "lucide-react";
import { MobileSheet } from "@/components/ui/mobile-sheet";
import { apiUrl } from "@/lib/api/url";
import { displayNameFor, precisionFor } from "@/lib/instruments/catalog";
import { tabVisible } from "@/lib/visible";
import { type MarketControlHistoryPoint, type MarketControlView, type MARKET_CONTROL_VALIDATION } from "@/lib/market-control/view-model";
import type { SwingRead, SwingSetup } from "@/lib/market-control/swing-setup-generator";
import { fomcNote, type FomcNote } from "@/lib/market-control/fomc-note";
import { useEconomicCalendar } from "@/lib/oanda/use-economic-calendar";
import type { ZoneHistory, ZoneTrend, ZoneTrendStats } from "@/lib/market-control/zone-history";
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
  swing: (SwingRead & { replaced: Record<string, string | null> }) | null;
}

/** Candles close every 15 minutes at the fastest; a minute is plenty. */
const POLL_MS = 60_000;
const words = (value: string) => value.charAt(0) + value.slice(1).replaceAll("_", " ").toLowerCase();

/**
 * Market Control: a deterministic, price-only description of which side has
 * been in control. It is not a forecast: the out-of-sample record ships with
 * every read and is shown on the card.
 */
/** What Accept hands the chart: the setup's levels, to fill the new-trade ticket for review. Nothing is sent. */
export interface AcceptedSetup {
  direction: "long" | "short";
  entry: number;
  /** null when the stop tile was tapped off. */
  stop: number | null;
  /** The take profit picked on the card (1 or 2), or null for none. */
  target: number | null;
  tp1: number;
  kind: SwingSetup["kind"];
  reach: SwingSetup["reach"];
  rationale: string;
}

export function MarketControlCard({ instrument, variant = "card", onAccept }: {
  instrument: string; bid: number | null; ask: number | null;
  /** "strip": one tappable line for the phone chart, which has no side column. */
  variant?: "card" | "strip";
  /** Accept on a live setup: open the new-trade ticket filled with it. Without it, no Accept button. */
  onAccept?: (setup: AcceptedSetup) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  useEffect(() => {
    // Per-effect flags: Strict Mode runs the effect twice, and a shared ref
    // would let the discarded first run block the second run's fetch.
    let active = true;
    let pending = false;
    // When the read comes back without live candles, try again soon instead of waiting a full poll.
    let retry: number | undefined;
    let retries = 0;
    // The first read always loads; later polls skip while the tab is hidden.
    const refresh = async (force = false) => {
      if (pending || (!force && !tabVisible())) return;
      pending = true;
      if (force) setBusy(true);
      try {
        const response = await fetch(apiUrl(`/api/market-control?instrument=${encodeURIComponent(instrument)}`), { cache: "no-store" });
        const body = (await response.json()) as Snapshot & { error?: string };
        if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
        if (active) {
          setSnapshot(body);
          setError(null);
          setCheckedAt(Date.now());
          if (!body.live && retries < 6) { retries += 1; window.clearTimeout(retry); retry = window.setTimeout(() => void refresh(true), 5_000); }
          else if (body.live) retries = 0;
        }
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : "Market control is unavailable.");
          if (retries < 6) { retries += 1; window.clearTimeout(retry); retry = window.setTimeout(() => void refresh(true), 5_000); }
        }
      } finally {
        pending = false;
        if (active) setBusy(false);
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
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [instrument, reload]);

  const current = snapshot && snapshot.instrument === instrument ? snapshot : null;
  // The card always shows the confirmed read: entries move on candle closes only.
  const card = current?.confirmed ?? null;
  const stamp = card ? new Date(card.asOf).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  const swing = current?.swing ?? null;
  const digits = precisionFor(instrument);
  const lead = swing ? leadSetup(swing) : null;
  // FOMC week note. The clock is the last check, so the note moves with each poll.
  const { snapshot: calendar } = useEconomicCalendar();
  const fomc = swing && checkedAt !== null
    ? fomcNote({ instrument, now: checkedAt, trend: swing.dominantTrend, calendar: [...(calendar.recentEvents ?? []), ...calendar.events] })
    : null;

  const sheet = (
    <MobileSheet open={open && Boolean(card)} onClose={() => setOpen(false)} title={`Entries · ${displayNameFor(instrument)}`} eyebrow={stamp ? `From the 15m close at ${stamp} · price only` : "Price only"} lockPageScroll={false} className={styles.sheet}
      footer={
        <div className={styles.refreshRow}>
          <div className={styles.refreshStatus}>
            <span>{error ? "Last successful check" : "Last checked"}</span>
            {checkedAt !== null ? (
              <time className="metric-number" dateTime={new Date(checkedAt).toISOString()}>
                {new Date(checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              </time>
            ) : <span className={styles.refreshTimeEmpty}>—</span>}
          </div>
          <button type="button" className={`${styles.refresh} pressable`} onClick={() => setReload((n) => n + 1)} disabled={busy}>
            <RefreshCw aria-hidden="true" className={busy ? styles.spin : undefined} />
            {busy ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      }>
      {card ? <div className={styles.details}>
        <ControlLine view={card} />
        {fomc ? <FomcLine note={fomc} /> : null}
        <SwingSetups read={swing} digits={digits} instrument={instrument} full
          onAccept={onAccept ? (s) => { setOpen(false); onAccept(s); } : undefined} />
      </div> : null}
    </MobileSheet>
  );

  if (variant === "strip") {
    return (
      <>
        <button type="button" className={`${styles.strip} pressable`} onClick={() => setOpen(true)} disabled={!card}
          aria-label={card ? `${controlText(card)}. ${lead ? `${title(lead)} at ${lead.entry.toFixed(digits)}, ${STATUS[lead.status]}` : "No swing trade now"}. Open entries.` : "Market control loading"}>
          {card ? <>
            <span className={`${styles.stripSide} ${card.buyerControl >= 50 ? styles.sideBuy : styles.sideSell}`}
              style={{ "--pct": `${Math.round(Math.max(card.buyerControl, card.sellerControl))}%` } as CSSProperties}>
              <span className="metric-number">{Math.round(Math.max(card.buyerControl, card.sellerControl))}</span>
            </span>
            {lead ? (
              <span className={styles.stripMain}>
                <b>{title(lead)}</b>
                <small>
                  <em className={card.buyerControl >= 50 ? styles.sideBuy : styles.sideSell}>{card.buyerControl >= 50 ? "Buyers" : "Sellers"} lead</em>
                  {" · "}<span className="metric-number">{lead.entry.toFixed(digits)}</span> · {(lead.distance / (10 ** -(digits - 1))).toFixed(0)}p away
                  {fomc ? <>{" · "}<b className={styles.fomcTag}>{fomc.short}</b></> : null}
                </small>
              </span>
            ) : <span className={styles.stripMain}><b>No swing trade now</b><small><em className={card.buyerControl >= 50 ? styles.sideBuy : styles.sideSell}>{card.buyerControl >= 50 ? "Buyers" : "Sellers"} lead</em></small></span>}
            {lead ? <span className={`${styles.stripStatus} ${lead.status === "READY" ? styles.stripReady : ""}`}><i aria-hidden="true" />{lead.status === "WAITING_FOR_PRICE" ? orderType(lead) : SHORT_STATUS[lead.status]}</span> : null}
          </> : <span className={styles.stripMain}><small>{error ?? (current && !current.live ? "Reconnecting to live prices…" : "Reading chart…")}</small></span>}
          <span className={styles.stripGo} aria-hidden="true"><ChevronRight /></span>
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
      <div className={styles.cardBody}>
        {error && !card ? <p className="nl-cside-note is-caution">{error}</p> : null}
        {!card && !error ? <p className="nl-cside-empty">{current && !current.live ? "Reconnecting to live prices…" : "Reading chart…"}</p> : null}
        {card ? (
          <>
            <ControlLine view={card} />
            {fomc ? <FomcLine note={fomc} /> : null}
            <SwingSetups read={swing} digits={digits} instrument={instrument} onAccept={onAccept} />
            <button type="button" className={`${styles.more} pressable`} onClick={() => setOpen(true)}>Details</button>
          </>
        ) : null}
      </div>
      {sheet}
    </section>
  );
}

const STATUS: Record<SwingSetup["status"], string> = {
  WAITING_FOR_PRICE: "Waiting for price",
  WAITING_FOR_CONFIRMATION: "Wait for confirmation",
  READY: "Ready",
  OVEREXTENDED: "Moved too far",
  INVALIDATED: "Cancelled",
  EXPIRED: "Expired",
  NO_TRADE: "No trade",
};
/** The order the ticket would use: a dip/bounce waits on a limit, a break waits on a stop. Shown instead of "Waiting". */
function orderType(x: SwingSetup) {
  return `${x.side === "long" ? "Buy" : "Sell"} ${x.kind === "PULLBACK" ? "limit" : "stop"}`;
}

const SHORT_STATUS: Record<SwingSetup["status"], string> = {
  WAITING_FOR_PRICE: "Waiting",
  WAITING_FOR_CONFIRMATION: "Confirming",
  READY: "Ready",
  OVEREXTENDED: "Too far",
  INVALIDATED: "Cancelled",
  EXPIRED: "Expired",
  NO_TRADE: "No trade",
};
const LIVE = new Set<SwingSetup["status"]>(["WAITING_FOR_PRICE", "WAITING_FOR_CONFIRMATION", "READY"]);
/** Plain name of the setup: "Sell on a bounce", "Buy on a break up". */
const name = (kind: SwingSetup["kind"], side: SwingSetup["side"]) => kind === "PULLBACK"
  ? (side === "long" ? "Buy on a dip" : "Sell on a bounce")
  : (side === "long" ? "Buy on a break up" : "Sell on a break down");
const title = (x: SwingSetup) => name(x.kind, x.side);
const PHASE: Record<SwingRead["phase"], string> = {
  BULLISH_CONTINUATION: "Uptrend, still going",
  BEARISH_CONTINUATION: "Downtrend, still going",
  BULLISH_PULLBACK: "Bouncing up against the trend",
  BEARISH_PULLBACK: "Dipping against the trend",
  CONSOLIDATION: "Moving sideways",
  POTENTIAL_BULLISH_REVERSAL: "Might be turning up",
  POTENTIAL_BEARISH_REVERSAL: "Might be turning down",
  OVEREXTENDED: "Stretched, moved a lot already",
  ABNORMAL_VOLATILITY: "Unusually wild",
  INSUFFICIENT_DATA: "Not enough data",
};
const REACH = { NEAR: "close", FAR: "far" } as const;

/** The four setups; tolerates a server on an older or newer shape instead of crashing the card. */
const setupsOf = (read: SwingRead): SwingSetup[] => (Array.isArray(read.setups) ? read.setups.filter((x): x is SwingSetup => !!x && typeof x === "object") : []);

/** The setup to headline: a ready one first, then the closest live one. */
function leadSetup(read: SwingRead): SwingSetup | null {
  const byDistance = [...setupsOf(read)].sort((a, b) => a.distance - b.distance);
  return byDistance.find((x) => x.status === "READY") ?? byDistance.find((x) => LIVE.has(x.status)) ?? byDistance[0] ?? null;
}

const controlText = (v: MarketControlView) => `${v.buyerControl >= 50 ? "Buyers" : "Sellers"} in control, ${Math.round(Math.max(v.buyerControl, v.sellerControl))}%, ${words(v.phase).toLowerCase()}`;

/** A stop or take-profit tile. With Accept available it is a toggle: picked levels go into the trade ticket. */
function LevelTile({ kind, pickable, picked, onPick, label, price, note }: {
  kind: "stop" | "target"; pickable: boolean; picked: boolean; onPick: () => void; label: string; price: string; note: string;
}) {
  const cls = `${styles.priceTile} ${kind === "stop" ? styles.tileStop : styles.tileTarget}`;
  if (!pickable) return <div className={cls}><span>{label}</span><b className="metric-number">{price}</b><small>{note}</small></div>;
  return (
    <button type="button" className={`${cls} ${styles.pick} ${picked ? styles.picked : styles.unpicked}`} aria-pressed={picked} onClick={onPick}
      title={picked ? `In the ticket. Tap to leave ${label.toLowerCase()} off.` : `Tap to use ${label.toLowerCase()} in the ticket.`}>
      <span>{label}{picked ? <Check className={styles.pickMark} aria-hidden="true" /> : null}</span>
      <b className="metric-number">{price}</b><small>{note}</small>
    </button>
  );
}

/** The outlook's Entry field: what the top setup is waiting for, in a few words. */
function entryNow(x: SwingSetup | null, digits: number) {
  if (!x) return "No live setup";
  const at = x.entry.toFixed(digits);
  const away = `${(x.distance / 10 ** -(digits - 1)).toFixed(0)}p`;
  const sell = x.side === "short";
  if (x.status === "READY") return `Ready: ${sell ? "sell" : "buy"} near ${at}`;
  if (x.status === "WAITING_FOR_CONFIRMATION") return `Wait for a ${sell ? "bearish" : "bullish"} 15-min candle in the zone`;
  return x.kind === "PULLBACK"
    ? `Wait for price to ${sell ? "rise" : "dip"} to ${at} (${away})`
    : `Wait for a 15-min close ${sell ? "below" : "above"} ${at} (${away})`;
}

/** One line under the control bar while an FOMC statement is coming up this week. */
function FomcLine({ note }: { note: FomcNote }) {
  return <p className={styles.fomcNote} role="note"><b>FOMC this week</b>{note.text}</p>;
}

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

function SwingSetups({ read, digits, instrument, full = false, onAccept }: { read: SwingRead | null; digits: number; instrument: string; full?: boolean; onAccept?: (setup: AcceptedSetup) => void }) {
  if (!read) return <p className={styles.note}>Reading the chart…</p>;
  // The setup the strip headlines goes first, so the sheet opens on the one it pointed to.
  const lead = leadSetup(read);
  const setups = setupsOf(read).sort((a, b) => Number(b === lead) - Number(a === lead));
  const notes = read.notes ?? [];
  const live = setups.filter((x) => LIVE.has(x.status));
  const lookTo = read.side === "long" ? "Buy" : read.side === "short" ? "Sell" : "Nothing yet";
  const ready = live.find((x) => x.status === "READY");
  const replaced = (read as SwingRead & { replaced?: Record<string, string | null> }).replaced ?? {};
  return (
    <div className={styles.setups}>
      <dl className={styles.outlook}>
        <div><dt>Main trend</dt><dd>{read.dominantTrend === "neutral" ? "No clear trend" : read.dominantTrend === "bullish" ? "Up (daily + 4-hour)" : "Down (daily + 4-hour)"}</dd></div>
        <div><dt>Right now</dt><dd>{PHASE[read.phase]}</dd></div>
        <div><dt>Look to</dt><dd className={read.side === "long" ? styles.up : read.side === "short" ? styles.down : undefined}>{lookTo}</dd></div>
        <div><dt>Entry</dt><dd>{entryNow(ready ?? (lead && LIVE.has(lead.status) ? lead : null), digits)}</dd></div>
      </dl>
      {setups.length === 0 ? <p className={styles.note}>{read.reason}</p> : null}
      {notes.length ? <p className={styles.warning}>{notes.join(" ")}</p> : null}
      {setups.map((x, i) => (
        <SetupCard
          key={`${x.kind}_${x.reach}`}
          setup={x}
          letter={"ABCD"[i] ?? ""}
          isLead={x === lead}
          // Market-wide notes are shown once above; list only this setup's own warnings here.
          warnings={(x.warnings ?? []).filter((w) => !notes.includes(w))}
          swap={replaced[`${x.kind}_${x.reach}`] ?? null}
          digits={digits}
          instrument={instrument}
          full={full}
          onAccept={onAccept}
        />
      ))}
    </div>
  );
}

/**
 * One setup. The recommended one opens; the others fold to their header row.
 * Open, it shows only what a trade needs: what it waits for, the four prices
 * and any warnings. Zone history and how-to sit under "More".
 */
function SetupCard({ setup: x, letter, isLead, warnings, swap, digits, instrument, full, onAccept }: {
  setup: SwingSetup; letter: string; isLead: boolean; warnings: string[]; swap: string | null; digits: number; instrument: string; full: boolean;
  onAccept?: (setup: AcceptedSetup) => void;
}) {
  const [open, setOpen] = useState(isLead);
  // What Accept sends: tap the stop to leave it off, tap a take profit to pick it (tap again for none).
  const [useStop, setUseStop] = useState(true);
  const [target, setTarget] = useState<"tp1" | "tp2" | null>("tp2");
  const canAccept = Boolean(onAccept) && LIVE.has(x.status);
  const pip = 10 ** -(digits - 1);
  const px = (v: number) => v.toFixed(digits);
  const pips = (v: number) => `${(Math.abs(v) / pip).toFixed(0)}p`;
  const sell = x.side === "short";
  const where = `${pips(x.distance)} ${x.kind === "PULLBACK" ? (sell ? "above" : "below") : (sell ? "below" : "above")}`;
  return (
    <article className={`${styles.setup} ${isLead ? styles.lead : ""} ${open ? "" : styles.folded} ${x.status === "READY" ? styles.ready : LIVE.has(x.status) ? "" : styles.dim}`}>
      <button type="button" className={styles.setupHead} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`${styles.letter} ${sell ? styles.letterSell : styles.letterBuy}`}>{letter}</span>
        <span className={styles.setupTitle}>
          <b>{title(x)}{isLead ? <em className={styles.leadTag}>Recommended</em> : null}</b>
          <small>{open ? x.waitingFor : `${px(x.entry)} · ${where} · ${REACH[x.reach]}`}</small>
        </span>
        {/* "Waiting" is the default state and the subtitle already says what for, so only other states get a pill. */}
        {x.status === "WAITING_FOR_PRICE" ? <span aria-hidden="true" /> : <span className={styles.status}>{SHORT_STATUS[x.status]}</span>}
        <ChevronRight className={styles.foldIcon} aria-hidden="true" />
      </button>
      {open ? (
        <>
          <div className={styles.priceGrid}>
            <div className={styles.priceTile}><span>{sell ? "Sell at" : "Buy at"}</span><b className="metric-number">{px(x.entry)}</b><small>{where} · {REACH[x.reach]}</small></div>
            <LevelTile kind="stop" pickable={canAccept} picked={useStop} onPick={() => setUseStop((v) => !v)}
              label="Stop-loss" price={px(x.stop)} note={`−${pips(x.risk)}`} />
            <LevelTile kind="target" pickable={canAccept} picked={target === "tp1"} onPick={() => setTarget((t) => (t === "tp1" ? null : "tp1"))}
              label="Take profit 1" price={px(x.tp1)} note={`+${pips(x.reward1)} · 1:${x.rr1.toFixed(1)}`} />
            <LevelTile kind="target" pickable={canAccept} picked={target === "tp2"} onPick={() => setTarget((t) => (t === "tp2" ? null : "tp2"))}
              label="Take profit 2" price={px(x.tp2)} note={`+${pips(x.reward2)} · 1:${x.rr2.toFixed(1)}`} />
          </div>
          {warnings.length ? <ul className={styles.warnList}>{warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
          {canAccept ? (
            <button type="button" className={`${styles.accept} pressable`}
              onClick={() => onAccept!({
                direction: x.side, entry: x.entry,
                stop: useStop ? x.stop : null,
                target: target === "tp1" ? x.tp1 : target === "tp2" ? x.tp2 : null,
                tp1: x.tp1, kind: x.kind, reach: x.reach,
                rationale: `Market Control: ${title(x)} (${REACH[x.reach]}). Stop ${useStop ? px(x.stop) : "left off"}; target ${target === "tp1" ? `take profit 1 ${px(x.tp1)}` : target === "tp2" ? `take profit 2 ${px(x.tp2)}` : "left off"}. ${x.waitingFor}`,
              })}>
              Accept
            </button>
          ) : null}
          {swap ? <p className={styles.note}><b>Changed:</b> {swap}</p> : null}
          {full ? (
            <details className={styles.howTo}>
              <summary>More: zone history and how to trade it</summary>
              <dl>
                <div><dt>Get in when</dt><dd>{x.confirmation}</dd></div>
                <div><dt>Why here</dt><dd>{x.reason}</dd></div>
                <div><dt>Cancel before entry if</dt><dd>{x.preEntryInvalidation}</dd></div>
                <div><dt>Get out early if</dt><dd>{x.postEntryInvalidation}</dd></div>
                <div><dt>Plan</dt><dd>Take half at take profit 1 and move the stop to your entry; let the rest run to take profit 2. Close whatever is left after 5 days.</dd></div>
                {x.zone ? <div><dt>Entry zone</dt><dd>{px(x.zone.low)}–{px(x.zone.high)}</dd></div> : null}
                {x.reachProb !== null ? <div><dt>How likely price gets there</dt><dd>Price moved this far within a day {Math.round(x.reachProb * 100)}% of the time lately.</dd></div> : null}
                {x.tp2Needs ? <div><dt>Note</dt><dd>Take profit 2 needs {x.tp2Needs}.</dd></div> : null}
                {x.projectedTargets ? <div><dt>Note</dt><dd>No level in range, so targets come from typical recent moves.</dd></div> : null}
              </dl>
              <ZoneHistoryPanel setup={x} instrument={instrument} digits={digits} />
            </details>
          ) : null}
        </>
      ) : null}
    </article>
  );
}

// ---- Zone history -------------------------------------------------------

/** The zone and fill side a setup's order works from. A sell limit fills from below, a sell stop from above. */
function zoneQuery(x: SwingSetup, pip: number) {
  const pullback = x.kind === "PULLBACK";
  const approach: "below" | "above" = (x.side === "short") === pullback ? "below" : "above";
  let low = x.zone?.low ?? Math.min(x.level, x.entry);
  let high = x.zone?.high ?? Math.max(x.level, x.entry);
  if (high - low < 2 * pip) { const mid = (low + high) / 2; low = mid - pip; high = mid + pip; }
  return { low, high, entry: x.entry, side: x.side, approach };
}

const zoneCache = new Map<string, Promise<ZoneHistory>>();
const TREND_NAME: Record<ZoneTrend, string> = { up: "Uptrend", down: "Downtrend", sideways: "Sideways" };
const TREND_ARRIVED: Record<ZoneTrend, string> = { up: "Arrived in an uptrend", down: "Arrived in a downtrend", sideways: "Arrived in a sideways market" };

function ZoneHistoryPanel({ setup, instrument, digits }: { setup: SwingSetup; instrument: string; digits: number }) {
  const pip = 10 ** -(digits - 1);
  const q = zoneQuery(setup, pip);
  const url = apiUrl(`/api/market-control/zone-history?instrument=${encodeURIComponent(instrument)}&low=${q.low.toFixed(digits)}&high=${q.high.toFixed(digits)}&entry=${q.entry.toFixed(digits)}&side=${q.side}&approach=${q.approach}`);
  // Loads on its own as soon as the card shows; the server shares one 5-year load per pair.
  const [state, setState] = useState<{ url: string; data?: ZoneHistory; error?: string } | null>(null);
  const current = state?.url === url ? state : null;

  useEffect(() => {
    let alive = true;
    let p = zoneCache.get(url);
    if (!p) {
      p = fetch(url, { cache: "no-store" }).then(async (r) => {
        const body = (await r.json()) as ZoneHistory & { error?: string };
        if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status}).`);
        return body;
      });
      zoneCache.set(url, p);
      p.catch(() => zoneCache.delete(url));
    }
    p.then(
      (data) => { if (alive) setState({ url, data }); },
      (e: unknown) => { if (alive) setState({ url, error: e instanceof Error ? e.message : "Zone history is unavailable." }); },
    );
    return () => { alive = false; };
  }, [url]);

  const sign = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}`;
  const verb = setup.side === "short" ? "sell" : "buy";
  const zoneText = `${q.low.toFixed(digits)}–${q.high.toFixed(digits)}`;

  if (!current?.data) {
    return (
      <div className={styles.zoneBox}>
        <div className={styles.zoneHead}><b>This zone, last 5 years</b><small>{zoneText}</small></div>
        {current?.error ? <p className={styles.warning}>{current.error}</p> : <p className={styles.zoneHint}>Checking every past visit to this zone…</p>}
      </div>
    );
  }

  const h = current.data;
  const row = (k: ZoneTrend, st: ZoneTrendStats) => (
    <div key={k} className={`${styles.zoneRow} ${h.now.trend === k ? styles.zoneNow : ""}`}>
      <div className={styles.zoneRowHead}>
        <span><b>{TREND_ARRIVED[k]}</b>{h.now.trend === k ? <span className={styles.zoneTag}>Like now</span> : null}</span>
        <small>{st.visits} {st.visits === 1 ? "time" : "times"}</small>
      </div>
      {st.visits ? (
        <div className={styles.zoneNums}>
          <span><small>Went your way</small><b className="metric-number">{Math.round(st.yourWay5d * 100)}%</b></span>
          <span><small>Avg at day 5</small><b className={`metric-number ${st.avgAfter5d >= 0 ? styles.zoneGood : styles.zoneBad}`}>{sign(st.avgAfter5d)}p</b></span>
          <span><small>Best / worst</small><b className="metric-number"><i className={styles.zoneGood}>+{st.avgBest}</i> / <i className={styles.zoneBad}>−{st.avgWorst}</i></b></span>
        </div>
      ) : <small className={styles.zoneHint}>No visits in this kind of market.</small>}
    </div>
  );

  return (
    <div className={styles.zoneBox}>
      <div className={styles.zoneHead}>
        <b>This zone, last 5 years</b>
        <small>{zoneText} · {h.all.visits} visits · if you {verb} at {q.entry.toFixed(digits)}</small>
      </div>
      <p className={styles.zoneNowLine}>Right now: <b>{TREND_NAME[h.now.trend]}</b> ({sign(h.now.move20)} pips over 20 days)</p>
      {(["up", "down", "sideways"] as const).map((k) => row(k, h.byTrend[k]))}
      <p className={styles.zoneFoot}>Pips from your entry, + is your way. Best and worst are the furthest price went each way within 5 days, not which came first. Price only: no stop, spread or swap. Few visits can swing on one big move.</p>
    </div>
  );
}

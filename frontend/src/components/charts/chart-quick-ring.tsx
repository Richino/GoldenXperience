"use client";

import { useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Ellipsis, Maximize2, Minimize2, SlidersHorizontal, X } from "lucide-react";
import styles from "./chart-quick-ring.module.css";

/**
 * Quick ring for the mobile chart: a short tap on the chart itself opens a ring
 * of buttons around the finger (timeframes, indicators, fullscreen, more).
 * Drags, pinches, long-press crosshairs and taps on the chart's own buttons and
 * trade lines are left alone: only a quick, still, single-finger tap on the
 * chart canvas opens it.
 */
const TAP_MS = 350;
/** Android touchscreens report a few pixels of jitter on a still tap; mouse stays strict. */
const TAP_SLOP_PX = 8;
const TOUCH_SLOP_PX = 12;
/** How long after opening the ring ignores clicks (the opening tap's own click on Android). */
const OPENING_CLICK_MS = 450;
/** Wide enough for 10 buttons (7 timeframes + 3 tools) without touching. */
const RADIUS = 92;
const ITEM = 44;
const EDGE = 8;

export interface QuickRingProps<T extends string> {
  containerRef: RefObject<HTMLElement | null>;
  timeframes: readonly T[];
  labels: Partial<Record<T, string>>;
  timeframe: T;
  onTimeframe: (value: T) => void;
  indicatorCount: number;
  onIndicators: () => void;
  fullscreen: boolean;
  onFullscreen: () => void;
  onMore: () => void;
  disabled?: boolean;
}

type Item = { key: string; label: string; content: ReactNode; active?: boolean; badge?: number; onSelect: (e: { timeStamp: number }) => void };

export function ChartQuickRing<T extends string>(props: QuickRingProps<T>) {
  const { containerRef, disabled } = props;
  // `t`: when the ring opened, so the opening tap's own click can be ignored.
  const [at, setAt] = useState<{ x: number; y: number; t: number } | null>(null);
  // Hidden tap log for diagnosing phones: open the chart with ?ringdebug=1.
  const [debugLog, setDebugLog] = useState<string[] | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || disabled) return;
    const debug = new URLSearchParams(window.location.search).has("ringdebug");
    const t0 = performance.now();
    const log = (line: string) => {
      if (!debug) return;
      setDebugLog((prev) => [`${((performance.now() - t0) / 1000).toFixed(1)}s ${line}`, ...(prev ?? [])].slice(0, 14));
    };
    const name = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return String(target);
      const cls = typeof target.className === "string" ? target.className.split(" ")[0] : "";
      return `${target.tagName.toLowerCase()}${cls ? "." + cls.slice(0, 22) : ""}`;
    };
    const pointers = new Set<number>();
    let start: { id: number; x: number; y: number; t: number; valid: boolean } | null = null;
    // The current touch, for the browser's own tap (click) below: did it start on
    // the canvas, and did a second finger join it?
    let gesture: { valid: boolean; multi: boolean } = { valid: false, multi: false };
    const slop = (e: PointerEvent) => (e.pointerType === "mouse" ? TAP_SLOP_PX : TOUCH_SLOP_PX);
    const openAt = (clientX: number, clientY: number) => {
      const r = el.getBoundingClientRect();
      const reach = RADIUS + ITEM / 2 + EDGE;
      const clamp = (v: number, lo: number, hi: number) => (hi < lo ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
      setAt((prev) => ({
        x: clamp(clientX - r.left, reach, r.width - reach),
        y: clamp(clientY - r.top, reach, r.height - reach),
        // The opening tap's backup click re-opens at the same spot; keep the first open time.
        t: prev && performance.now() - prev.t < OPENING_CLICK_MS ? prev.t : performance.now(),
      }));
    };

    const down = (e: PointerEvent) => {
      // A primary pointer means no other finger is down. Clearing here drops any
      // finger whose lift-off never reached us, which otherwise makes every later
      // tap look like a two-finger touch (seen on Android Chrome).
      if (e.isPrimary) pointers.clear();
      pointers.add(e.pointerId);
      log(`down ${e.pointerType}#${e.pointerId}${e.isPrimary ? "" : " (2nd)"} on ${name(e.target)} n=${pointers.size}`);
      if (pointers.size > 1) { start = null; gesture.multi = true; return; }
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Only the chart canvas itself: buttons, trade chips and drag handles keep their own taps.
      const valid = e.target instanceof HTMLCanvasElement;
      // Touch and pen only: a mouse drag that ends on the canvas also fires click.
      gesture = { valid: valid && e.pointerType !== "mouse", multi: false };
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, valid };
    };
    const move = (e: PointerEvent) => {
      if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > slop(e)) {
        log(`moved ${Math.hypot(e.clientX - start.x, e.clientY - start.y).toFixed(0)}px > ${slop(e)}: not a tap`);
        start = null;
      }
    };
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      const s = start;
      start = null;
      const why = !s ? "no start (moved or 2 fingers)" : !s.valid ? "didn't start on the chart" : e.pointerId !== s.id ? "other finger"
        : e.timeStamp - s.t > TAP_MS ? `held ${(e.timeStamp - s.t).toFixed(0)}ms > ${TAP_MS}`
        : Math.hypot(e.clientX - s.x, e.clientY - s.y) > slop(e) ? `moved ${Math.hypot(e.clientX - s.x, e.clientY - s.y).toFixed(0)}px` : null;
      log(`up #${e.pointerId} on ${name(e.target)}${s ? ` ${(e.timeStamp - s.t).toFixed(0)}ms` : ""} -> ${why ? "no: " + why : "OPEN"}`);
      if (why) return;
      openAt(e.clientX, e.clientY);
    };
    // Backup: the browser's own tap. Android Chrome fires click only for a real
    // tap, with its own slop and timing, so a tap the check above misses (a bit of
    // finger roll, a slow press) still opens the ring. Drags and pinches send none.
    const click = (e: MouseEvent) => {
      log(`click on ${name(e.target)} -> ${!gesture.valid ? "no: touch didn't start on chart" : gesture.multi ? "no: 2 fingers" : "OPEN"}`);
      if (!gesture.valid || gesture.multi) return;
      gesture = { valid: false, multi: false };
      openAt(e.clientX, e.clientY);
    };
    const cancel = (e: PointerEvent) => { log(`CANCEL #${e.pointerId} on ${name(e.target)}`); pointers.delete(e.pointerId); start = null; };
    // Debug only: what reaches the page at all, even outside the chart.
    const spyDown = (e: PointerEvent) => { if (!el.contains(e.target as Node)) log(`(page) down on ${name(e.target)}`); };
    const spyTouch = (e: TouchEvent) => log(`touch${e.type.slice(5)} n=${e.touches.length}${e.defaultPrevented ? " prevented" : ""}`);
    // Android Chrome keeps a touch captured to the element it started on; when that
    // element is removed mid-tap (a ring button closing the ring), the lift-off is
    // sent outside the chart. Forget a lifted finger wherever its event lands.
    const forget = (e: PointerEvent) => { pointers.delete(e.pointerId); };

    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("click", click);
    if (debug) {
      window.addEventListener("pointerdown", spyDown, true);
      window.addEventListener("touchend", spyTouch, true);
      window.addEventListener("touchcancel", spyTouch, true);
    }
    window.addEventListener("pointerup", forget, true);
    window.addEventListener("pointercancel", forget, true);
    return () => {
      window.removeEventListener("pointerup", forget, true);
      window.removeEventListener("pointercancel", forget, true);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      el.removeEventListener("click", click);
      window.removeEventListener("pointerdown", spyDown, true);
      window.removeEventListener("touchend", spyTouch, true);
      window.removeEventListener("touchcancel", spyTouch, true);
    };
  }, [containerRef, disabled]);

  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAt(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at]);

  const debugBox = debugLog ? <pre className={styles.debugLog} aria-hidden="true">{debugLog.join("\n")}</pre> : null;
  if (!at || disabled) return debugBox;
  const p = props;
  // Android Chrome sends the click for the tap that opened the ring to whatever is
  // under the finger once the ring is drawn: the centre ✕ or a timeframe. Ignore
  // ring clicks for a moment after opening so that tap can't close it or pick.
  // Event timestamps share performance.now()'s clock.
  const justOpened = (e: { timeStamp: number }) => e.timeStamp - at.t < OPENING_CLICK_MS;
  const close = () => setAt(null);
  const pick = (fn: () => void) => (e: { timeStamp: number }) => { if (justOpened(e)) return; close(); fn(); };
  const closeFromButton = (e: { timeStamp: number }) => { if (!justOpened(e)) close(); };
  const items: Item[] = [
    ...p.timeframes.map((tf) => ({ key: tf, label: p.labels[tf] ?? tf, content: <span className={styles.tf}>{p.labels[tf] ?? tf}</span>, active: tf === p.timeframe, onSelect: pick(() => p.onTimeframe(tf)) })),
    { key: "indicators", label: "Indicators", content: <SlidersHorizontal strokeWidth={2} />, badge: p.indicatorCount, onSelect: pick(p.onIndicators) },
    { key: "fullscreen", label: p.fullscreen ? "Exit fullscreen" : "Fullscreen", content: p.fullscreen ? <Minimize2 strokeWidth={2} /> : <Maximize2 strokeWidth={2} />, onSelect: pick(p.onFullscreen) },
    { key: "more", label: "More chart tools", content: <Ellipsis strokeWidth={2} />, onSelect: pick(p.onMore) },
  ];

  return (
    <>
    {debugBox}
    <div className={styles.layer} onPointerDown={(e) => { if (e.target === e.currentTarget) { e.stopPropagation(); close(); } }}>
      <div className={styles.ring} role="menu" aria-label="Chart quick menu" style={{ left: at.x, top: at.y, "--ring-r": `${RADIUS}px`, "--ring-item": `${ITEM}px` } as CSSProperties}>
        <span className={styles.disc} aria-hidden="true" />
        {items.map((item, i) => {
          const angle = (i / items.length) * 2 * Math.PI - Math.PI / 2;
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              aria-label={item.label}
              aria-current={item.active || undefined}
              className={`${styles.item} pressable${item.active ? ` ${styles.active}` : ""}`}
              style={{ "--x": `${Math.cos(angle) * RADIUS}px`, "--y": `${Math.sin(angle) * RADIUS}px`, "--i": i } as CSSProperties}
              onClick={item.onSelect}
            >
              {item.content}
              {item.badge ? <i className={styles.badge}>{item.badge}</i> : null}
            </button>
          );
        })}
        <button type="button" className={`${styles.center} pressable`} aria-label="Close quick menu" onClick={closeFromButton}>
          <X strokeWidth={2.2} />
        </button>
      </div>
    </div>
    </>
  );
}

/**
 * "FOMC this week" note for the Market Control card.
 *
 * The figures are EUR/USD around 54 scheduled FOMC statements, 2020 – Oct 2026
 * (outputs/chop-replay-2026-12-11/fomc-squaring.mts, fomc-reaction.mts):
 * - week before: price moved against the 3-month trend in only 35% of FOMC
 *   weeks (ordinary weeks 54%): the trend usually kept going into the statement;
 * - after: the move against the trend came mostly in the first 2 hours;
 * - first hour: biggest spike about 41 pips (ordinary days 9).
 * They describe what happened, not a tested trade: mid prices, no spread.
 */
import type { EconomicCalendarEvent } from "@/lib/oanda/calendar";

const H = 3_600_000;
/** A warning ahead of time only: from the week's open (Sunday 5:00 PM New York, 69h before a Wednesday 2:00 PM statement) until the statement. */
const BEFORE = 69 * H;

/**
 * Statement days (the second day of each meeting, 2:00 PM New York).
 * Fed schedule: 2026 as published; 2027 from the revised schedule of
 * 2026-11-12. The 2027-10-26/27 meeting is strategy-only (no decision), so it
 * is left out. Update this list when the Fed publishes the next year.
 */
const STATEMENT_DAYS = [
  "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
  "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-11-17",
  "2028-01-26",
];

function usDst(dayUtc: number) {
  const d = new Date(dayUtc);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const secondSunMar = 1 + ((7 - new Date(Date.UTC(y, 2, 1)).getUTCDay()) % 7) + 7;
  const firstSunNov = 1 + ((7 - new Date(Date.UTC(y, 10, 1)).getUTCDay()) % 7);
  return (m > 3 || (m === 3 && day >= secondSunMar)) && (m < 11 || (m === 11 && day < firstSunNov));
}
/** 2:00 PM New York on that date, as a UTC timestamp. */
const statementTime = (day: string) => {
  const d = Date.parse(`${day}T00:00:00Z`);
  return d + (14 + (usDst(d) ? 4 : 5)) * H;
};
const SCHEDULED = STATEMENT_DAYS.map(statementTime);

/** The calendar feed's name for the decision; a feed time overrides the fixed schedule if the Fed moves a meeting. */
const FEED_DECISION = /^(Federal Funds Rate|FOMC Statement|Fed Interest Rate Decision)$/i;

export interface FomcNote {
  /** Statement time (epoch ms). */
  at: number;
  /** Short label for tight spaces: "FOMC Wed", "FOMC today". */
  short: string;
  text: string;
}

export function fomcNote({ instrument, now, trend, calendar = [] }: {
  instrument: string;
  now: number;
  /** The read's daily + 4-hour trend. */
  trend: "bullish" | "bearish" | "neutral";
  calendar?: EconomicCalendarEvent[];
}): FomcNote | null {
  if (!instrument.includes("USD")) return null;
  const fromFeed = calendar
    .filter((e) => e.currency === "USD" && FEED_DECISION.test(e.title.trim()))
    .map((e) => Date.parse(e.timestamp))
    .filter(Number.isFinite);
  // A feed time within a day of a scheduled one replaces it; anything else is added.
  const times = [...SCHEDULED.filter((s) => !fromFeed.some((f) => Math.abs(f - s) < 24 * H)), ...fromFeed];
  // Ahead of time only: the note disappears once the statement is out.
  const at = times.find((t) => now >= t - BEFORE && now < t);
  if (at === undefined) return null;

  const day = new Date(at).toLocaleDateString([], { weekday: "short" });
  const time = new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  const pair = instrument === "EUR_USD" ? "" : " on EUR/USD";
  const side = trend === "bearish" ? { trend: "downtrend", with: "sellers", against: "buyers" }
    : trend === "bullish" ? { trend: "uptrend", with: "buyers", against: "sellers" } : null;
  const lead = side
    ? `In past FOMC weeks${pair}, ${side.with} usually kept pushing the ${side.trend} into the statement; when ${side.against} stepped in, it was mostly after it, in the first 2 hours.`
    : `In past FOMC weeks${pair}, the trend usually kept going into the statement; moves against it came mostly after, in the first 2 hours.`;
  return {
    at,
    short: sameDay ? "FOMC today" : `FOMC ${day}`,
    text: `FOMC ${sameDay ? "today" : day} ${time}. ${lead} The first hour often spikes about 40 pips both ways.`,
  };
}

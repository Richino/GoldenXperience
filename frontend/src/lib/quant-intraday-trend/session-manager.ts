import { DAY, MINUTE, type Session } from "./types";

const clocks = new Map<string, Intl.DateTimeFormat>();
export function local(time: number, zone: string) {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    clocks.set(zone, clock);
  }
  const value = clock.format(time);
  const day = Number(value.slice(0, 2)), month = Number(value.slice(3, 5)), year = Number(value.slice(6, 10));
  const minute = Number(value.slice(12, 14)) * 60 + Number(value.slice(15, 17));
  const date = Date.UTC(year, month - 1, day);
  return { date, minute, weekday: new Date(date).getUTCDay() };
}

const zones = [
  ["Tokyo", "Asia/Tokyo", 9 * 60, 18 * 60],
  ["London", "Europe/London", 8 * 60, 16 * 60 + 30],
  ["New York", "America/New_York", 8 * 60, 16 * 60 + 55],
] as const;

export function marketSessions(time: number, reference = false): Session[] {
  const defs = reference ? [["Reference", "America/New_York", 9 * 60 + 30, 15 * 60 + 55] as const] : zones;
  const sessions: Session[] = [];
  for (const [name, zone, start, end] of defs) {
    const l = local(time, zone);
    if (l.weekday < 1 || l.weekday > 5 || l.minute < start || l.minute >= end) continue;
    sessions.push({ name, start: time - (l.minute - start) * MINUTE, end: time + (end - l.minute) * MINUTE });
  }
  const london = sessions.find(s => s.name === "London");
  const ny = sessions.find(s => s.name === "New York");
  if (london && ny) sessions.push({ name: "Overlap", start: Math.max(london.start, ny.start), end: Math.min(london.end, ny.end) });
  if (!reference) {
    const utc = Math.floor(time / DAY) * DAY;
    sessions.push({ name: "Off-session", start: utc, end: utc + DAY });
  }
  return sessions;
}

export function eligibleAt(time: number, reference: boolean) {
  const { minute, weekday } = local(time, "America/New_York");
  if (reference) return weekday >= 1 && weekday <= 5 && minute >= 580 && minute <= 900;
  if (weekday === 6 || (weekday === 0 && minute < 17 * 60 + 15) || (weekday === 5 && minute >= 16 * 60 + 55)) return false;
  return minute < 16 * 60 + 55 || minute >= 17 * 60 + 15;
}

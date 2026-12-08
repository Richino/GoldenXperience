import { MINUTE, type Bar, type Session, type SessionName } from "./types";

type Sample = { movement: number; spread: number };
type Profile = { session: Session; open?: number; slots: Map<number, Sample> };
export class NoiseBands {
  private completed = new Map<SessionName, Profile[]>();
  private active = new Map<SessionName, Profile>();

  observe(s: Session, bar: Bar, length: number, multiplier: number, percentile: number | null) {
    let p = this.active.get(s.name);
    let history = this.completed.get(s.name);
    if (!history) this.completed.set(s.name, history = []);
    if (p?.session.start !== s.start) {
      if (p?.open !== undefined && p.session.end <= s.start) {
        history.push(p);
        if (history.length > length) history.shift();
      }
      p = { session: s, slots: new Map() };
      this.active.set(s.name, p);
    }
    if (s.start === bar.time) p.open = bar.mid.open;
    const slot = (bar.end - s.start) / MINUTE;
    if (p.open === undefined) return null;
    p.slots.set(slot, {
      movement: Math.abs(bar.mid.close / p.open - 1),
      spread: bar.ask.close - bar.bid.close,
    });
    const samples = history.flatMap(old => {
      const sample = old.slots.get(slot);
      return sample ? [sample] : [];
    });
    if (history.length < length || samples.length < Math.ceil(length * 0.8)) return null;
    const mean = (sample: Sample[]) => sample.reduce((sum, v) => sum + v.movement, 0) / sample.length;
    const moves = percentile === null ? null : samples.map(s => s.movement).sort((a, b) => a - b);
    const width = multiplier * (moves ? moves[Math.max(0, Math.ceil(moves.length * percentile!) - 1)] : mean(samples));
    return {
      upper: p.open * (1 + width), lower: p.open * (1 - width),
      spread: samples.reduce((sum, x) => sum + x.spread, 0) / samples.length,
    };
  }
}

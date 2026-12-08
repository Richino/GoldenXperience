import type { RegimeRead, RiskRead, Timeframe, TimeframeAssessment } from "./types";

const BIAS_EDGE = 0.1;
const bias = (score: number | undefined) => (score === undefined ? "neutral" : score >= BIAS_EDGE ? "bullish" : score <= -BIAS_EDGE ? "bearish" : "neutral");

/**
 * Rule-based phase. D1+H4 set the bias, H1+M15 the current swing. A reversal
 * is only "potential" and only when HIGHER-timeframe structure has a CHoCH
 * against the bias; a lower-timeframe flip alone is a pullback.
 */
export function classifyRegime(tfs: Partial<Record<Timeframe, TimeframeAssessment>>, risk: Pick<RiskRead, "volatility">): RegimeRead {
  const d1 = tfs.D1;
  const h4 = tfs.H4;
  const h1 = tfs.H1;
  const m15 = tfs.M15;
  const reasons: string[] = [];
  if (!d1 || !h4 || !h1) {
    return { phase: "INSUFFICIENT_DATA", higherBias: "neutral", lowerBias: "neutral", reasons: ["D1, H4 and H1 all need enough closed candles."], reversalRisk: "LOW" };
  }
  const higherScore = (d1.score * 0.3 + h4.score * 0.35) / 0.65;
  const lowerScore = m15 ? (h1.score * 0.25 + m15.score * 0.1) / 0.35 : h1.score;
  const higherBias = bias(higherScore);
  const lowerBias = bias(lowerScore);

  const h4Choch = h4.structure.lastEvent?.kind === "CHOCH" && (h4.structure.barsSinceEvent ?? 999) <= 12;
  const h4ChochDir = h4Choch ? h4.structure.lastEvent!.direction : null;
  const d1Choch = d1.structure.lastEvent?.kind === "CHOCH" && (d1.structure.barsSinceEvent ?? 999) <= 5 ? d1.structure.lastEvent!.direction : null;

  let reversalRisk: RegimeRead["reversalRisk"] = "LOW";
  if (higherBias !== "neutral" && (h4ChochDir && h4ChochDir !== higherBias)) reversalRisk = d1Choch && d1Choch !== higherBias ? "HIGH" : "ELEVATED";

  if (risk.volatility === "ABNORMAL") {
    reasons.push("ATR or candle size is far above normal for this pair.");
    return { phase: "ABNORMAL_VOLATILITY", higherBias, lowerBias, reasons, reversalRisk };
  }

  // Overextended: the 20-bar ATR-normalised ROC is near saturation (tanh > 0.9,
  // i.e. > ~2.2 random-walk sigmas) on both H4 and H1 in the same direction.
  const h4Roc = h4.momentum.roc["20"] ?? 0;
  const h1Roc = h1.momentum.roc["20"] ?? 0;
  if (Math.abs(h4Roc) > 0.9 && Math.abs(h1Roc) > 0.9 && Math.sign(h4Roc) === Math.sign(h1Roc)) {
    reasons.push("H4 and H1 20-bar moves are both near 2+ random-walk sigmas in one direction.");
    return { phase: "OVEREXTENDED", higherBias, lowerBias, reasons, reversalRisk };
  }

  if (h4ChochDir && higherBias !== "neutral" && h4ChochDir !== higherBias && lowerBias === h4ChochDir) {
    reasons.push(`H4 printed a ${h4ChochDir} change of character against the ${higherBias} D1/H4 bias, and H1/M15 agree.`);
    return { phase: h4ChochDir === "bullish" ? "POTENTIAL_BULLISH_REVERSAL" : "POTENTIAL_BEARISH_REVERSAL", higherBias, lowerBias, reasons, reversalRisk };
  }

  if (higherBias === "neutral" || h4.trend.strength < 0.25) {
    reasons.push(higherBias === "neutral" ? "D1/H4 scores are close to zero." : "H4 trend strength is low (ADX/efficiency).");
    return { phase: "CONSOLIDATION", higherBias, lowerBias, reasons, reversalRisk };
  }

  if (lowerBias === higherBias || lowerBias === "neutral") {
    reasons.push(`D1/H4 are ${higherBias} and H1/M15 are not against them.`);
    return { phase: higherBias === "bullish" ? "BULLISH_CONTINUATION" : "BEARISH_CONTINUATION", higherBias, lowerBias, reasons, reversalRisk };
  }

  // Lower timeframes against the higher bias without H4 structural confirmation.
  // Named by the direction of the counter-move, as in the spec: D1/H4 bearish
  // with H1/M15 bullish is a BULLISH pullback within a bearish trend.
  reasons.push(`D1/H4 are ${higherBias} while H1/M15 are ${lowerBias}: a ${lowerBias} pullback inside the ${higherBias} trend, not a confirmed reversal.`);
  return {
    phase: lowerBias === "bullish" ? "BULLISH_PULLBACK" : "BEARISH_PULLBACK",
    higherBias,
    lowerBias,
    reasons,
    reversalRisk,
  };
}

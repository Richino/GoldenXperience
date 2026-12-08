# Market Control v1 — Phases 1–2 report (EUR/USD)

**Verdict: NO_EDGE.** The buyer/seller control score doesn't predict EUR/USD direction at any horizon from 12 hours to 5 days. On data it had never seen, it did no better than a coin flip or the simple baselines. Every horizon lost money after spread. Following the spec's own rule, Phases 3–5 (pullback and continuation setups, entry confirmation, the trade generator) are **not built**: the spec only allows them "once the market control engine has been validated".

Reproduce:

```
cd frontend
npx tsx scripts/market-control/fetch-history.mts ../outputs/market-control-cache EUR_USD 2019-01-01T00:00:00Z
npx tsx scripts/market-control/backtest.mts ../outputs/market-control-cache ../api-server/research-v2/market-control-v1 EUR_USD
npm run market-control:test
```

Full numbers are in `summary.json`. The console output is in `outputs/market-control-cache/backtest-run.txt`.

## Phase 1: what was built

The code is in `frontend/src/lib/market-control/`. It's pure TypeScript with no I/O, so the API server can import it the same way it already imports analyze-v2.

| Module | What it computes |
|---|---|
| `market-structure.ts` | Confirmed pivots (reach 3, confirmed only after 3 closed bars), BOS/CHoCH from closes beyond the latest *already-confirmed* swing, HH/HL sequence, position in the swing range, break consistency. |
| `momentum.ts` | ROC over 5/10/20 bars divided by ATR·√k (one random-walk sigma), EMA20 slope in ATR, candle-direction consistency, acceleration (short vs long ROC). |
| `pressure.ts` | Body/range pressure, close location, wick rejection, consecutive run, displacement, optionally weighted by OANDA tick volume. Labelled an *estimate*, not order flow. |
| `trend-strength.ts` | ADX/+DI/−DI, EMA 20/50/200 order, signed Kaufman efficiency, persistence above EMA50. ADX only scales the score; DI, EMAs and efficiency set its direction. |
| `support-resistance.ts` | Swing levels, previous day and week high/low, 20-bar range edges, recently broken structure, clustered within 0.35 ATR. Each level is scored on touches, rejection, recency and source. |
| `timeframe-scoring.ts` | The spec formulas exactly: 0.35/0.25/0.20/0.10/0.10 per timeframe and 0.30/0.35/0.25/0.10 across timeframes. Weights are renormalised when a timeframe lacks data. Classification bands are symmetric, and a value on a boundary goes to the stronger class. |
| `market-regime.ts` | Rule-based phase. A reversal needs an H4 CHoCH against the D1/H4 bias; a lower-timeframe flip alone counts as a pullback. |
| `risk-engine.ts` | Spread vs. its recent average, ATR expansion, abnormal candle, gap, session, rollover, low liquidity, D1/H4 conflict. Always carries the price-only disclaimer. |
| `data-provider.ts` | Converts app candles; `CandleSeriesIndex.closedAsOf(t)` returns only candles closed by `t`. |
| `engine.ts` | `computeMarketControl()`: deterministic, with a provisional flag when a forming candle is passed in. |
| `backtesting.ts` | Bid/ask forward labels, metrics, purged splits, seeded random baseline. |
| `configuration.ts` | Every weight, lookback, period and threshold. All of them are hypotheses, none fitted. |

Tests: `npm run market-control:test` (11 pass). They cover:

- Mirrored prices produce exactly negated components, so the maths has no built-in long bias.
- The output is deterministic.
- Pivots and BOS/CHoCH don't repaint when future bars arrive.
- Point-in-time slicing excludes candles that haven't closed.
- Appending future candles doesn't change a past read.
- Classification boundaries behave as specified.
- ADX doesn't set direction.
- A timeframe without enough data has its weight redistributed.

## Phase 2: test design

- **Data:** OANDA EUR/USD, 2019-01 to 2026-12. D1 (17:00 New York alignment), H4, H1 and M15 mid candles, plus M15 bid/ask.
- **Decisions:** every H4 close from 2020-01-06, 10,783 in total. Each decision sees only candles closed by then, using the spec's lookbacks.
- **Execution:** entry at the next M15 open on the executable side (ask to buy, bid to sell). Exit at the M15 close at the horizon on the opposite side. Slippage is 0.2 pip per side. The real OANDA spread is applied on both legs.
- **Splits:** train 2020–2022, validation 2023-01 to 2024-06, untouched test 2024-07 onward. Any decision whose horizon crosses a split boundary is dropped.
- **Walk-forward:** each year, the threshold (55, 60, 65 or 70) is chosen on all earlier years, then applied to that year.
- **Significance:** z-scores use an effective sample size divided by horizon ÷ 4h, because decisions overlap.

## Results

Directional accuracy and net pips per trade, for Market Control at buyer control ≥55 / ≤45. Trades don't overlap: a new trade starts only after the previous one exits.

| Horizon | Train acc | Validation acc | **Test acc** | Test net/trade | Test PF |
|---|---|---|---|---|---|
| 12h | 48.6% | 46.0% | **49.1%** | −2.3p | 0.83 |
| 24h | 49.7% | 46.4% | **49.0%** | −2.3p | 0.87 |
| 48h | 49.0% | 45.5% | **51.3%** | −0.1p | 1.00 |
| 72h | 48.7% | 45.3% | **50.3%** | −3.2p | 0.89 |
| 5d | 49.0% | — | **49.6%** | +0.8p | 1.02 |

- **No |z| above 2** for Market Control at any threshold, split or horizon.
- **Stricter thresholds are not better.** At ≥65 the validation accuracy fell to 37–44%, which is noise in the wrong direction.
- **Walk-forward (24h, threshold chosen on earlier years):** 46.9% accuracy, 600 trades, **−3.65 pips/trade**, PF 0.80, max drawdown 2,535 pips.
- **The spread is the loss.** Gross expectancy before costs is about 0 (−1.4 to +1 pip); net is −2 to −3 pips per trade.

Baselines on the test split, 24h:

| Baseline | Accuracy | Net/trade |
|---|---|---|
| Random | 51.2% | −1.1p |
| Majority class | 53.5% (balanced 50.0%) | −2.0p |
| EMA20/50 | 47.9% | −3.6p |
| Previous period | 49.9% | −1.4p |
| H4 structure alone | 50.7% | +0.3p |

Market Control didn't beat even the random baseline. Plain H4 structure was the least bad, at 50–53% and PF about 1.0, which is also not significant.

**Components** (train + validation, 24h, sign of each part): every timeframe score and every H4 component landed at 48.2–49.6%. None carries direction on its own, so combining them can't create any.

**By phase, session and year:** all close to 50%.

- "Bullish continuation" calls were right 44.1% of the time (z −2.0). That's one cell among many tested, so it's not a finding.
- The "reversal" cells hold 2 and 14 signals, too few to read.
- By year, accuracy ranged from 45% to 55% and changed sign between years.

## Descriptive panel (2026-12-08)

After the NO_EDGE result, the user asked for the panel as a description of the chart, with no setups.

- **API:** `GET /api/market-control?instrument=…` (`api-server/src/market-control-service.ts`). It reads the server's existing OANDA candle cache.
  - The confirmed read uses only closed candles and is cached until the next M15 close.
  - The provisional read adds the forming candles and the live spread. It is reused for 15 seconds.
  - History is buyer control at each of the last 60 H4 closes, each computed as of that close.
  - The spread baseline builds up in memory while the panel is open, so "spread vs. normal" starts empty after a server restart.
- **UI:** `MarketControlCard` sits in the chart's side column, which shows only on desktop. It has a details sheet with:
  - Confirmed/live toggle
  - History chart
  - Per-timeframe component inspector
  - Levels near price
  - Conditions
  - The math
  - This report's out-of-sample record
- **Polling:** once a minute. Polls are skipped while the tab is hidden, and the panel refreshes when the tab comes back.
- **Wording:** levels are labelled "where price reacted before, not entry zones". The card states that it is not a forecast.

## Limitations

- EUR/USD only.
- Exits are hold-to-horizon only. There's no stop or target in Phase 2; that belongs to the Phase 4 setup generator, which was gated off.
- Rollover financing (swap) is not modelled.
- The test split has now been looked at once. Do not tune weights or thresholds against it.
- Tick volume is the count of price updates, not traded volume.

## Consistent with earlier research

This matches every prior price-only EUR/USD direction study in this repo (direction-model-v1, exogenous-v1, swing-trend-line, the 4-strategy replay). The direction information isn't in OHLC data. The math here is fine as a **description** of the current state (which side has been in control). It is **not** a forecast, and the UI must not present it as one.

## Setup replay (2026-12-08)

The user asked for pullback and continuation entries, so I built `trade-setup-generator.ts` and replayed it.

How the setups are built:
- **Side:** the daily plus 4-hour bias.
- **Pullback:** a limit order at the strongest H4/H1 level behind price, between 0.3 and 3 ATR away. The stop sits 0.25 H1 ATR past the zone.
- **Continuation:** a stop order just past the last confirmed 1h swing. The stop goes at the last opposite swing.
- **Targets:** the next levels ahead, with a 1.5R/2.5R fallback when no level is close enough.
- **Status:** checked against the last closed 15m candle (rejection candle or 15m break of structure).

How the replay was run:
- Every H4 close from 2020 to 2026, using real bid/ask and 0.2 pip slippage.
- Orders rest for 24h; filled trades are held at most 5 days.
- If the stop and target are both hit inside one 15m bar, the stop counts first.
- Only one order per setup type is open at a time.

| Setup | Trades | Win rate | Avg R (all) | Train | Validation | Test | Mirror (opposite side) |
|---|---|---|---|---|---|---|---|
| Pullback, TP1 | 910 | 40.8% | **−0.086** | +0.005 | −0.226 | −0.108 | −0.144 |
| Pullback, TP2 | 879 | 22.8% | −0.212 | −0.146 | −0.360 | −0.200 | −0.157 |
| Continuation, TP1 | 286 | 42.0% | −0.034 | −0.033 | −0.162 | +0.045 | −0.247 |
| Continuation, TP2 | 264 | 37.9% | **+0.082** | +0.084 | −0.092 | +0.204 | −0.242 |

- **Pullback:** loses after spread.
- **Continuation:** reaching TP2 is slightly positive and beats its mirror by about 0.3R. But validation was negative and n = 264, so the t-statistic is about 1. It is not proven.
- Both targets are reported, so showing TP2 on the card is a choice I made after seeing the results; keep that in mind when reading it.
- The panel shows each setup's record next to it.

## No-stop replay (2026-12-07)

Same setups and fills as above. Three exit rules: **hard** stop, **close** (exit on a 15m close past the old stop), **none** (exit only at the target or after 5 days). EUR/USD 2020–2026, bid/ask, 0.2 pip slippage a side. Swap/financing on multi-day holds is **not** modelled.

| Setup | Exit | n | Hit | Avg pips | PF | Train / Val / Test pips | Avg loser | Worst open |
|---|---|---|---|---|---|---|---|---|
| Pullback TP1 | hard | 910 | 40.8% | −0.7 | 0.86 | | −8p | 76p |
| Pullback TP1 | close | 894 | 61.3% | +1.5 | 1.33 | | −12p | 76p |
| Pullback TP1 | **none** | 756 | 92.9% | **+3.8** | 1.61 | +3.8 / +1.7 / +5.2 | **−88p** | **363p** |
| Pullback TP1 mirror | none | 869 | 89.2% | +0.2 | 1.02 | 0.0 / +1.4 / −0.6 | −91p | 381p |
| Continuation TP2 | none | 231 | 56.3% | +0.3 | 1.01 | −2.0 / +1.1 / +3.4 | −74p | 379p |

Reading: removing the stop turns the pullback from a loser into a small winner in every split, and the mirror is flat, so the side matters. The shape is many ~6-pip wins against rare ~90-pip losers (p90 open loss 70p, worst 363p, max drawdown 578p). Continuation stays ≈ break-even. The card now shows entry, TP1/TP2 with pip distance, "No stop · closes at target or after 5 days", and this record.

### Near-level breakouts: warning instead of skip (2026-12-07)

The continuation used to be skipped when the next level past the breakout sat within half the old stop distance. It now trades with a warning. No-stop replay, TP2:

| Group | n | Hit | Avg pips | PF |
|---|---|---|---|---|
| Clear breakouts only (old rule) | 231 | 56.3% | +0.3 | 1.01 |
| Warned breakouts only | 389 | 56.3% | +3.7 | 1.12 |
| All, one at a time (new rule) | 419 | 56.3% | **+6.1** | 1.20 |
| All, mirror | 386 | 57.5% | −0.8 | 0.97 |

New rule by split: train +5.0p, validation −3.7p, test +14.4p. Losers avg −70p, worst open −379p. The skip was hurting, but the continuation still lost in 2023–24 and is not proven. Only abnormal conditions (risk engine) still block a setup.

## Four setups: near and far (2026-12-07)

Each kind now has a NEAR and a FAR version. Pullback near = the closest H4/H1 level behind price; far = the strongest level at least 0.75 H1 ATR further back. Continuation near = the closest 15m/1h swing beyond price; far = the closest 1h/4h swing at least 0.75 H1 ATR past that. Near-level breakouts carry a warning and are traded. No-stop replay (target or 5 days), EUR/USD 2020–2026, 24h order life:

| Setup | Target | Filled | n | Hit | Avg pips | Train / Val / Test | Mirror avg | Worst open |
|---|---|---|---|---|---|---|---|---|
| Pullback near | TP1 | 82% | 1381 | 88.8% | +1.3 | +1.5 / +3.0 / −0.1 | +0.2 | −363p |
| Pullback far | TP1 | 31% | 482 | 92.9% | **+3.5** | +5.2 / +0.3 / +3.3 | +1.5 | −265p |
| Continuation near | TP2 | 83% | 505 | 59.2% | +2.3 | +6.1 / −0.5 / −0.2 | +1.0 | −412p |
| Continuation far | TP2 | 50% | 360 | 55.3% | +2.1 | +1.7 / +4.1 / +1.2 | −1.2 | −369p |

Reading: the earlier single pullback (+3.8p) owed its result to the strongest level, which is now the far pullback. The near pullback is break-even and its mirror matches it. Continuations are small. The edge over the mirror is 1–3 pips at best, and losers still average 70–90 pips. The earlier continuation figure of +6.1p used a different trigger and no longer applies.

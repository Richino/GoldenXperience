# Swing setup generator v2 vs current generator — EUR/USD

Run: `cd frontend && npx tsx scripts/market-control/backtest-swing.mts` (about 15 s). Output: `summary.json` here, trade ledger `outputs/market-control-cache/swing-v2-ledger.csv`, console log `outputs/market-control-cache/swing-v2-run.txt`.

**Verdict: do not replace the current generator with v2. Neither generator has an edge.** The v2 pullback loses (−7.0 pips, −0.35R a trade). The v2 continuation is slightly positive but has only 32 trades, and its validation period lost money. Every variant was negative on 2020 to mid-2024, so the frozen selection found nothing to promote. The current card's numbers were overstated. After the audit, all four current setups come out at about 0 pips a trade, and the card now shows the audited figures.

## 1. What was wrong with the original

- **Entries and targets were too close.** Entries were 2–15 pips from price and targets 5–15 pips away. The cost of a trade is about 1.5 pips round trip, which is 10–30% of a target that small.
- **No stop.** With no stop, the downside was every losing trade at around −89 pips, with dips as deep as −412 pips. A 90% target hit rate hid this.
- **Mislabeled statistics.** The card's "hit TP" rate was the share of trades that closed with any profit, timeouts included. For the near continuation that was 58%, but the real TP2 hit rate is 37%.
- **Optimistic replay.** The old replay allowed a fill and a target hit in the same 15-minute bar, whose order the M15 data cannot show. It also charged no overnight financing on trades held up to 5 days. Together these turned about 0 pips into the +1.3 and +3.5 pips the card showed.

### Audit of "89% hit, +1.3 pips, losers −88"

This is the near pullback, no stop, TP1, before financing, recomputed from the trade ledger:

- 1,295 filled trades.
- 87.6% closed in profit, and 87.0% exited at the target.
- The average win was **+12.6 pips**, not 5. The 5-pip TP on the screenshot was that moment's target. Targets vary, and the historical average win is 12.6 pips.
- The average loss was −86.7 pips.
- Expectancy is 0.876 × 12.6 + 0.124 × (−86.7) = +0.35 pips, which matches the ledger exactly.

The spec's −5.23 pips used a 5-pip win, which is the wrong average. The card's +1.3 came from the old replay rules. With financing (0.5 pip a night) the figure is −0.2 pips; in the 2024–26 test period it is −1.5 pips.

## 2. What v2 does (`swing-setup-generator.ts`)

**Direction**
- Direction comes from D1 + H4 (H4 alone is tested as a variant).
- When H1/M15 move against that direction, it's a pullback, not a new direction.
- NO_TRADE in consolidation, abnormal volatility, a potential reversal against the trend, or spread/rollover conditions.

**Sizing**
- Everything is sized from the average daily range (D1 ATR(14); EUR/USD is about 60–100 pips).
- Entry bands: near 0.20–0.35 ADR, standard 0.35–0.55, extended 0.55–0.85 (about 15–25, 25–40 and 40–60 pips at a 70-pip ADR).

**Pullback**
- The pullback level is the best-ranked D1/H4/H1 level behind price, merged across timeframes.
- Ranking: timeframe 45%, rejection 15%, recency 15%, prev-day/prev-week/flipped level 10%, 24h reach probability 15%.
- The number of touches is deliberately not used in the ranking (tested in section 5).
- A level is skipped if fewer than 20% of the last 30 days' 24-hour windows moved that far.
- Zone: ±0.25 H1 ATR.
- Stop: past the zone, or past a confirmed H1 swing just beyond it, plus 0.5 H1 ATR plus the spread.

**Continuation**
- The trigger is the best-ranked level or H1/H4 swing beyond price, within the same distance bands.
- Entry: trigger + 0.1 H1 ATR + half the spread.
- Stop: 1.5 H1 ATR back past the broken level, or a confirmed H1 swing between the level and price, plus buffer and spread.

**Targets**
- TP1 is the next level or H4/D1 swing at least 0.4 ADR from the entry. TP2 is at least 0.8 ADR away, and also at least 0.25 ADR past TP1.
- Major structure (a daily level or swing, or a previous-week extreme) caps TP1. If major structure is closer than 0.4 ADR, the setup is NO_TRADE.
- A TP2 that lies past major structure is labeled with the break it needs.
- When no level is in range, targets come from the median (TP1) and 75th-percentile (TP2) 3-day move of the last 60 days, and are flagged as projected.

**Rejections**
- A stop wider than 0.6 ADR gives NO_TRADE.
- Reward/risk to TP1 below 1:1.5 after spread and slippage gives NO_TRADE.

**Statuses**
- The statuses are WAITING_FOR_PRICE, WAITING_FOR_CONFIRMATION, READY, OVEREXTENDED, INVALIDATED and NO_TRADE.
- READY needs a closed M15 confirmation and a reward/risk recalculated from the current price that still passes 1:1.5.
- Each setup carries three separate pieces: pre-entry invalidation, post-entry invalidation and the protective stop.

**API and replacements**
- `/api/market-control` returns `swing` next to the old setups. When a setup changes between candle closes, it gives the reason (`describeReplacement`).
- The panel still shows the old setups, because v2 did not validate.

**Design fixes made after a first run.** These were based only on generation counts, before any performance was read:
- "Major" structure had included every H4 swing. That rejected 90% of pullbacks, so it was narrowed to daily structure and previous-week extremes.
- The continuation stop had been placed behind the last H1 swing on the far side of price. That made 3,260 of 10,783 stops too wide, so it moved to past the broken level.

After these fixes the parameters were frozen.

## 3. Execution assumptions (same for old and new)

- Decisions at every H4 close from 2020-01-06 to 2026-12 (10,783).
- EUR/USD M15 bid/ask. Buys fill on the ask, sells on the bid. 0.2 pip slippage on stop and market fills.
- Stop first when a bar touches both the stop and a target. On the fill bar only the stop is checked.
- Confirmation entries fill at the next bar's open after a closed confirming M15 candle. Reward/risk is recalculated from that fill, and the trade is skipped if it fails. Never a retroactive fill at the limit.
- Financing: 0.5 pip per position per rollover at 21:00 UTC, Wednesday ×3. Sensitivity runs at 0 and 1.0.
- One trade at a time per stream. Orders live 24 hours (4 hours in the "dynamic" variant).
- Splits: train 2020–22, validation 2023 to mid-2024, test mid-2024 to 2026.
- Denominators: fill rate is over orders placed; every other percentage is over filled trades.

## 4. Results

### v2 primary (confirmation entry, half off at TP1 then the rest to TP2 with a break-even stop, hard stop, 120h max hold)

| | Orders | Fill | Trades | Win | Pips / trade | R / trade | PF | Avg win | Avg loss | Worst | Max DD | Max losses in a row | Hold | TP1 hit | TP2 hit | Stopped |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Pullback | 332 | 29% | 96 | 20% | **−7.0** | −0.35 | 0.54 | +42 | −19 | −52 | 759p | 10 | 16h | 20% | 8% | 80% |
| Continuation | 969 | 3% | 32 | 41% | +4.1 | +0.27 | 1.19 | +64 | −37 | −63 | 265p | 5 | 29h | 38% | 16% | 59% |

Pips per trade by split (train / validation / test):
- Pullback: −10.0 / −9.9 / −0.3.
- Continuation: +1.8 / −20.0 (4 trades) / +16.5 (11 trades).

Pullback by year: −14.2, −3.9, −11.7, −8.7, −1.4, −5.2 and +0.1 pips a trade for 2020–2026.

Pullback by session: Asia −14.3, London −8.5, Overlap −6.7, New York +2.2 (18 trades).

The continuation's 3% fill rate means that by the time a 15-minute breakout candle closes, price is usually too far from the stop for 1:1.5 to TP1.

### v2 variants (whole period, pips a trade)

| Variant | Pullback | Continuation |
|---|---|---|
| Resting order instead of confirmation | −4.9 (158) | −6.4 (150) |
| TP1 only / TP2 only | −6.6 / −8.4 | +7.3 / +2.8 (33 / 32) |
| 48h hold | −6.6 | +2.3 |
| Dynamic (re-placed every H4) | −5.7 (64) | +5.8 (23) |
| H4-only alignment | −6.1 | +7.4 (30) |
| Stop buffer 0.25 / 1.0 H1 ATR | −6.8 / −6.4 | −5.2 / +4.1 |
| Near / standard / extended band | −7.5 / −0.5 / −3.4 | −2.3 / +2.3 (5) / one trade |
| No stop (experimental) | −4.6, losers −70, worst −281 | +0.5, worst −149 |
| **Mirror (opposite side)** | **+1.1** (172) | −1.3 (9) |
| Financing 0 / 1.0 | −6.8 / −7.2 | +4.7 / +3.5 |

The mirror pullback does better than the real one. The v2 direction plus structure adds nothing to the pullback.

**Frozen selection.** The best variant on 2020 to mid-2024 with at least 80 trades was used for each kind:
- Pullback: resting order, −7.6 pips on the selection period, then +0.2 in test.
- Continuation: resting order, −9.5 pips on the selection period, then +1.2 in test.

Both were negative where they were chosen, so nothing qualifies.

### Current generator under the same accounting

| Setup (as on the card) | Orders | Fill | Trades | Target hit | In profit | Pips / trade | Avg win | Avg loss | Worst | Deepest dip | Test |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Pullback near, no stop, TP1 | 1598 | 81% | 1295 | 87% | 88% | −0.2 | +12 | −89 | −340 | −363 | −1.5 |
| Pullback far, no stop, TP1 | 1503 | 31% | 469 | 90% | 90% | +0.5 | +10 | −89 | −241 | −329 | +0.8 |
| Continuation near, no stop, TP2 | 607 | 83% | 505 | 37% | 58% | +0.3 | +56 | −77 | −388 | −412 | −2.3 |
| Continuation far, no stop, TP2 | 717 | 50% | 360 | 31% | 54% | 0.0 | +62 | −73 | −315 | −369 | −0.8 |

With a hard stop, the current setups make −2.2, −2.2, −3.0 and 0.0 pips a trade.

### Share of orders filled within 24 hours

- v2 pullback: 29% (resting: 49%).
- v2 continuation: 3% (resting: 39%).
- Current setups: 81%, 31%, 83% and 50%.

## 5. Repeated touches

Primary v2 pullbacks by the level's touch count:

| Touches | Trades | Pips / trade |
|---|---|---|
| 0–1 | 18 | +2.2 |
| 2–3 | 20 | −5.3 |
| 4–6 | 31 | −17.2 |
| 7+ | 27 | −2.6 |

More touches did not help: well-tested levels did worse. The samples are small.

## 6. Recommendation

- **Keep the current generator on the card, with the audited numbers.** Every setup is labeled "No edge". (2026-12-07: at the user's request the panel now shows v2 setups instead, each with its own past record: pullback "Losing so far", continuation "Too few trades to trust". The old setups remain in the API.)
- **Do not ship v2 to the panel as a recommendation.** Its own structural rules lose on the pullback and are too thin to judge on the continuation.
- The v2 code stays available in the API for comparison and paper observation.
- The best lead is a structural swing continuation entered on the break itself: 32–33 confirmed trades at +4 to +7 pips, and 150 resting trades at −6.4. It needs a much larger sample (other pairs or more years) before it means anything.

## v2.1 — always four setups (2026-12-07)

At the user's request the generator (`swing-setups-v2.1`) now always returns four setups: pullback close, pullback far, continuation close, continuation far. Nothing is hidden. A setup that breaks a rule (reward/risk under 1:1.5, stop too wide, little room before a major level, unlikely to be reached, no chart level so placed by daily range, daily/4-hour disagreement) is still shown, marked `WEAK`, with the reasons as warnings. Direction falls back from D1+H4 agreement to H4 alone to buyer/seller control.

Replay (EUR/USD 2020–2026, confirmation entry, half at TP1 then break-even, hard stop, 120h, financing 0.5 pip/night; fill rate over orders, the rest over filled trades):

| Setup | Fill | Trades | Avg pips | Avg R | Win / loss | Worst | TP1 | Stopped |
|---|---|---|---|---|---|---|---|---|
| Pullback close | 26% | 523 | −3.8 | −0.26 | +41 / −17 | −60 | 22% | 78% |
| Pullback far | 6% | 117 | −4.9 | −0.35 | +37 / −18 | −61 | 22% | 77% |
| Continuation close | 3% | 212 | −1.7 | −0.02 | +43 / −24 | −63 | 32% | 67% |
| Continuation far (confirm) | 0.03% | 3 | −22.0 | — | — | −61 | — | — |
| Continuation far (resting order) | 16% | 292 | −4.5 | −0.16 | +30 / −30 | −72 | 42% | 58% |

- Setups that pass every rule (`OK`) and warned ones (`WEAK`) did about the same: pullback close −3.9 vs −3.7 pips; continuation close −1.8 vs −1.4 pips. The warnings don't separate good from bad trades.
- Mirrors (opposite direction) are no worse: pullback close −0.6, pullback far −2.5, continuation close −2.0 pips.
- Verdict unchanged: **NO_EDGE**. The card labels all four "Losing" and shows these records; continuation far shows the resting-order record because confirmation almost never fills it.

# Quantitative Intraday Trend Engine

QITE is an offline, deterministic strategy research engine with a read-only EUR/USD dashboard at **Quant Lab → Intraday Trend Engine**. The baseline and the research variants use price and session data. The dashboard runs inside the authenticated workspace and polls the API only while its own page is visible. The API calculates recent conditions on demand. Historical simulations run separately on the CLI. Paper and live execution are disabled.

## Signals

- **Trend.** For longs, the completed close is above the moving average and the one-bar slope is positive. Shorts use the opposite inequalities. EMA starts with a simple mean and uses alpha (2/(n+1)). Optional H1, H4 and D1 checks use the latest bars whose close times are at or before the signal time.
- **Breakout.** The completed close must strictly exceed the previous (N) highs or fall below the previous (N) lows. Those extrema exclude the signal bar.
- **Efficiency.** (ER = |C_t-C_{t-n}| / sum_{j=t-n+1}^{t}|C_j-C_{j-1}|). A flat path returns zero. The baseline requires (ER>0.4). Direction comes from the other entry conditions.
- **Session noise.** At each elapsed time slot, save (|C_t/O_s-1|), where (O_s) is the observed session-open midpoint. For previous completed sessions, estimate same-slot displacement (m) by the sample mean or experimental empirical percentile. The bounds are (O_s(1pm k m)). A session needs an observed opening bar. A slot needs observations from at least 80% of the configured number of prior sessions. The current session enters the historical profile at the transition to the next session.
- **Execution checks.** Require a permitted session and trading minute, a verified bid and ask, complete signal inputs, and a range no greater than four times the configured average range. At the close and entry quotes, the spread must be no greater than the smaller of two pips and three times the prior same-slot average spread, when that average is available.

The QITE-FX baseline is EUR/USD M5, EMA(20), breakout(8), ER(12) above 0.4, 14 prior sessions, noise multiplier 1, 14-bar average high–low range, a stop at twice that range, and a session-close exit. Tokyo is 09:00–18:00 Tokyo time, London is 08:00–16:30 London time, and New York is 08:00–16:55 New York time. Overlap uses the intersection and a profile anchored at its own open. Where windows coincide, the baseline selects overlap, then New York, London and Tokyo in that order. Dedicated-session experiments use that session's own opening and closing times, including during overlap. The unrestricted setting also permits the UTC-day profile outside the main sessions. The New York 16:55–17:15 rollover window excludes entries. These are research definitions. IANA timezone clocks account for the London and New York DST calendars independently.

The data adapter stores broker-returned OANDA M1 midpoint, bid and ask candles. It verifies timestamps, ordering, numerical OHLC integrity, and price availability. M5, M15, H1 and H4 use complete contiguous UTC buckets. The D1 filter uses New York 17:00 closes and requires at least 22 observed hours in a completed trading day. Days containing substantial gaps or holiday closures can therefore leave a stale daily indicator. The coverage report includes the date range, per-year counts entering the replay, M5 count and missing-minute intervals. [OANDA historical candle API](https://help.oanda.com/us/en/faqs/api-user-guide.htm).

## Execution, exits and risk

The first executable observation is the following M1 open. A missing minute rejects entry. A long buys at ask and exits at bid. A short sells at bid and exits at ask. The default adverse slippage is 0.2 pip per side and is modeled. The historical quotes are observed OHLC aggregates. Intraminute tick order, exact bid/ask simultaneity at extremes, market depth and broker fills are unobserved. At the open, a stop gap uses the observed opening executable price plus adverse slippage. For a bar touching both levels, the protective stop takes precedence. A trailing adjustment made during a bar activates on the next minute. Trailing distance stays fixed at the signal-bar average range times the multiplier.

The exit suite includes fixed stops with session close, trailing stops, fixed R targets, confirmed opposing breakouts, time targets from four to 72 hours and a five-trading-day hold. Timed positions can cross sessions. A five-day target counts New York weekday rollover marks, skipping weekends. The separate 24-hour cost stress includes an adverse 0.5 pip per rollover, with a triple Wednesday assumption. This is a financing scenario with a constant modeled charge. Historical side-specific rates and holiday value-date conventions are unavailable. A session exit executes at the first available quote at or after the cutoff. A trade whose exit extends beyond its evaluation period is purged. Stop distances are derived from mean high–low range, simple mean true range or the farthest opposite extreme in the configured lookback, with a floor at one average range for swing stops. Distance is anchored at the simulated fill.

Set (D) to the initial stop distance in price, (K) to the contract multiplier, (Q) to the quote-to-account currency conversion and (P) to the entry price. Units are rounded down to the permitted increment from (min(E,r/(D K Q), E/(P K Q m))), where (E) is equity, (r) is risk fraction and (m) is margin rate. Reject sizes below the minimum. EUR/USD uses a USD account and conversion of 1 with a modeled 5% margin rate. Other account or contract assumptions can be supplied with the venue configuration. Account-equity metrics use realized P/L and modeled margin, quantization, and compounding. They do not capture intratrade margin calls, maintenance-margin rules or position-dependent financing rates.

(R = [s(P_{exit}-P_{entry})-	ext{fees in price units}]/D) with direction (s) equal to (+1) or (-1). Primary expectancy is the mean net realized (R). The equivalent win/loss decomposition is (p_{win}overline R_{win}-p_{loss}|overline R_{loss}|). With zero flat trades, (p_{loss}=1-p_{win}). Stop slippage can produce losses beyond one R. Gross R and cost attribution use the corresponding modeled midpoint on the same path. The zero-cost simulation keeps the observed spread eligibility filter and reruns stops and exits with midpoint pricing. Higher cost scenarios change side quotes around the midpoint and can change stop timing and trade count. The fixed-path break-even scale is a diagnostic on the original trades.

## Validation

The EUR/USD run reserved the final 20% chronologically and used 60% for development and 20% for validation before applying seven-day embargoes at the boundaries. It scored only closed outcomes inside their assigned windows. Historical bars before each split can initialize indicators. The validation runner separately tests the exit and filter variations before parameter ranking. The parameter search is limited to named trials. It considers the best eligible development trial and requires positive development and validation expectancy and at least 300 validation trades to advance it. The baseline remains the primary frozen final test. The final runner checks dataset bytes and protocol, split and configuration hashes against the saved freeze.

A PASS additionally requires a positive lower bootstrap bound, 300 holdout trades with at least 26 active weeks, net expectancy of at least 0.10R, profit factor of at least 1.20, positive results under doubled execution costs, better expectancy than the simple holdout benchmarks and modeled drawdown at or below 25%. The stability rule requires at least half of sufficiently sampled nearby configurations to be positive in both pre-holdout splits and at least three-quarters of walk-forward folds to be positive. The DSR screen requires 0.95. These are operational research thresholds.

Paired direction tests keep accepted entry times fixed and simulate the alternative direction with the same stop method, cost and exit rules. The 1,000 random assignments can contain overlapping counterfactual trades. They estimate directional value conditional on the actual entry schedule. The one-sided empirical significance estimate is ((1 + #{R_{random}ge R_{actual}})/(1 + N)). Missing-signal and best-winner removal diagnostics resample or trim realized trades without changing later portfolio decisions.

The block bootstrap resamples seven-calendar-day blocks of trade counts and total R by entry date. Reported daily Sharpe and Sortino use realized R on UTC dates including no-trade days, with a 313-day annualization convention for the Sunday–Friday buckets. Deflated Sharpe uses daily skew and kurtosis with the dispersion from sensitivity trials and the declared configuration count as a conservative trial count. The PBO diagnostic uses symmetric three-by-three partitions of six chronological development/validation blocks. The PBO estimate is based on relative ranks and has limited resolution with 20 partitions. [Deflated Sharpe Ratio](https://davidhbailey.com/dhbpapers/deflated-sharpe.pdf) · [Probability of Backtest Overfitting](https://doi.org/10.21314/jcf.2016.322).

## QITE-R reference assumptions

QITE-R implements the specified M5 breakout(8), efficiency above 0.4, 14-day noise lookback, New York 09:40–15:00 entries and 15:55 close. Its configurable defaults assume EMA(20), a 12-bar efficiency lookback, a 14-bar mean range, a 09:30 regular-session opening anchor and the same mean absolute-return noise method. Stops begin at two average ranges and trail at 3.5 average ranges. Those defaults are assumptions based on the brief. The original transcript, full strategy parameters, contract rolls and a Nasdaq futures bid/ask dataset were unavailable. QITE-R has no performance verdict, and the EUR/USD result applies only to the tested forex strategy.

For reference data, prepare UTC-bounded cache files named YYYY-MM-DD_YYYY-MM-DD.json with rows containing the UTC opening time in milliseconds followed by mid, bid and ask OHLC in that order. Supply JSON with instrument, source and strategy fields. The strategy requires positive pipSize (tick size if applicable), contractSize, quoteToAccount, minUnits, unitStep, marginRate and maxSpreadPips. Supply venue-specific commission and slippage using increments of pipSize. The runner assumes a single continuous instrument series. Any futures contract-roll policy must be reflected in the input.

## Reproduce the results

Run from the frontend directory with the existing OANDA credentials available through the API server environment or its local .env file.

```powershell
npm exec -- tsx scripts/quant-intraday-trend/download.mts
npm exec -- tsx scripts/quant-intraday-trend/run.mts baseline
npm exec -- tsx scripts/quant-intraday-trend/run.mts develop
npm exec -- tsx scripts/quant-intraday-trend/run.mts final
npm exec -- tsx scripts/quant-intraday-trend/supplement.mts
npm exec -- tsx scripts/quant-intraday-trend/report.mts
npm exec -- tsx --test scripts/quant-intraday-trend/tests/engine.test.mts
```

The acquisition command accepts cache path, from date and exclusive end date. The research runner accepts cache path and output directory to reuse data with a fresh results location. The default output is frontend/research-output/qite. It holds the complete metrics, curves, randomizations, full parameter configs, coverage, gap diagnostics and the frozen results. The dashboard uses a versioned read-only snapshot written by the report generator. See [the recorded research report](quant-intraday-trend-results.md).

The [session-close-only follow-up](quant-intraday-trend-no-stop.md) is an exploratory replay with the original protective stop disabled. The original stop distance defines R and position size for this experiment. It does not limit losses. Run `npm exec -- tsx scripts/quant-intraday-trend/no-stop.mts`, then rerun the report generator to update the dashboard.

Quant Lab opens the [swing experiment](quant-swing-trend-results.md) by default. It uses H1 entries and a timed, stop-free exit at 16:55 New York time on the fifth subsequent weekday. Run `npm exec -- tsx scripts/quant-intraday-trend/swing.mts` to reproduce its report and dashboard snapshot independently of the archived intraday baseline. Live monitoring uses completed broker H1 candles, which can differ from the replay's complete M1-built H1 bars around data gaps.

```powershell
npm exec -- tsx scripts/quant-intraday-trend/reference.mts <mba-cache> <venue-config.json> <report.json>
```

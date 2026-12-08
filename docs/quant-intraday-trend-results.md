# QITE-FX research results

**FAIL**. The predetermined EUR/USD strategy did not demonstrate positive expectancy after realistic trading costs.

## Data and protocol

- OANDA EUR/USD M1 midpoint, bid and ask. 1,854,953 complete candles across 610 cached windows.
- Observed open timestamps 2021-12-01T00:00:00.000Z through 2026-12-04T21:58:00.000Z.
- Calendar intervals with nine or more missing minutes numbered 300, including 35 shorter than a day. Holiday, weekend, broker maintenance and omitted low-activity bars may contribute. The coverage file lists the largest gaps.
- 41 sensitivity configurations and 92 distinct declared configurations overall. No variant qualified on development and validation. The predetermined baseline was assessed on the frozen final holdout.
- Dataset SHA-256 d23299de65c808ca984728718a82f313e2d4a0883f7b9cedb754067ca3c582be.
- Baseline configuration SHA-256 49936816cb0eccb95ff2a64603dc9ed48da72a146219baa634d7469dd937e03a.
- Frozen 2026-12-08T03:01:18.918Z. Simulated 2026-12-08T03:02:17.616Z. Seed 20261207.

## Main result

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Development | 3030 | -1063.8 | -0.351 | 0.569 |
| Validation | 965 | -289.1 | -0.300 | 0.620 |
| Final holdout | 1036 | -367.7 | -0.355 | 0.566 |

The holdout's 95% weekly block-bootstrap expectancy interval was -0.443R to -0.262R per trade.
Modeled realized-equity drawdown was 85.4% at 0.5% risk per trade subject to margin and minimum size.

## Holdout transaction cost stress

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Zero cost | 906 | 6.5 | 0.007 | 1.010 |
| Observed spread only | 1016 | -294.7 | -0.290 | 0.627 |
| Observed spread + modeled slippage | 1036 | -367.7 | -0.355 | 0.566 |
| Double costs | 1447 | -1136.8 | -0.786 | 0.221 |
| Four times costs | 1965 | -3042.8 | -1.548 | 0.016 |

Zero costs are a diagnostic.
On the actual baseline trade paths the break-even estimate was 3.8% of the full attributed cost. Changing costs also changes stop triggers and which signals can be executed, so this linear estimate is conditional on the original fills and exits.

In the supplemental 16-point replay, 2.0% was the highest tested cost scale with positive expectancy (0.0023R). At 3.0% of normal cost, expectancy was -0.0046R. This bounds the observed transition on the grid. Stop and target changes can make the cost response nonmonotonic.

### Overnight financing stress

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Zero cost | 589 | -13.1 | -0.022 | 0.974 |
| Observed spread only | 685 | -168.4 | -0.246 | 0.721 |
| Observed spread + modeled slippage | 697 | -219.1 | -0.314 | 0.658 |
| Double costs | 1074 | -849.8 | -0.791 | 0.259 |
| Four times costs | 1916 | -3024.1 | -1.578 | 0.020 |
| 24h, spread plus slippage, financing disabled | 697 | -208.9 | -0.300 | 0.673 |

## Final holdout benchmarks

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Fixed baseline | 1036 | -367.7 | -0.355 | 0.566 |
| Breakout · fixed stop and session close | 2653 | -1069.6 | -0.403 | 0.512 |
| EMA 20/50 crossover | 1108 | -369.9 | -0.334 | 0.576 |
| Previous eight-bar direction | 3206 | -1358.2 | -0.424 | 0.496 |
| Market Control · H4 | 775 | -182.8 | -0.236 | 0.680 |
| Cash | 0 | 0.0 | — | — |

The breakout benchmark uses the same fixed stop and session-close exit. Market Control uses its H4 decision times, buyer/seller control threshold 55 and risk suppression. It is replayed with the same M1-derived prices and execution policy. Tick-volume weighting is inactive because this cache does not retain tick volume. Cash has a zero total return and undefined per-trade expectancy.

### Validation-only breakout benchmarks

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Fixed baseline | 965 | -289.1 | -0.300 | 0.620 |
| Simple breakout · opposing break exit | 3771 | -1286.2 | -0.341 | 0.488 |
| Breakout · fixed stop and session close | 2481 | -864.7 | -0.349 | 0.561 |

The simple breakout exits at the first confirmed opposing breakout or its protective stop. The comparison was added as a validation-only diagnostic after the holdout was evaluated.

## Randomized direction

1000 paired simulations on 1036 matched final entry times. Actual -367.7R, random median -354.8R, 95th percentile -285.8R, best -209.2R. 62.2% beat the actual direction. Upper-tail empirical p-value 0.622. This is a paired directional diagnostic with fixed times, including trades whose counterfactual exits overlap.

## Validation ablation

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Fixed baseline | 965 | -289.1 | -0.300 | 0.620 |
| Without trend | 966 | -289.4 | -0.300 | 0.620 |
| Without breakout | 1156 | -338.1 | -0.292 | 0.625 |
| Without efficiency | 1273 | -370.6 | -0.291 | 0.628 |
| Without noise | 1719 | -547.0 | -0.318 | 0.592 |
| Without session restriction | 965 | -289.1 | -0.300 | 0.620 |

The unrestricted setting permits off-session entry but still applies noise, spread and rollover filters. The resulting validation trades matched the session-restricted baseline.

## Validation sessions

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Tokyo | 446 | -145.5 | -0.326 | 0.611 |
| London | 361 | -68.6 | -0.190 | 0.750 |
| New York | 328 | -100.0 | -0.305 | 0.579 |
| Overlap | 229 | -43.0 | -0.188 | 0.715 |
| unrestricted | 965 | -289.1 | -0.300 | 0.620 |

## Exit comparison

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Fixed stop / session close | 965 | -289.1 | -0.300 | 0.620 |
| Reference trailing 3.5 | 1056 | -332.5 | -0.315 | 0.536 |
| Opposing structure | 1104 | -371.1 | -0.336 | 0.504 |
| Target 1R | 1505 | -456.5 | -0.303 | 0.524 |
| Target 1.5R | 1323 | -413.0 | -0.312 | 0.552 |
| Target 2R | 1217 | -358.2 | -0.294 | 0.593 |
| Target 3R | 1104 | -351.2 | -0.318 | 0.585 |
| Target 4R | 1039 | -320.5 | -0.308 | 0.602 |
| Hold 4 hours | 1011 | -313.7 | -0.310 | 0.601 |
| Hold 12 hours | 820 | -216.7 | -0.264 | 0.695 |
| Hold 24 hours | 684 | -170.6 | -0.249 | 0.725 |
| Hold 48 hours | 585 | -120.0 | -0.205 | 0.781 |
| Hold 72 hours | 522 | -104.3 | -0.200 | 0.791 |
| Hold five trading days | 377 | -62.9 | -0.167 | 0.830 |

The portfolio replays share candidate signals and fixed initial risk. Different holding times change which later entries can be taken. The development artifact also includes a matched-entry diagnostic.

## Stop and risk experiments

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| range × 1.5 | 1095 | -448.8 | -0.410 | 0.530 |
| range × 2 | 965 | -289.1 | -0.300 | 0.620 |
| range × 2.5 | 878 | -201.8 | -0.230 | 0.677 |
| range × 3 | 834 | -160.9 | -0.193 | 0.705 |
| atr × 1.5 | 1092 | -443.9 | -0.407 | 0.533 |
| atr × 2 | 966 | -289.5 | -0.300 | 0.619 |
| atr × 2.5 | 878 | -202.6 | -0.231 | 0.676 |
| atr × 3 | 832 | -155.1 | -0.186 | 0.714 |
| swing × 1.5 | 678 | -51.3 | -0.076 | 0.800 |
| swing × 2 | 651 | -53.2 | -0.082 | 0.735 |
| swing × 2.5 | 623 | -33.8 | -0.054 | 0.775 |
| swing × 3 | 607 | -29.7 | -0.049 | 0.763 |


| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| 0.25% | 965 | -289.1 | -0.300 | 0.620 |
| 0.5% | 965 | -289.1 | -0.300 | 0.620 |
| 1% | 965 | -289.1 | -0.300 | 0.620 |
| 2% | 965 | -289.1 | -0.300 | 0.620 |
| 5% | 965 | -289.1 | -0.300 | 0.620 |

## Parameter sensitivity

| Strategy or scenario | Trades | Net R | R/trade | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Fixed baseline | 965 | -289.1 | -0.300 | 0.620 |
| EMA 50 | 966 | -290.3 | -0.301 | 0.619 |
| SMA 20 | 955 | -280.2 | -0.293 | 0.627 |
| SMA 50 | 933 | -283.8 | -0.304 | 0.614 |
| Breakout 6 | 973 | -294.0 | -0.302 | 0.618 |
| Breakout 12 | 961 | -286.9 | -0.299 | 0.622 |
| Breakout 20 | 935 | -277.6 | -0.297 | 0.625 |
| ER 8 / 0.3 | 1196 | -346.4 | -0.290 | 0.630 |
| ER 8 / 0.4 | 1116 | -304.2 | -0.273 | 0.650 |
| ER 8 / 0.5 | 1015 | -260.9 | -0.257 | 0.671 |
| ER 8 / 0.6 | 861 | -232.2 | -0.270 | 0.655 |
| ER 12 / 0.3 | 1097 | -320.3 | -0.292 | 0.628 |
| ER 12 / 0.5 | 788 | -226.2 | -0.287 | 0.638 |
| ER 12 / 0.6 | 560 | -152.9 | -0.273 | 0.653 |
| ER 20 / 0.3 | 919 | -290.0 | -0.316 | 0.601 |
| ER 20 / 0.4 | 697 | -250.7 | -0.360 | 0.553 |
| ER 20 / 0.5 | 415 | -127.4 | -0.307 | 0.610 |
| ER 20 / 0.6 | 197 | -63.9 | -0.324 | 0.592 |
| Noise 14 / 0.75 | 1128 | -343.0 | -0.304 | 0.615 |
| Noise 14 / 1.25 | 792 | -201.6 | -0.255 | 0.671 |
| Noise 14 / 1.5 | 630 | -144.1 | -0.229 | 0.702 |
| Noise 20 / 0.75 | 1117 | -337.9 | -0.303 | 0.616 |
| Noise 20 / 1 | 952 | -278.3 | -0.292 | 0.630 |
| Noise 20 / 1.25 | 779 | -206.0 | -0.264 | 0.660 |
| Noise 20 / 1.5 | 611 | -141.2 | -0.231 | 0.697 |
| Noise 30 / 0.75 | 1108 | -334.5 | -0.302 | 0.619 |
| Noise 30 / 1 | 939 | -267.6 | -0.285 | 0.638 |
| Noise 30 / 1.25 | 758 | -208.9 | -0.276 | 0.646 |
| Noise 30 / 1.5 | 595 | -130.1 | -0.219 | 0.708 |
| Noise 60 / 0.75 | 1090 | -321.5 | -0.295 | 0.627 |
| Noise 60 / 1 | 925 | -262.6 | -0.284 | 0.637 |
| Noise 60 / 1.25 | 748 | -202.0 | -0.270 | 0.650 |
| Noise 60 / 1.5 | 578 | -138.2 | -0.239 | 0.681 |
| Noise percentile 0.6 | 953 | -275.0 | -0.289 | 0.634 |
| Noise percentile 0.75 | 731 | -168.0 | -0.230 | 0.702 |
| Noise percentile 0.9 | 420 | -114.9 | -0.274 | 0.641 |
| Alignment H1 | 734 | -215.4 | -0.293 | 0.620 |
| Alignment H4 | 534 | -164.9 | -0.309 | 0.607 |
| Alignment D1 | 452 | -79.2 | -0.175 | 0.771 |
| Alignment H1/H4 | 501 | -148.7 | -0.297 | 0.617 |
| M15 | 551 | -99.2 | -0.180 | 0.708 |

## Walk-forward

| Fold | Best development setting | Test trades | Train R/trade | Test R/trade |
| --- | --- | ---: | ---: | ---: |
| 1 | M15 | 327 | -0.195 | -0.288 |
| 2 | ER 20 / 0.6 | 148 | -0.177 | -0.361 |
| 3 | M15 | 104 | -0.225 | -0.389 |
| 4 | M15 | 335 | -0.223 | -0.217 |

CSCV estimated PBO 0.000 across 20 partitions. This ranks configurations relative to each other. The best-ranked strategies can still lose consistently.
Deflated Sharpe statistic on final daily returns 4.66e-13 with 92 declared trials. Serial dependence is handled separately by the weekly bootstrap.

## Large-winner dependency

- Remove top 1% of trades, net -486.1R.
- Remove top 5% of trades, net -677.1R.
- Remove top 10% of trades, net -795.0R.
- Miss 5% at random, median -348.3R and fifth percentile -372.9R.
- Miss 10% at random, median -330.4R and fifth percentile -362.2R.
- Miss 20% at random, median -293.8R and fifth percentile -336.1R.

## Reproduction and limitations

See docs/quant-intraday-trend.md for assumptions and commands. Machine-readable artifacts are coverage.json, baseline.json, development.json, freeze.json, final.json, and supplement.json.
The reference rules are implemented. The original research transcript and suitable Nasdaq futures M1 bid/ask records were unavailable, so QITE-R has no performance verdict.

Keep QITE-FX as a rejected research baseline. Preserve the holdout as the recorded test of this specification.

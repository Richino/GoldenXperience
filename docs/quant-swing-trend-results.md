# QITE EUR/USD swing experiment

This exploratory replay uses completed H1 signals and holds each entry until 16:55 New York time on the fifth subsequent weekday. Weekends are skipped. Holidays and missed quotes can push execution to the next available quote. Positions carry through overnight rollovers and have neither a protective stop nor a take-profit. The original two-range sizing formula is evaluated on H1 and provides a reference R, without capping losses.

The replay keeps the EMA, breakout, efficiency and session-noise settings. Simulation uses observed OANDA M1 bid/ask, modeled 0.2 pip slippage per side and adverse overnight financing of 0.5 pip per rollover with a triple Wednesday scenario. Historical financing and broker margin liquidation are outside this model.

## H1 portfolio comparison

| Period | Swing trades | Swing net R | Swing R/trade | Swing profit factor | Swing drawdown | H1 session-close R/trade |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| development | 121 | -34.1 | -0.282 | 0.852 | 28.3% | -0.068 |
| validation | 38 | 60.0 | 1.578 | 2.553 | 5.7% | -0.033 |
| final | 40 | 38.6 | 0.966 | 1.921 | 5.3% | -0.058 |

## Cost stress on the previously evaluated final period

| Scenario | Trades | Net R | R/trade |
| --- | ---: | ---: | ---: |
| Zero cost | 40 | 50.2 | 1.254 |
| Observed spread only | 40 | 46.5 | 1.162 |
| Observed spread + modeled slippage and financing | 40 | 38.6 | 0.966 |
| Double costs | 40 | 27.1 | 0.677 |

## Sample size and risk

The previously evaluated final period produced 40 swing trades. Average calendar holding time was 7.28 days. The worst realized trade was -7.87R. Maximum intratrade adverse excursion was -12.76R.

The 95% weekly block-bootstrap interval for swing expectancy was -0.109R to 2.175R per trade.

Holding positions overnight blocks subsequent candidate entries. The matched comparison on 40 original swing entry times estimated a change of 0.880R per trade versus the H1 session-close exit. Its 95% weekly block-bootstrap interval was -0.118R to 1.912R.

Dataset SHA-256 d23299de65c808ca984728718a82f313e2d4a0883f7b9cedb754067ca3c582be.
Configuration SHA-256 b2b5e88a5790e17ca2c5e8210060b762d246a5e12b0e55a4d9d6152fb15e3ef0.

Run npm exec -- tsx scripts/quant-intraday-trend/swing.mts from frontend. The dates were already used for intraday experiments, so the swing results are exploratory.

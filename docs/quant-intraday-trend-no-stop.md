# QITE-FX without a stop-loss

This exploratory replay uses the same EUR/USD data, candidate entry signals, execution assumptions and session-close exits as the frozen baseline. The prior final period had already been examined. The original stop distance provides a return and sizing reference. Losses can exceed that reference. Equity drawdown is measured on realized equity.

## Portfolio comparison

| Period | Stopped trades | Stopped R/trade | Session-close trades | Session-close R/trade | Session-close net R | Session-close profit factor | Session-close drawdown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| development | 3030 | -0.351 | 1730 | -0.538 | -930.6 | 0.679 | 99.3% |
| validation | 965 | -0.300 | 582 | -0.378 | -220.2 | 0.740 | 70.0% |
| final | 1036 | -0.355 | 582 | -0.260 | -151.5 | 0.819 | 62.9% |

## Cost sensitivity on the previously evaluated final period

| Cost scenario | Trades | R/trade | Net R | Profit factor |
| --- | ---: | ---: | ---: | ---: |
| Zero cost | 582 | 0.114 | 66.3 | 1.091 |
| Observed spread only | 582 | -0.185 | -107.9 | 0.868 |
| Observed spread + modeled slippage | 582 | -0.260 | -151.5 | 0.819 |
| Double costs | 582 | -0.634 | -369.2 | 0.617 |

## Matched entries and risk

Holding positions to session close blocks some later entries. The matched comparison uses the baseline entry times and allows those counterfactual trades to overlap. In the prior final period, the paired average change was 0.062R over 1036 entries. Its 95% weekly block-bootstrap interval was -0.167R to 0.319R.

Session-close-only expectancy on the same period had a 95% weekly block-bootstrap interval of -0.604R to 0.059R. The worst realized trade was -30.61R. 140 trades lost more than 2R. Maximum intratrade adverse excursion was -32.50R.

Run with npm exec -- tsx scripts/quant-intraday-trend/no-stop.mts from frontend. The original freeze and verdict remain the record of the first test.

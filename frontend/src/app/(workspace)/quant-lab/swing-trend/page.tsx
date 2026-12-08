import type { Metadata } from "next";
import Link from "next/link";
import { LiveConditions } from "@/components/quant-lab/live-conditions";
import { ReturnCurve } from "@/components/quant-lab/research-charts";
import { Table } from "@/components/quant-lab/research-results";
import { format, formatR } from "@/components/quant-lab/types";
import snapshot from "@/lib/quant-intraday-trend/swing-results.json";
import styles from "@/components/quant-lab/intraday-trend.module.css";

export const metadata: Metadata = { title: "Swing Trend Engine · Quant Lab" };

const date = (value: number) => new Date(value).toISOString().slice(0, 10);
const pct = (value: number) => format(value * 100, 1) + "%";

export default function SwingTrendPage() {
  const { final, period, results, stress, paired } = snapshot;
  const m = final.metrics;
  const cards = [
    ["Net expectancy", formatR(m.expectancy, 3), format(m.trades, 0) + " trades"],
    ["Net return", formatR(m.netR, 1), "After modeled costs"],
    ["Profit factor", format(m.profitFactor), format(m.averageHoldingMinutes / 1440, 1) + " days held on average"],
    ["Max drawdown", pct(m.maxDrawdownPct), "Worst trade " + formatR(final.worstTradeR)],
  ];
  return (
    <div className={styles.workspace}>
      <header className={styles.hero}>
        <p className={styles.kicker}>Quant Lab</p>
        <div className={styles.heroHeading}>
          <h1>Swing Trend Engine</h1>
          <strong className={styles.neutral}>Exploratory replay</strong>
        </div>
        <p>EUR/USD · H1 entries · Five trading days · No stop-loss</p>
        <Link href="/quant-lab/intraday-trend" className={styles.researchLink}>Intraday research archive</Link>
      </header>
      <section className={styles.summary} aria-label="Swing model results for the previously evaluated final period">
        <p>Previously evaluated final period {date(period.from)} to {date(period.to)} UTC</p>
        <div className={styles.cards}>{cards.map(([label, value, detail]) => <div key={label} className={styles.card}>
          <h2>{label}</h2><strong>{value}</strong><p>{detail}</p>
        </div>)}</div>
        {final.confidence ? <p>
          95% weekly block-bootstrap interval {formatR(final.confidence.lower, 3)} to {formatR(final.confidence.upper, 3)} per trade
        </p> : null}
      </section>
      <div className={styles.pair}>
        <section className={styles.panel}><h2>Equity curve</h2><ReturnCurve rows={m.curve} metric="equity" /></section>
        <LiveConditions model="swing" />
      </div>
      <section className={styles.panel}>
        <h2>Swing versus session-close exits</h2>
        <p className={styles.note}>Both use the same H1 entry rules and sizing reference. Overnight holding reduces the number of subsequent entries.</p>
        <Table rows={results.flatMap(row => [
          { name: row.name + " · Swing", metrics: row.swing },
          { name: row.name + " · Session close", metrics: row.sessionClose },
        ])} label="Swing and session-close performance by period" />
        <p className={styles.note}>At {paired.trades} matched final entry times, swing changed expectancy by {formatR(paired.changePerTradeR, 3)} per trade.
          {paired.confidence ? " 95% interval " + formatR(paired.confidence.lower, 3) + " to " + formatR(paired.confidence.upper, 3) + "." : null}
        </p>
      </section>
      <div className={styles.pair}>
        <section className={styles.panel}><h2>Drawdown</h2><ReturnCurve rows={m.curve} metric="drawdown" /></section>
        <section className={styles.panel}>
          <h2>Transaction cost stress</h2>
          <Table rows={stress} label="Swing transaction cost stress" />
        </section>
      </div>
      <footer className={styles.metadata}>
        <p>Exit at 16:55 New York time on the fifth subsequent weekday. Overnight financing and slippage are modeled. R is a sizing reference and losses can exceed it.</p>
        <details><summary>Run metadata</summary><dl>
          <div><dt>Run time (UTC)</dt><dd>{snapshot.at}</dd></div>
          <div><dt>Dataset SHA-256</dt><dd>{snapshot.dataset}</dd></div>
          <div><dt>Configuration SHA-256</dt><dd>{snapshot.configurationHash}</dd></div>
        </dl></details>
      </footer>
    </div>
  );
}

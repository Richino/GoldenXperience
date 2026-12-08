import type { CSSProperties, ReactNode } from "react";
import { Distribution, ReturnCurve } from "./research-charts";
import { format, formatR, type ResearchSnapshot, type TrialRow } from "./types";
import styles from "./intraday-trend.module.css";

const date = (value: number | string) => new Date(value).toISOString().slice(0, 10);
const pct = (value: number | null) => value == null ? "—" : format(value * 100, 1) + "%";

export function Table({ rows, label }: { rows: TrialRow[]; label: string }) {
  return (
    <div className={styles.tableScroll}>
      <table className={styles.table} aria-label={label}>
        <thead><tr><th scope="col">Strategy</th><th scope="col">Trades</th><th scope="col">Net R</th><th scope="col">R per trade</th><th scope="col">Profit factor</th></tr></thead>
        <tbody>{rows.map(({ name, metrics }) => (
          <tr key={name}>
            <th scope="row">{name}</th><td>{format(metrics?.trades, 0)}</td><td>{formatR(metrics?.netR, 1)}</td>
            <td className={metrics?.expectancy == null ? "" : metrics.expectancy < 0 ? styles.lossText : styles.gainText}>{formatR(metrics?.expectancy, 3)}</td>
            <td>{format(metrics?.profitFactor)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function HeatCell({ value, scale, decimals }: { value: number | null | undefined; scale: number; decimals: number }) {
  const amount = value == null ? 0 : Math.min(0.6, Math.abs(value) / scale * 0.55 + 0.05);
  const color = value != null && value < 0 ? "var(--chart-down)" : "var(--chart-up)";
  const style: CSSProperties = { backgroundColor: `color-mix(in srgb, ${color} ${amount * 100}%, var(--surface-raised))` };
  return <td style={style}>{formatR(value, decimals)}</td>;
}

function MonthlyHeatmap({ monthly }: { monthly: Record<string, number> }) {
  const years = [...new Set(Object.keys(monthly).map(month => month.slice(0, 4)))];
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const scale = Math.max(1, ...Object.values(monthly).map(Math.abs));
  return <div className={styles.tableScroll}>
    <table className={styles.heat} aria-label="Monthly return heatmap in R multiples">
      <thead><tr><th scope="col">Year</th>{months.map(m =>
        <th scope="col" key={m}>{new Date(Date.UTC(2000, m - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" })}</th>
      )}</tr></thead>
      <tbody>{years.map(y => <tr key={y}><th scope="row">{y}</th>{months.map(m =>
        <HeatCell key={m} value={monthly[y + "-" + String(m).padStart(2, "0")]} scale={scale} decimals={1} />
      )}</tr>)}</tbody>
    </table>
  </div>;
}

function Sensitivity({ values }: { values: ResearchSnapshot["sensitivity"] }) {
  return <div className={styles.sensitivity}>
    {[
      { title: "Efficiency", prefix: "ER ", rows: [8, 12, 20], columns: [0.3, 0.4, 0.5, 0.6], anchor: [12, 0.4] },
      { title: "Session noise", prefix: "Noise ", rows: [14, 20, 30, 60], columns: [0.75, 1, 1.25, 1.5], anchor: [14, 1] },
    ].map(grid => <div key={grid.title} className={styles.tableScroll}>
      <table className={styles.heat} aria-label={grid.title + " sensitivity in validation R per trade"}>
        <thead><tr><th scope="col">{grid.title} lookback</th>{grid.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>{grid.rows.map(row => <tr key={row}><th scope="row">{row}</th>{grid.columns.map(column => {
          const key = row === grid.anchor[0] && column === grid.anchor[1] ? "Fixed baseline" : grid.prefix + row + " / " + column;
          return <HeatCell key={column} value={values.find(item => item.name === key)?.validation} scale={0.6} decimals={3} />;
        })}</tr>)}</tbody>
      </table>
    </div>)}
  </div>;
}

function ResultsBreakdown({ report }: { report: ResearchSnapshot }) {
  const m = report.metrics;
  return <section className={styles.panel}>
    <h2>Holdout breakdown</h2>
    <div className={styles.breakdown}>
      <div><h3>By instrument</h3><dl><div><dt>EUR/USD</dt><dd>{formatR(m.netR, 1)}</dd></div></dl></div>
      <div><h3>By year</h3><dl>{Object.entries(m.yearly).map(([year, net]) => <div key={year}><dt>{year}</dt><dd>{formatR(net, 1)}</dd></div>)}</dl></div>
      <div><h3>By session</h3><dl>{Object.entries(m.session).map(([name, row]) => <div key={name}><dt>{name}</dt><dd>{formatR(row.netR, 1)} · {row.trades}</dd></div>)}</dl></div>
      <div><h3>By direction</h3><dl>{Object.entries(m.direction).map(([name, row]) => <div key={name}><dt>{name}</dt><dd>{formatR(row.netR, 1)} · {row.trades}</dd></div>)}</dl></div>
    </div>
  </section>;
}

function Randomized({ random }: { random: NonNullable<ResearchSnapshot["randomized"]> }) {
  const min = Math.min(...random.distribution), step = Math.max((Math.max(...random.distribution) - min) / 16, 1);
  const bins = Array.from({ length: 16 }, (_, i) => ({ bin: formatR(min + i * step, 0), count: 0 }));
  for (const value of random.distribution) bins[Math.min(bins.length - 1, Math.floor((value - min) / step))].count++;
  return <section className={styles.panel}>
    <h2>Randomized direction · final holdout</h2>
    <p className={styles.note}>{format(random.matched, 0)} matched entry times · {format(random.distribution.length, 0)} reproducible simulations</p>
    <Distribution rows={bins} label="Random direction returns, grouped in R intervals" />
    <dl className={styles.conditions}>
      <div><dt>QITE actual</dt><dd>{formatR(random.actual, 1)}</dd></div>
      <div><dt>Random median</dt><dd>{formatR(random.median, 1)}</dd></div>
      <div><dt>Random 95th percentile</dt><dd>{formatR(random.p95, 1)}</dd></div>
      <div><dt>Best random run</dt><dd>{formatR(random.best, 1)}</dd></div>
      <div><dt>Random runs that beat QITE</dt><dd>{pct(random.outperformed)}</dd></div>
      <div><dt>Empirical p-value</dt><dd>{format(random.pValue, 3)}</dd></div>
    </dl>
  </section>;
}

export function ResearchResults({ report, live }: { report: ResearchSnapshot; live: ReactNode }) {
  const m = report.metrics;
  const cards = [
    ["Net expectancy", formatR(m.expectancy, 3), "per trade"], ["Net return", formatR(m.netR, 1), format(m.trades, 0) + " trades"],
    ["Profit factor", format(m.profitFactor), pct(m.winRate) + " win rate"], ["Max drawdown", formatR(m.maxDrawdownR, 1), pct(m.maxDrawdownPct) + " modeled equity"],
  ];
  return <>
    <section className={styles.summary} aria-label="Fixed baseline final holdout results">
      <p>Final holdout <time dateTime={date(report.final.from)}>{date(report.final.from)}</time> to <time dateTime={date(report.final.to)}>{date(report.final.to)}</time> UTC</p>
      <div className={styles.cards}>{cards.map(([label, value, note]) => <div key={label} className={styles.card}>
        <h2>{label}</h2><strong>{value}</strong><p>{note}</p>
      </div>)}</div>
      {report.confidence ? <p>95% weekly block-bootstrap interval {formatR(report.confidence.lower, 3)} to {formatR(report.confidence.upper, 3)} per trade</p> : null}
    </section>
    <div className={styles.pair}>
      <section className={styles.panel}><h2>Equity curve</h2><ReturnCurve rows={m.curve} metric="equity" /></section>
      {live}
    </div>
    <div className={styles.pair}>
      <section className={styles.panel}><h2>Drawdown</h2><ReturnCurve rows={m.curve} metric="drawdown" /></section>
      <section className={styles.panel}><h2>Trade return distribution</h2><Distribution rows={m.distribution} label="Trade counts by net R bin" /></section>
    </div>
    <section className={styles.panel}><h2>Monthly returns</h2><MonthlyHeatmap monthly={m.monthly} /></section>
    <ResultsBreakdown report={report} />
    <section className={styles.panel}>
      <h2>Engine and strategy comparison</h2>
      <p className={styles.note}>Same holdout, execution model and risk budget. Market Control uses H4 decision times with equal tick-volume weights.</p>
      <Table rows={report.comparison} label="Final holdout strategy benchmarks" />
      {report.validationBenchmarks.length ? <details className={styles.details}>
        <summary>Validation breakout benchmarks</summary>
        <Table rows={report.validationBenchmarks} label="Validation breakout benchmarks" />
      </details> : null}
    </section>
    {report.randomized ? <Randomized random={report.randomized} /> : null}
    <section className={styles.panel}><h2>Transaction cost stress</h2><Table rows={report.costs} label="Final holdout cost scenarios" /></section>
    {report.noStop ? <section className={styles.panel}>
      <h2>Without stop-losses</h2>
      <p className={styles.note}>Exploratory replay on the previously evaluated final period. Positions exit at session close.</p>
      <Table rows={report.noStop.comparisons} label="Stop-loss versus session-close-only replay" />
      <p className={styles.note}>Worst trade {formatR(report.noStop.worstTradeR)} · {pct(report.noStop.maxDrawdownPct)} modeled drawdown</p>
      {report.noStop.confidence ? <p className={styles.note}>
        95% weekly block-bootstrap interval {formatR(report.noStop.confidence.lower, 3)} to {formatR(report.noStop.confidence.upper, 3)} per trade
      </p> : null}
    </section> : null}
    <section className={styles.panel}>
      <h2>Parameter sensitivity · validation</h2>
      <p className={styles.note}>Values are net R per trade with observed spreads and modeled slippage.</p>
      <Sensitivity values={report.sensitivity} />
      <details className={styles.details}><summary>All parameter trials</summary><Table rows={report.validation} label="Validation parameter trials" /></details>
    </section>
    <section className={styles.panel}><h2>Ablation · validation</h2><Table rows={report.ablations} label="Validation filter ablations" /></section>
    <section className={styles.panel}><h2>Exit strategies · validation</h2><Table rows={report.exits} label="Validation exit strategies" /></section>
    <footer className={styles.metadata}>
      <p>OANDA M1 bid, ask and midpoint · {format(report.coverage.rows, 0)} candles · {date(report.coverage.first)} to {date(report.coverage.last)} UTC</p>
      <details><summary>Run metadata</summary><dl>
        <div><dt>Run time (UTC)</dt><dd>{report.at}</dd></div>
        <div><dt>Dataset SHA-256</dt><dd>{report.dataset}</dd></div>
        <div><dt>Configuration SHA-256</dt><dd>{report.configurationHash}</dd></div>
      </dl></details>
    </footer>
  </>;
}

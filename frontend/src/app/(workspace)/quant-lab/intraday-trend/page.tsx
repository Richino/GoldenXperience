import type { Metadata } from "next";
import Link from "next/link";
import { LiveConditions } from "@/components/quant-lab/live-conditions";
import { ResearchResults } from "@/components/quant-lab/research-results";
import type { ResearchSnapshot } from "@/components/quant-lab/types";
import snapshot from "@/lib/quant-intraday-trend/results.json";
import styles from "@/components/quant-lab/intraday-trend.module.css";

export const metadata: Metadata = { title: "Intraday Trend Engine · Quant Lab" };

export default function IntradayTrendPage() {
  const report = snapshot as ResearchSnapshot | null;
  return (
    <div className={styles.workspace}>
      <header className={styles.hero}>
        <p className={styles.kicker}>Quant Lab</p>
        <div className={styles.heroHeading}>
          <h1>Intraday Trend Engine</h1>
          {report ? <strong className={report.verdict === "FAIL" ? styles.fail : styles.neutral}>Research verdict {report.verdict}</strong> : null}
        </div>
        <p>EUR/USD · M5 trend continuation · Experimental</p>
        <Link href="/quant-lab/swing-trend" className={styles.researchLink}>Swing model</Link>
      </header>
      {report ? <ResearchResults report={report} live={<LiveConditions />} /> : <LiveConditions />}
    </div>
  );
}

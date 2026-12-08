"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { format, formatR, type SnapshotMetrics } from "./types";
import styles from "./intraday-trend.module.css";

export function ReturnCurve({ rows, metric }: { rows: SnapshotMetrics["curve"]; metric: "equity" | "drawdown" }) {
  const label = metric === "equity" ? "Cumulative equity" : "Peak-to-trough drawdown";
  const color = metric === "equity" && (rows.at(-1)?.equity ?? 0) > 0 ? "var(--chart-up)" : "var(--chart-down)";
  return <div className={styles.plot} role="group" aria-label={label + " in R multiples"}>
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <AreaChart data={rows} margin={{ left: -8, right: 12, top: 9, bottom: 2 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} minTickGap={40}
          tickFormatter={value => new Date(value).toISOString().slice(0, 7)} tick={{ fontSize: 11, fill: "var(--muted-strong)" }} />
        <YAxis tickFormatter={value => value + "R"} tick={{ fontSize: 11, fill: "var(--muted-strong)" }} />
        <Tooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--border-strong)", borderRadius: 10 }}
          labelFormatter={value => new Date(Number(value)).toISOString().slice(0, 10)}
          formatter={value => [formatR(Number(value)), label]} />
        <ReferenceLine y={0} stroke="var(--border-strong)" />
        <Area dataKey={metric} type="linear" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.09} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

export function Distribution({ rows, label }: { rows: SnapshotMetrics["distribution"]; label: string }) {
  return <div className={styles.plot} role="group" aria-label={label}>
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <BarChart data={rows} margin={{ left: -14, right: 8, top: 8 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="bin" minTickGap={25} tick={{ fontSize: 10, fill: "var(--muted-strong)" }} />
        <YAxis tick={{ fontSize: 11, fill: "var(--muted-strong)" }} />
        <Tooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--border-strong)", borderRadius: 10 }}
          formatter={value => [format(Number(value), 0), "Count"]} />
        <Bar dataKey="count" fill="var(--chart-up)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}

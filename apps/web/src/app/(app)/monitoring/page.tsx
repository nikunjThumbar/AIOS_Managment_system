"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { api } from "@/lib/api";
import { AlertList } from "@/components/alerts";
import { Bars } from "@/components/bars";
import { Empty, ErrorBox, PageHeader } from "@/components/ui";
import { usd, type Overview, type AgentStat } from "@/lib/types";

const secs = (ms: number) => (ms ? `${(ms / 1000).toFixed(2)}s` : "—");
const rate = (n: number) => `${(n * 100).toFixed(1)}%`;

function StatTable({ rows, showRatings }: { rows: (AgentStat & { name: string })[]; showRatings?: boolean }) {
  if (!rows.length) return <Empty>No calls in this period.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-zinc-500"><tr><th>Name</th><th className="text-right">Calls</th><th className="text-right">Success</th><th className="text-right">Avg</th><th className="text-right">Slowest 5%</th><th className="text-right">Cost</th>{showRatings && <th className="text-right">Ratings</th>}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-zinc-100 dark:border-zinc-800">
              <td className="py-1.5">{r.name}</td><td className="text-right">{r.calls}</td>
              <td className={`text-right ${r.successRate < 0.9 ? "text-red-600" : ""}`}>{rate(r.successRate)}</td>
              <td className="text-right">{secs(r.avgLatencyMs)}</td><td className="text-right">{secs(r.p95LatencyMs)}</td><td className="text-right">{usd(r.costUsd)}</td>
              {showRatings && <td className="text-right">{r.thumbsUp + r.thumbsDown ? <span className="whitespace-nowrap"><ThumbsUp size={12} className="mr-0.5 inline" />{r.thumbsUp} <ThumbsDown size={12} className="mr-0.5 ml-1 inline" />{r.thumbsDown}</span> : "—"}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function MonitoringPage() {
  const [days, setDays] = useState(14);
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    api<Overview>(`/monitoring/overview?days=${days}`).then((r) => live && setO(r)).catch((e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [days]);

  const t = o?.totals;
  const rated = t ? t.thumbsUp + t.thumbsDown : 0;
  const stats = t && [
    ["Calls", t.calls.toLocaleString()],
    ["Success rate", rate(t.successRate)],
    ["Average speed", secs(t.avgLatencyMs)],
    ["Slowest 5%", secs(t.p95LatencyMs)],
    ["Rated good", rated ? `${Math.round((t.thumbsUp / rated) * 100)}% of ${rated}` : "no ratings yet"],
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Monitoring" subtitle="How well agents are doing: success, speed, errors and your ratings. Rate replies with the thumbs in any agent chat.">
        <select className="input w-auto" value={days} onChange={(e) => { setO(null); setDays(Number(e.target.value)); }} aria-label="Period">
          {[7, 14, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </select>
      </PageHeader>
      <ErrorBox error={error} />
      <Link href="/evaluations" className="card flex items-center justify-between !p-3 text-sm hover:border-indigo-300 dark:hover:border-indigo-700"><span><span className="font-medium">Test sets &amp; AI-judge evaluations</span><span className="block text-xs text-zinc-500">Check an agent against saved questions after every change, and see what got worse.</span></span><span className="btn-ghost">Open</span></Link>
      <AlertList />
      {stats && (
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {stats.map(([label, value]) => <div key={label} className="card"><p className="text-xs text-zinc-500">{label}</p><p className="mt-1 text-2xl font-semibold">{value}</p></div>)}
        </div>
      )}
      {o && (
        <>
          <div className="grid gap-6 lg:grid-cols-3">
            <section className="card"><h2 className="mb-2 text-sm font-medium">Calls per day</h2><Bars label="Calls per day" data={o.daily.map((d) => ({ label: d.date, value: d.calls }))} /></section>
            <section className="card"><h2 className="mb-2 text-sm font-medium">Errors per day</h2><Bars label="Errors per day" color="bg-red-500" data={o.daily.map((d) => ({ label: d.date, value: d.errors }))} /></section>
            <section className="card"><h2 className="mb-2 text-sm font-medium">Average speed (seconds)</h2><Bars label="Average speed per day" color="bg-teal-500" format={(n) => `${n.toFixed(2)}s`} data={o.daily.map((d) => ({ label: d.date, value: d.avgLatencyMs / 1000 }))} /></section>
          </div>
          <section className="card"><h2 className="mb-2 font-medium">By agent</h2><StatTable rows={o.byAgent} showRatings /></section>
          <section className="card"><h2 className="mb-2 font-medium">By model</h2><StatTable rows={o.byModel} /></section>
          <section className="card">
            <h2 className="mb-2 font-medium">Most common errors</h2>
            {o.topErrors.length === 0 ? <Empty>No errors in this period.</Empty> : (
              <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">{o.topErrors.map((e) => <li key={e.message} className="flex justify-between gap-4 py-1.5"><span className="break-words">{e.message}</span><span className="badge shrink-0">{e.count}×</span></li>)}</ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

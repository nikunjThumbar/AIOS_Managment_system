"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { AlertList } from "@/components/alerts";
import { Bars } from "@/components/bars";
import { RoutingPanel } from "@/components/routing-panel";
import { AlertEmailsSwitch, ExpensesPanel } from "@/components/expenses-panel";
import { Empty, ErrorBox, PageHeader } from "@/components/ui";
import { usd, type Budget, type Overview } from "@/lib/types";

interface Row { name: string; calls: number; tokens: number; costUsd: number }
interface Summary {
  days: number; calls: number; errors: number; inputTokens: number; outputTokens: number;
  costUsd: number; avgLatencyMs: number; byModel: Row[]; byAgent: Row[];
}
interface Call {
  id: string; source: string; status: string; error: string | null; inputTokens: number; outputTokens: number;
  costUsd: number; latencyMs: number; createdAt: string; aiModel: { displayName: string }; agent: { name: string } | null;
}

function Breakdown({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section className="card">
      <h2 className="mb-2 font-medium">{title}</h2>
      {rows.length === 0 ? <Empty>No calls yet.</Empty> : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500"><tr><th>Name</th><th className="text-right">Calls</th><th className="text-right">Tokens</th><th className="text-right">Cost</th></tr></thead>
          <tbody>
            {[...rows].sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls).map((r) => (
              <tr key={r.name} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-1.5">{r.name}</td><td className="text-right">{r.calls}</td>
                <td className="text-right">{r.tokens.toLocaleString()}</td><td className="text-right">{usd(r.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default function CostPage() {
  const [s, setS] = useState<Summary | null>(null);
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState("");
  const me = useSession();
  const [budget, setBudget] = useState<Budget | null>(null);
  const [daily, setDaily] = useState<Overview["daily"]>([]);

  useEffect(() => {
    api<Budget>("/cost/budget").then(setBudget).catch(() => {});
    api<Overview>("/monitoring/overview?days=30").then((o) => setDaily(o.daily)).catch(() => {});
  }, []);

  async function saveBudget(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const raw = String(new FormData(e.currentTarget).get("budget") ?? "").trim();
    setError("");
    try {
      setBudget(await api<Budget>("/cost/budget", { method: "PUT", json: { monthlyBudgetUsd: raw === "" ? null : Number(raw), hardStop: new FormData(e.currentTarget).get("hardStop") === "on" } }));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    Promise.all([api<Summary>("/usage/summary?days=30"), api<Call[]>("/usage/calls")])
      .then(([sum, c]) => { setS(sum); setCalls(c); })
      .catch((e: Error) => setError(e.message));
  }, []);

  const stats = s && [
    ["Calls (30 days)", s.calls.toLocaleString()],
    ["Tokens", (s.inputTokens + s.outputTokens).toLocaleString()],
    ["Cost", usd(s.costUsd)],
    ["Avg latency", `${(s.avgLatencyMs / 1000).toFixed(2)}s`],
    ["Error rate", s.calls ? `${((s.errors / s.calls) * 100).toFixed(1)}%` : "0%"],
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Cost & usage" subtitle="Every model call through the gateway, with tokens, cost and latency, plus your monthly budget." />
      <ErrorBox error={error} />
      <AlertList />
      {budget && (
        <section className="card space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-medium">Budget for {budget.month}</h2>
            <p className="text-sm text-zinc-500">{budget.daysLeft} day{budget.daysLeft === 1 ? "" : "s"} left</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div><p className="text-xs text-zinc-500">Spent so far</p><p className="text-2xl font-semibold">{usd(budget.spentUsd)}</p></div>
            <div><p className="text-xs text-zinc-500">Forecast for month end</p><p className={`text-2xl font-semibold ${budget.budgetUsd && budget.forecastUsd > budget.budgetUsd ? "text-amber-600" : ""}`}>{usd(budget.forecastUsd)}</p></div>
            <div><p className="text-xs text-zinc-500">Budget</p><p className="text-2xl font-semibold">{budget.budgetUsd ? usd(budget.budgetUsd) : "not set"}</p>{budget.hardStop && <p className="text-xs text-red-600">hard stop on</p>}</div>
          </div>
          {budget.budgetUsd && (
            <div className="h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" role="progressbar" aria-valuenow={Math.round(budget.usedPercent ?? 0)} aria-valuemin={0} aria-valuemax={100}>
              <div className={`h-full ${(budget.usedPercent ?? 0) >= 100 ? "bg-red-500" : (budget.usedPercent ?? 0) >= 80 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(budget.usedPercent ?? 0, 100)}%` }} />
            </div>
          )}
          {hasRole(me.role, "ADMIN") ? (
            <form onSubmit={saveBudget} className="flex flex-wrap items-center gap-2" key={budget.budgetUsd ?? "none"}>
              <label htmlFor="budget" className="text-sm">Monthly budget ($)</label>
              <input id="budget" name="budget" className="input w-36" type="number" min={0.01} step="any" defaultValue={budget.budgetUsd ?? ""} placeholder="No budget" />
              <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="hardStop" defaultChecked={budget.hardStop} /> Stop all agents when the budget is used up</label>
              <button className="btn">Save</button>
              <span className="basis-full text-xs text-zinc-500">You are warned at 80%, at 100%, and when the forecast passes the budget. With the stop ticked, agents also refuse new runs once the budget is spent (until you raise it or untick). Leave the amount empty to remove the budget.</span>
            </form>
          ) : <p className="text-xs text-zinc-500">An administrator sets the budget.</p>}
        </section>
      )}
      <AlertEmailsSwitch />
      <ExpensesPanel />
      <RoutingPanel />
      {daily.length > 0 && <section className="card"><h2 className="mb-2 text-sm font-medium">Cost per day (last 30 days)</h2><Bars label="Cost per day" color="bg-emerald-500" format={usd} data={daily.map((d) => ({ label: d.date, value: d.costUsd }))} /></section>}
      {stats && (
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {stats.map(([label, value]) => (
            <div key={label} className="card"><p className="text-xs text-zinc-500">{label}</p><p className="mt-1 text-2xl font-semibold">{value}</p></div>
          ))}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Breakdown title="By agent" rows={s?.byAgent ?? []} />
        <Breakdown title="By model" rows={s?.byModel ?? []} />
      </div>
      <section className="card overflow-x-auto">
        <h2 className="mb-2 font-medium">Recent calls</h2>
        {calls.length === 0 ? <Empty>No calls yet.</Empty> : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500"><tr><th>Time</th><th>Agent</th><th>Model</th><th>Source</th><th className="text-right">Tokens</th><th className="text-right">Cost</th><th className="text-right">Latency</th><th className="pl-3">Status</th></tr></thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id} className="border-t border-zinc-100 dark:border-zinc-800" title={c.error ?? undefined}>
                  <td className="py-1.5 text-zinc-500">{new Date(c.createdAt).toLocaleTimeString()}</td>
                  <td>{c.agent?.name ?? "—"}</td><td>{c.aiModel.displayName}</td><td>{c.source}</td>
                  <td className="text-right">{c.inputTokens + c.outputTokens}</td><td className="text-right">{usd(c.costUsd)}</td>
                  <td className="text-right">{c.latencyMs} ms</td>
                  <td className="pl-3"><span className={`badge ${c.status === "ok" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"}`}>{c.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

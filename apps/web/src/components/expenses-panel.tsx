"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Mail, Plus, Receipt, Trash2 } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox } from "@/components/ui";
import { usd, type ExpenseList } from "@/lib/types";

const PERIOD = { monthly: "per month", yearly: "per year", one_time: "one-off" } as const;

export function AlertEmailsSwitch() {
  const me = useSession();
  const [s, setS] = useState<{ emails: boolean; emailServerConfigured: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<{ emails: boolean; emailServerConfigured: boolean }>("/monitoring/alert-settings").then(setS).catch(() => {}); }, []);
  if (!s) return null;
  const admin = hasRole(me.role, "ADMIN");
  return (
    <section className="card !p-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5" checked={s.emails} disabled={!admin}
          onChange={(e) => api<typeof s>("/monitoring/alert-settings", { method: "PUT", json: { emails: e.target.checked } }).then(setS).catch((err: Error) => setError(err.message))} />
        <span>
          <span className="flex items-center gap-1.5 font-medium"><Mail size={14} /> Email owners and admins when an alert fires</span>
          <span className="block text-xs text-zinc-500">Budget warnings, error spikes and quality drops. Each alert is sent once per period (budget: month, errors: day, quality: week).{!s.emailServerConfigured && " No email server is set up yet: add SMTP_URL to apps/api/.env, otherwise nothing is sent."}{!admin && " An administrator can change this."}</span>
        </span>
      </label>
      <ErrorBox error={error} />
    </section>
  );
}

export function ExpensesPanel() {
  const me = useSession();
  const admin = hasRole(me.role, "ADMIN");
  const [data, setData] = useState<ExpenseList | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<ExpenseList>("/cost/expenses").then(setData), []);
  useEffect(() => { const t = setTimeout(() => load().catch((e: Error) => setError(e.message)), 0); return () => clearTimeout(t); }, [load]);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setError("");
    try {
      await api("/cost/expenses", { method: "POST", json: { name: f.get("name"), vendor: String(f.get("vendor") ?? "") || undefined, amountUsd: Number(f.get("amount")), period: f.get("period") } });
      form.reset();
      await load();
    } catch (err) { setError((err as Error).message); }
  }
  const act = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); await load(); } catch (err) { setError((err as Error).message); } };

  if (!data) return error ? <ErrorBox error={error} /> : null;
  return (
    <section className="card space-y-3">
      <h2 className="flex items-center gap-2 font-medium"><Receipt size={16} /> Subscriptions &amp; other expenses</h2>
      <ErrorBox error={error} />
      <div className="grid gap-4 sm:grid-cols-4">
        {[["Recurring per month", usd(data.monthlyRecurringUsd)], ["Subscriptions this month", usd(data.thisMonthSubscriptionsUsd)], ["Model usage this month", usd(data.modelUsageUsd)], ["Total this month", usd(data.totalThisMonthUsd)]].map(([l, v]) => (
          <div key={l}><p className="text-xs text-zinc-500">{l}</p><p className="text-xl font-semibold">{v}</p></div>
        ))}
      </div>
      <p className="text-xs text-zinc-500">The monthly budget above covers model usage only. Subscriptions are listed here so you see the full cost.</p>
      {data.items.length === 0 ? <p className="text-sm text-zinc-500">None yet.</p> : (
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {data.items.map((x) => (
            <li key={x.id} className={`flex flex-wrap items-center gap-2 py-2 ${x.active ? "" : "opacity-50"}`}>
              <span className="min-w-0 flex-1"><span className="font-medium">{x.name}</span>{x.vendor && <span className="text-zinc-500"> · {x.vendor}</span>}</span>
              <span>{usd(x.amountUsd)} <span className="text-xs text-zinc-500">{PERIOD[x.period]}</span></span>
              {admin && <>
                <button className="btn-ghost !py-1" onClick={() => act(() => api(`/cost/expenses/${x.id}`, { method: "PATCH", json: { active: !x.active } }))}>{x.active ? "Pause" : "Resume"}</button>
                <button className="btn-ghost !py-1 text-red-600" aria-label={`Delete ${x.name}`} onClick={() => confirm(`Delete "${x.name}"?`) && act(() => api(`/cost/expenses/${x.id}`, { method: "DELETE" }))}><Trash2 size={14} /></button>
              </>}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <form onSubmit={add} className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
          <input className="input w-40" name="name" placeholder="Name, e.g. Hosting" minLength={2} maxLength={80} required aria-label="Name" />
          <input className="input w-36" name="vendor" placeholder="Vendor (optional)" maxLength={80} aria-label="Vendor" />
          <input className="input w-28" name="amount" type="number" min={0.01} step="any" placeholder="Amount $" required aria-label="Amount in dollars" />
          <select className="input w-auto" name="period" defaultValue="monthly" aria-label="How often"><option value="monthly">per month</option><option value="yearly">per year</option><option value="one_time">one-off</option></select>
          <button className="btn"><Plus size={16} /> Add</button>
        </form>
      )}
    </section>
  );
}

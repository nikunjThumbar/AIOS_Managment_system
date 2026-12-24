"use client";

import { useEffect, useState } from "react";
import { Route } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox } from "@/components/ui";
import { usd, type RoutingOverview } from "@/lib/types";

const TIER_TEXT = { fast: "Quick answers and small edits", balanced: "Normal work", strong: "Hard or risky work" } as const;

export function RoutingPanel() {
  const me = useSession();
  const [o, setO] = useState<RoutingOverview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<RoutingOverview>("/routing").then(setO).catch((e: Error) => setError(e.message));
  }, []);

  async function change(mode: string) {
    setError("");
    try { setO(await api<RoutingOverview>("/routing/mode", { method: "PUT", json: { mode } })); } catch (e) { setError((e as Error).message); }
  }

  if (!o) return error ? <ErrorBox error={error} /> : null;
  const none = o.tiers.every((t) => t.ranking.length === 0);
  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-medium"><Route size={16} /> Smart model routing</h2>
        {hasRole(me.role, "ADMIN") ? (
          <select className="input w-auto max-w-full" value={o.mode} onChange={(e) => change(e.target.value)} aria-label="Routing mode">
            {o.modes.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        ) : <span className="badge">{o.modes.find((m) => m.id === o.mode)?.label}</span>}
      </div>
      <ErrorBox error={error} />
      <p className="text-xs text-zinc-500">
        When a task is sent from the Tasks page, AIOS first decides how hard it is (quick, normal or hard), then picks the best model of that kind. The choice uses what really happened in the last 30 days (failures, speed), the model&apos;s price, and its evaluation scores when you have run test sets. A model that keeps failing is left out. Set each model&apos;s kind on the Models page.
      </p>
      {none ? <p className="text-sm text-zinc-500">No real models are set up yet, so tasks use each agent&apos;s own model.</p> : (
        <div className="grid gap-4 lg:grid-cols-3">
          {o.tiers.map((t) => (
            <div key={t.tier} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <p className="text-sm font-medium capitalize">{t.tier} tasks</p>
              <p className="mb-2 text-xs text-zinc-500">{TIER_TEXT[t.tier]}{t.usedTier && t.usedTier !== t.tier ? ` · none set, using ${t.usedTier} models` : ""}</p>
              {t.ranking.length === 0 ? <p className="text-xs text-zinc-500">No models.</p> : (
                <ol className="space-y-2 text-sm">
                  {t.ranking.map((r, i) => (
                    <li key={r.id} className={r.excluded ? "opacity-50" : ""}>
                      <span className="font-medium">{i === 0 && !r.excluded ? "★ " : ""}{r.name}</span>
                      <span className="block text-xs text-zinc-500">{r.why}{r.estCostPerCallUsd > 0 && ` (about ${usd(r.estCostPerCallUsd)} per typical call)`}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      )}
      {o.untiered.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">Not used for tasks until you give them a kind on the Models page: {o.untiered.join(", ")}.</p>}
    </section>
  );
}

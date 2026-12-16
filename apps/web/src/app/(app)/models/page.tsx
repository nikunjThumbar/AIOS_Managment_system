"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plug, RefreshCw, Trash2, Play } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox, Notice, PageHeader, Empty } from "@/components/ui";
import { PROVIDER_LABELS, usd, type AiModel, type Provider, type ProviderType } from "@/lib/types";

export default function ModelsPage() {
  const me = useSession();
  const isAdmin = hasRole(me.role, "ADMIN");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<AiModel[]>([]);
  const [type, setType] = useState<ProviderType>("ollama");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    () => Promise.all([api<Provider[]>("/providers"), api<AiModel[]>("/models")]).then(([p, m]) => { setProviders(p); setModels(m); }),
    [],
  );
  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

  async function act(key: string, fn: () => Promise<string | void>) {
    setBusy(key); setError(""); setNotice("");
    try { const msg = await fn(); if (msg) setNotice(msg); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  function addProvider(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ""));
    act("add", async () => {
      const p = await api<Provider>("/providers", { method: "POST", json: data });
      form.reset(); setType("ollama");
      const r = await api<{ added: number }>(`/providers/${p.id}/sync-models`, { method: "POST" }).catch(() => null);
      return r ? `Provider added with ${r.added} models.` : "Provider added, but its models could not be loaded. Check it is running, then press Sync.";
    });
  }

  const testProvider = (p: Provider) => act(`test-${p.id}`, async () => {
    const r = await api<{ ok: boolean; modelCount?: number; error?: string }>(`/providers/${p.id}/test`, { method: "POST" });
    if (!r.ok) throw new Error(`${p.name}: ${r.error}`);
    return `${p.name} is reachable (${r.modelCount} models).`;
  });
  const sync = (p: Provider) => act(`sync-${p.id}`, async () => {
    const r = await api<{ added: number }>(`/providers/${p.id}/sync-models`, { method: "POST" });
    return `${r.added} new models added from ${p.name}.`;
  });
  const toggleProvider = (p: Provider) => act(`tog-${p.id}`, () => api(`/providers/${p.id}`, { method: "PATCH", json: { enabled: !p.enabled } }).then(() => {}));
  const removeProvider = (p: Provider) => {
    if (confirm(`Delete provider ${p.name} and its models?`)) act(`del-${p.id}`, () => api(`/providers/${p.id}`, { method: "DELETE" }).then(() => {}));
  };
  const updateModel = (m: AiModel, data: Partial<AiModel>) => act(`m-${m.id}`, () => api(`/models/${m.id}`, { method: "PATCH", json: data }).then(() => {}));
  const testModel = (m: AiModel) => act(`t-${m.id}`, async () => {
    const r = await api<{ text: string; latencyMs: number }>(`/models/${m.id}/test`, { method: "POST", json: { prompt: "Reply with one short sentence: are you working?" } });
    return `${m.displayName} (${r.latencyMs} ms): ${r.text.slice(0, 200)}`;
  });

  const info = PROVIDER_LABELS[type];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Models" subtitle="Connect AI providers and manage the model catalogue. Every call goes through the AIOS gateway." />
      <ErrorBox error={error} />
      <Notice text={notice} />

      <section className="card">
        <h2 className="mb-3 font-medium">Providers</h2>
        {providers.length === 0 && <Empty>No providers yet. Add Ollama for free local models, or Mock to try AIOS offline.</Empty>}
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {providers.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <Plug size={16} className={p.enabled ? "text-emerald-500" : "text-zinc-400"} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{p.name} <span className="badge ml-1">{PROVIDER_LABELS[p.type]?.label ?? p.type}</span></p>
                <p className="truncate text-xs text-zinc-500">{p.baseUrl ?? "default URL"} · {p._count.models} models · {p.hasApiKey ? "key saved (encrypted)" : "no key"}</p>
              </div>
              {isAdmin && (
                <div className="flex gap-1">
                  <button className="btn-ghost" disabled={!!busy} onClick={() => testProvider(p)}>Test</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => sync(p)}><RefreshCw size={14} className={busy === `sync-${p.id}` ? "animate-spin" : ""} /> Sync</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => toggleProvider(p)}>{p.enabled ? "Disable" : "Enable"}</button>
                  <button className="btn-ghost text-red-600" disabled={!!busy} onClick={() => removeProvider(p)} aria-label={`Delete ${p.name}`}><Trash2 size={14} /></button>
                </div>
              )}
            </li>
          ))}
        </ul>

        {isAdmin && (
          <form onSubmit={addProvider} className="mt-4 space-y-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
            <div className="grid gap-2 sm:grid-cols-4">
              <select className="input" name="type" value={type} onChange={(e) => setType(e.target.value as ProviderType)} aria-label="Provider type">
                {Object.entries(PROVIDER_LABELS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <input className="input" name="name" placeholder="Name, e.g. Local Ollama" required minLength={2} aria-label="Provider name" />
              <input className="input" name="baseUrl" aria-label="Base URL"
                placeholder={info.defaultUrl ?? (type === "openai_compatible" ? "https://api.groq.com/openai/v1" : "Base URL (optional)")} />
              {info.needsKey
                ? <input className="input" name="apiKey" type="password" placeholder="API key" autoComplete="off" aria-label="API key" />
                : <span className="self-center text-xs text-zinc-500">No key needed</span>}
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-zinc-500">{info.hint}</p>
              <button className="btn" disabled={!!busy}>{busy === "add" ? "Adding…" : "Add provider"}</button>
            </div>
          </form>
        )}
      </section>

      <section className="card overflow-x-auto">
        <h2 className="mb-3 font-medium">Model catalogue</h2>
        {models.length === 0 ? <Empty>No models yet. Add a provider and its models load automatically.</Empty> : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="pb-2">Model</th><th className="pb-2">Provider</th><th className="pb-2">$ / 1M in</th><th className="pb-2">$ / 1M out</th><th className="pb-2">Enabled</th><th /></tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-2 font-medium">{m.displayName}</td>
                  <td className="py-2 text-zinc-500">{m.provider.name}</td>
                  {(["inputPricePerM", "outputPricePerM"] as const).map((f) => (
                    <td key={f} className="py-2">
                      {isAdmin ? (
                        <input className="input w-24 py-1" type="number" min={0} step="0.01" defaultValue={m[f]} aria-label={f}
                          onBlur={(e) => { if (Number(e.target.value) !== m[f]) updateModel(m, { [f]: Number(e.target.value) }); }} />
                      ) : usd(m[f])}
                    </td>
                  ))}
                  <td className="py-2">
                    <input type="checkbox" checked={m.enabled} disabled={!isAdmin || !!busy} onChange={() => updateModel(m, { enabled: !m.enabled })} aria-label="Enabled" />
                  </td>
                  <td className="py-2 text-right">
                    {hasRole(me.role, "OPERATOR") && (
                      <button className="btn-ghost" disabled={!!busy || !m.enabled} onClick={() => testModel(m)}>
                        <Play size={14} /> {busy === `t-${m.id}` ? "Testing…" : "Test"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

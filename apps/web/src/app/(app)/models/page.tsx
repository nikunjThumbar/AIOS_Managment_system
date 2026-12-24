"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Plug, RefreshCw, Trash2, Play, Pencil, Plus } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox, Notice, PageHeader, Empty } from "@/components/ui";
import { CUSTOM_API_PRESETS, PROVIDER_LABELS, usd, type AiModel, type Provider, type ProviderType } from "@/lib/types";

/** Form fields as a JSON body: blanks dropped, numeric fields converted. */
function formBody(form: HTMLFormElement, numeric: string[] = []) {
  const out: Record<string, string | number> = {};
  for (const [k, v] of new FormData(form)) {
    if (v === "") continue;
    out[k] = numeric.includes(k) ? Number(v) : String(v);
  }
  return out;
}

function EditProvider({ p, onSave, onCancel }: { p: Provider; onSave: (body: Record<string, string | number>) => void; onCancel: () => void }) {
  const needsKey = PROVIDER_LABELS[p.type]?.needsKey;
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); onSave(formBody(e.currentTarget)); }}
      className="mt-2 grid w-full gap-2 rounded-lg bg-zinc-50 p-3 sm:grid-cols-4 dark:bg-zinc-800/50"
    >
      <input className="input" name="name" defaultValue={p.name} required minLength={2} aria-label="Provider name" />
      <input className="input" name="baseUrl" defaultValue={p.baseUrl ?? ""} placeholder="Base URL (default)" aria-label="Base URL" />
      {needsKey
        ? <input className="input" name="apiKey" type="password" autoComplete="off" aria-label="New API key"
            placeholder={p.hasApiKey ? "New API key (blank = keep)" : "API key"} />
        : <span className="self-center text-xs text-zinc-500">No key needed</span>}
      <div className="flex gap-2">
        <button className="btn flex-1">Save</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export default function ModelsPage() {
  const me = useSession();
  const isAdmin = hasRole(me.role, "ADMIN");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<AiModel[]>([]);
  const [type, setType] = useState<ProviderType>("openai_compatible");
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const addForm = useRef<HTMLFormElement>(null);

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
    const data = formBody(form);
    act("add", async () => {
      const p = await api<Provider>("/providers", { method: "POST", json: data });
      form.reset();
      const r = await api<{ added: number }>(`/providers/${p.id}/sync-models`, { method: "POST" }).catch(() => null);
      return r
        ? `${p.name} added with ${r.added} models.`
        : `${p.name} added, but its model list could not be loaded. Add its models by hand under "Add a model", or check the URL and key and press Sync.`;
    });
  }

  function applyPreset(preset: (typeof CUSTOM_API_PRESETS)[number]) {
    const f = addForm.current;
    if (!f) return;
    (f.elements.namedItem("name") as HTMLInputElement).value = preset.name;
    (f.elements.namedItem("baseUrl") as HTMLInputElement).value = preset.baseUrl;
    (f.elements.namedItem("apiKey") as HTMLInputElement | null)?.focus();
  }

  function addModel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = formBody(form, ["inputPricePerM", "outputPricePerM", "contextWindow"]);
    act("addModel", async () => {
      await api("/models", { method: "POST", json: data });
      form.reset();
      return `Model ${data.displayName || data.modelId} added. Press Test to check it works.`;
    });
  }

  const saveProvider = (p: Provider, body: Record<string, string | number>) =>
    act(`edit-${p.id}`, async () => {
      await api(`/providers/${p.id}`, { method: "PATCH", json: body });
      setEditing(null);
      return `${p.name} updated.`;
    });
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
  const removeModel = (m: AiModel) => {
    if (confirm(`Delete model ${m.displayName}?`)) act(`dm-${m.id}`, () => api(`/models/${m.id}`, { method: "DELETE" }).then(() => {}));
  };
  const testModel = (m: AiModel) => act(`t-${m.id}`, async () => {
    const r = await api<{ text: string; latencyMs: number }>(`/models/${m.id}/test`, { method: "POST", json: { prompt: "Reply with one short sentence: are you working?" } });
    return `${m.displayName} (${r.latencyMs} ms): ${r.text.slice(0, 200)}`;
  });

  const info = PROVIDER_LABELS[type];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Models" subtitle="Connect AI providers or your own custom APIs, and manage the model catalogue. Speed tiers tell the task router which model to use: Fast models also do the routing." />
      <ErrorBox error={error} />
      <Notice text={notice} />

      <section className="card">
        <h2 className="mb-3 font-medium">Providers</h2>
        {providers.length === 0 && <Empty>No providers yet. Add a custom API, Gemini, or Ollama below.</Empty>}
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {providers.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <Plug size={16} className={p.enabled ? "text-emerald-500" : "text-zinc-400"} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{p.name} <span className="badge ml-1">{PROVIDER_LABELS[p.type]?.label ?? p.type}</span></p>
                <p className="truncate text-xs text-zinc-500">{p.baseUrl ?? "default URL"} · {p._count.models} models · {p.hasApiKey ? "key saved (encrypted)" : "no key"}</p>
              </div>
              {isAdmin && (
                <div className="flex flex-wrap gap-1">
                  <button className="btn-ghost" disabled={!!busy} onClick={() => setEditing(editing === p.id ? null : p.id)}><Pencil size={14} /> Edit</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => testProvider(p)}>Test</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => sync(p)}><RefreshCw size={14} className={busy === `sync-${p.id}` ? "animate-spin" : ""} /> Sync</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => toggleProvider(p)}>{p.enabled ? "Disable" : "Enable"}</button>
                  <button className="btn-ghost text-red-600" disabled={!!busy} onClick={() => removeProvider(p)} aria-label={`Delete ${p.name}`}><Trash2 size={14} /></button>
                </div>
              )}
              {editing === p.id && <EditProvider p={p} onSave={(b) => saveProvider(p, b)} onCancel={() => setEditing(null)} />}
            </li>
          ))}
        </ul>

        {isAdmin && (
          <form ref={addForm} onSubmit={addProvider} className="mt-4 space-y-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
            <h3 className="text-sm font-medium">Add a provider or custom API</h3>
            <div className="grid gap-2 sm:grid-cols-4">
              <select className="input" name="type" value={type} onChange={(e) => setType(e.target.value as ProviderType)} aria-label="Provider type">
                {Object.entries(PROVIDER_LABELS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <input className="input" name="name" placeholder="Name, e.g. My company API" required minLength={2} aria-label="Provider name" />
              <input className="input" name="baseUrl" aria-label="Base URL" required={type === "openai_compatible"}
                placeholder={info.defaultUrl ?? (type === "openai_compatible" ? "https://api.example.com/v1" : "Base URL (optional)")} />
              {info.needsKey
                ? <input className="input" name="apiKey" type="password" placeholder="API key" autoComplete="off" aria-label="API key" />
                : <span className="self-center text-xs text-zinc-500">No key needed</span>}
            </div>
            {type === "openai_compatible" && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-zinc-500">Presets:</span>
                {CUSTOM_API_PRESETS.map((preset) => (
                  <button type="button" key={preset.name} className="badge cursor-pointer px-2.5 py-1 hover:bg-indigo-100 dark:hover:bg-indigo-900" onClick={() => applyPreset(preset)}>
                    {preset.name}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-zinc-500">{info.hint}</p>
              <button className="btn shrink-0" disabled={!!busy}>{busy === "add" ? "Adding…" : "Add provider"}</button>
            </div>
          </form>
        )}
      </section>

      <section className="card overflow-x-auto">
        <h2 className="mb-3 font-medium">Model catalogue</h2>
        {models.length === 0 ? <Empty>No models yet. Add a provider (its models load automatically) or add a model by hand below.</Empty> : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="pb-2">Model</th><th className="pb-2">Provider</th><th className="pb-2">$ / 1M in</th><th className="pb-2">$ / 1M out</th><th className="pb-2" title="Used by the task router: Fast also routes tasks">Speed tier</th><th className="pb-2" title="Can read images you send">Sees images</th><th className="pb-2" title="Can create or edit images">Creates images</th><th className="pb-2">Enabled</th><th /></tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.id} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-2">
                    <p className="font-medium">{m.displayName}</p>
                    {m.displayName !== m.modelId && <p className="text-xs text-zinc-500">{m.modelId}</p>}
                  </td>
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
                    {isAdmin ? (
                      <select className="input w-28 py-1" value={m.tier ?? ""} aria-label="Speed tier" disabled={!!busy}
                        onChange={(e) => updateModel(m, { tier: (e.target.value || null) as AiModel["tier"] })}>
                        <option value="">—</option><option value="fast">Fast</option><option value="balanced">Balanced</option><option value="strong">Strong</option>
                      </select>
                    ) : <span className="capitalize">{m.tier ?? "—"}</span>}
                  </td>
                  {(["supportsVision", "supportsImageOutput"] as const).map((f) => (
                    <td key={f} className="py-2">
                      <input type="checkbox" checked={m[f]} disabled={!isAdmin || !!busy} aria-label={f === "supportsVision" ? "Sees images" : "Creates images"}
                        onChange={() => updateModel(m, { [f]: !m[f] })} />
                    </td>
                  ))}
                  <td className="py-2">
                    <input type="checkbox" checked={m.enabled} disabled={!isAdmin || !!busy} onChange={() => updateModel(m, { enabled: !m.enabled })} aria-label="Enabled" />
                  </td>
                  <td className="py-2 text-right whitespace-nowrap">
                    {hasRole(me.role, "OPERATOR") && (
                      <button className="btn-ghost" disabled={!!busy || !m.enabled} onClick={() => testModel(m)}>
                        <Play size={14} /> {busy === `t-${m.id}` ? "Testing…" : "Test"}
                      </button>
                    )}
                    {isAdmin && (
                      <button className="btn-ghost text-red-600" disabled={!!busy} onClick={() => removeModel(m)} aria-label={`Delete ${m.displayName}`}><Trash2 size={14} /></button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {isAdmin && providers.length > 0 && (
          <form onSubmit={addModel} className="mt-4 space-y-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
            <h3 className="text-sm font-medium">Add a model by hand</h3>
            <p className="text-xs text-zinc-500">Use the exact model ID from your provider&apos;s documentation, e.g. <code>llama-3.3-70b-versatile</code> or <code>my-finetuned-model</code>.</p>
            <div className="grid gap-2 sm:grid-cols-6">
              <select className="input sm:col-span-1" name="providerId" required aria-label="Provider">
                {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <input className="input sm:col-span-2" name="modelId" placeholder="Model ID (required)" required aria-label="Model ID" />
              <input className="input" name="displayName" placeholder="Display name" aria-label="Display name" />
              <input className="input" name="inputPricePerM" type="number" min={0} step="0.01" placeholder="$ / 1M in" aria-label="Input price per 1M tokens" />
              <input className="input" name="outputPricePerM" type="number" min={0} step="0.01" placeholder="$ / 1M out" aria-label="Output price per 1M tokens" />
            </div>
            <div className="flex justify-end">
              <button className="btn" disabled={!!busy}><Plus size={16} /> {busy === "addModel" ? "Adding…" : "Add model"}</button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

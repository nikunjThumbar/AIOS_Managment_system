"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Copy, KeyRound } from "lucide-react";
import { api } from "@/lib/api";
import { ErrorBox } from "@/components/ui";
import { timeAgo, type Agent } from "@/lib/types";

interface ApiKey { id: string; name: string; prefix: string; scope: string; createdAt: string; lastUsedAt: string | null; expiresAt: string | null; agentIds: string[] | null }
interface Fresh { name: string; token: string; webhookSecret: string }

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-xs font-medium">{label}</p>
      <div className="flex gap-2">
        <input className="input font-mono text-xs" readOnly value={value} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        <button className="btn" type="button" onClick={() => navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}><Copy size={14} /> {copied ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );
}

/** Admins create API keys for other systems (CRM, scripts, automation) to run agents. */
export function ApiKeysPanel() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => setKeys((await api<ApiKey[]>("/tokens")).filter((t) => t.scope === "service")), []);
  useEffect(() => {
    const t = setTimeout(() => {
      Promise.all([load(), api<Agent[]>("/agents").then((a) => setAgents(a.filter((x) => x.status !== "RETIRED")))]).catch((e: Error) => setError(e.message));
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const agentIds = f.getAll("agentIds").map(String);
    const days = Number(f.get("days"));
    setError("");
    try {
      const k = await api<ApiKey & { token: string; webhookSecret: string }>("/tokens", { method: "POST", json: { name: f.get("name"), scope: "service", ...(agentIds.length ? { agentIds } : {}), ...(days ? { expiresInDays: days } : {}) } });
      setFresh({ name: k.name, token: k.token, webhookSecret: k.webhookSecret });
      form.reset();
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function revoke(k: ApiKey) {
    if (!confirm(`Revoke the key "${k.name}"? Systems using it stop working immediately.`)) return;
    try { await api(`/tokens/${k.id}`, { method: "DELETE" }); await load(); } catch (err) { setError((err as Error).message); }
  }

  return (
    <section className="card">
      <h2 className="mb-1 flex items-center gap-2 font-medium"><KeyRound size={16} /> API keys &amp; webhooks</h2>
      <p className="mb-3 text-xs text-zinc-500">
        Let other systems (a CRM, a script, an automation tool) start your agents. A key works only on the public API (<code>/api/v1</code>), can be limited to chosen agents, and is rate limited. Results can be pushed to your server with a signed webhook. See <code>docs/API.md</code> for examples.
      </p>
      <ErrorBox error={error} />
      {fresh && (
        <div className="mb-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
          <p className="font-medium">Your new key for &ldquo;{fresh.name}&rdquo;. Copy both now: they are shown only once.</p>
          <CopyField label="API key (Authorization: Bearer …)" value={fresh.token} />
          <CopyField label="Webhook signing secret" value={fresh.webhookSecret} />
          <button className="btn-ghost" onClick={() => setFresh(null)}>I have saved them</button>
        </div>
      )}
      {keys.length > 0 && (
        <ul className="mb-3 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="font-medium">{k.name}</span>
              <code className="text-xs text-zinc-500">{k.prefix}…</code>
              <span className="badge">{k.agentIds ? `${k.agentIds.length} agent${k.agentIds.length === 1 ? "" : "s"}` : "all agents"}</span>
              <span className="text-xs text-zinc-500">{k.lastUsedAt ? `used ${timeAgo(k.lastUsedAt)}` : "never used"}{k.expiresAt && ` · expires ${new Date(k.expiresAt).toLocaleDateString()}`}</span>
              <button className="btn-ghost ml-auto text-red-600" onClick={() => revoke(k)}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-3">
          <input className="input" name="name" placeholder="Name, e.g. CRM integration" minLength={2} maxLength={60} required aria-label="Key name" />
          <select className="input" name="days" defaultValue="" aria-label="Expiry"><option value="">Never expires</option><option value="30">Expires in 30 days</option><option value="90">Expires in 90 days</option><option value="365">Expires in 1 year</option></select>
          <button className="btn">Create API key</button>
        </div>
        <fieldset>
          <legend className="text-xs font-medium">Agents this key may run (none ticked = all)</legend>
          <div className="flex flex-wrap gap-x-4">
            {agents.map((a) => <label key={a.id} className="flex items-center gap-1.5 py-0.5 text-sm"><input type="checkbox" name="agentIds" value={a.id} /> {a.name}</label>)}
          </div>
        </fieldset>
      </form>
    </section>
  );
}

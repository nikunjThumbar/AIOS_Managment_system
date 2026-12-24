"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Database, FolderOpen, Plus, ShieldCheck } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { AGENT_TOOLS, RISK_STYLE, timeAgo, type DataSource } from "@/lib/types";

interface AuditLog { id: string; action: string; actorType: string; meta: Record<string, unknown> | null; createdAt: string }

const RISK_TEXT = {
  low: "Runs on its own",
  medium: "Runs on its own and shows in the steps",
  high: "Waits for a person to approve",
} as const;

const SECURITY_EVENTS = /^(approval|control|data_source)\./;

export default function SecurityPage() {
  const me = useSession();
  const isAdmin = hasRole(me.role, "ADMIN");
  const [sources, setSources] = useState<DataSource[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [type, setType] = useState<DataSource["type"]>("sqlite");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const [s, l] = await Promise.all([api<DataSource[]>("/data-sources"), isAdmin ? api<AuditLog[]>("/audit-logs?take=200") : Promise.resolve([])]);
    setSources(s);
    setLogs(l.filter((x) => SECURITY_EVENTS.test(x.action)).slice(0, 15));
  }, [isAdmin]);
  useEffect(() => {
    const t = setTimeout(() => load().catch((e: Error) => setError(e.message)), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setError(""); setNotice("");
    try {
      await api("/data-sources", {
        method: "POST",
        json: {
          name: String(f.get("name")), description: String(f.get("description") || "") || undefined, type,
          ...(type === "postgres" ? { connectionUrl: String(f.get("connectionUrl")) } : { path: String(f.get("path")) }),
        },
      });
      form.reset();
      setAdding(false);
      setNotice("Data source added. Give it to an agent on the agent's page (Policy), and tick the matching tool.");
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function act(id: string, fn: () => Promise<unknown>) {
    setError(""); setNotice("");
    try { await fn(); await load(); } catch (err) { setError((err as Error).message); }
  }

  async function test(id: string) {
    setError(""); setNotice("");
    try {
      const r = await api<{ ok: boolean; detail: string }>(`/data-sources/${id}/test`, { method: "POST" });
      if (r.ok) setNotice(`Works: ${r.detail}`); else setError(`Test failed: ${r.detail}`);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Security & permissions" subtitle="What agents may do, which company data they may read, and who decided what." />
      <ErrorBox error={error} />
      <Notice text={notice} />

      <section className="card">
        <h2 className="mb-1 flex items-center gap-2 font-medium"><ShieldCheck size={18} /> Risk levels of tools</h2>
        <p className="mb-3 text-xs text-zinc-500">Every tool has a risk level. High-risk actions always wait in the Control Center. On each agent you can narrow this further (allowed email domains and API hosts) or tighten it (approve everything).</p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-zinc-500"><tr><th className="py-1 pr-3">Tool</th><th className="pr-3">Risk</th><th>What happens</th></tr></thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {AGENT_TOOLS.map((t) => (
                <tr key={t.name}>
                  <td className="py-2 pr-3 font-medium">{t.label}</td>
                  <td className="pr-3"><span className={`badge ${RISK_STYLE[t.risk]}`}>{t.risk}</span></td>
                  <td className="text-zinc-600 dark:text-zinc-400">{RISK_TEXT[t.risk]}. <span className="text-xs text-zinc-500">{t.hint}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-medium"><Database size={18} /> Company data sources <span className="badge">{sources.length}</span></h2>
          {isAdmin && !adding && <button className="btn" onClick={() => setAdding(true)}><Plus size={16} /> Add data source</button>}
        </div>
        <p className="mb-3 text-xs text-zinc-500">Databases and folders agents may read. Access is read-only, and an agent sees only the sources you give it. Connection details are stored encrypted and never shown again.</p>

        {adding && (
          <form onSubmit={add} className="mb-4 space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-700">
            <div className="grid gap-3 sm:grid-cols-3">
              <div><label className="label" htmlFor="ds-name">Name</label><input className="input" id="ds-name" name="name" required minLength={2} placeholder="e.g. shop" /></div>
              <div>
                <label className="label" htmlFor="ds-type">Type</label>
                <select className="input" id="ds-type" value={type} onChange={(e) => setType(e.target.value as DataSource["type"])}>
                  <option value="sqlite">SQLite database file</option>
                  <option value="postgres">PostgreSQL database</option>
                  <option value="folder">Folder of documents</option>
                </select>
              </div>
              <div><label className="label" htmlFor="ds-desc">What is in it (the agent reads this)</label><input className="input" id="ds-desc" name="description" placeholder="e.g. Customer orders" /></div>
            </div>
            {type === "postgres" ? (
              <div>
                <label className="label" htmlFor="ds-url">Connection URL</label>
                <input className="input" id="ds-url" name="connectionUrl" required placeholder="postgres://reader:password@host:5432/database" autoComplete="off" />
                <p className="mt-1 text-xs text-zinc-500">Use a database user that can only read. AIOS also opens every query in read-only mode, but a read-only user is the safest.</p>
              </div>
            ) : (
              <div>
                <label className="label" htmlFor="ds-path">{type === "folder" ? "Folder path on this server" : "SQLite file path on this server"}</label>
                <input className="input" id="ds-path" name="path" required placeholder={type === "folder" ? "C:\\company\\documents" : "C:\\company\\shop.db"} />
                {type === "folder" && <p className="mt-1 text-xs text-zinc-500">Agents can list and read text files inside this folder only. Files like .env, keys and certificates are never readable.</p>}
              </div>
            )}
            <div className="flex justify-end gap-2"><button type="button" className="btn-ghost" onClick={() => setAdding(false)}>Cancel</button><button className="btn">Add</button></div>
          </form>
        )}

        {sources.length === 0 ? <Empty>No data sources yet.{isAdmin ? "" : " An admin can add them."}</Empty> : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {sources.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                {s.type === "folder" ? <FolderOpen size={18} className="text-zinc-400" /> : <Database size={18} className="text-zinc-400" />}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{s.name} <span className="badge ml-1">{s.type}</span> {!s.enabled && <span className="badge">disabled</span>}</p>
                  <p className="truncate text-xs text-zinc-500">{s.description ? `${s.description} · ` : ""}{s.type === "postgres" ? "connection saved (encrypted)" : s.path}</p>
                </div>
                {isAdmin && (
                  <div className="flex gap-1">
                    <button className="btn-ghost" onClick={() => test(s.id)}>Test</button>
                    <button className="btn-ghost" onClick={() => act(s.id, () => api(`/data-sources/${s.id}`, { method: "PATCH", json: { enabled: !s.enabled } }))}>{s.enabled ? "Disable" : "Enable"}</button>
                    <button className="btn-ghost text-red-600" onClick={() => confirm(`Remove "${s.name}"? Agents lose access to it. The data itself is not touched.`) && act(s.id, () => api(`/data-sources/${s.id}`, { method: "DELETE" }))}>Remove</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {isAdmin && (
        <section className="card">
          <h2 className="mb-2 font-medium">Recent security events</h2>
          {logs.length === 0 ? <Empty>No approvals, stops or data-source changes yet. The full log is in Settings.</Empty> : (
            <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              {logs.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="badge">{l.actorType.toLowerCase()}</span>
                  <span className="font-medium">{l.action.replace(/[._]/g, " ")}</span>
                  {typeof l.meta?.summary === "string" && <span className="truncate text-zinc-500">{l.meta.summary}</span>}
                  <span className="ml-auto text-xs text-zinc-500">{timeAgo(l.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

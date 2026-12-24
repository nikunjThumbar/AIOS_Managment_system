"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plug, RefreshCw, Trash2 } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { timeAgo, type Integration } from "@/lib/types";

export default function IntegrationsPage() {
  const me = useSession();
  const admin = hasRole(me.role, "ADMIN");
  const [items, setItems] = useState<Integration[]>([]);
  const [type, setType] = useState<"mcp" | "slack">("mcp");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => setItems(await api<Integration[]>("/integrations")), []);
  useEffect(() => {
    const t = setTimeout(() => load().catch((e: Error) => setError(e.message)), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function run(id: string, fn: () => Promise<void>) {
    setBusy(id);
    setError("");
    setNotice("");
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const headerName = String(f.get("headerName") ?? "").trim();
    setError("");
    setNotice("");
    try {
      await api("/integrations", { method: "POST", json: {
        type, name: String(f.get("name")).trim(), url: String(f.get("url")).trim(),
        ...(type === "mcp" && headerName ? { headers: { [headerName]: String(f.get("headerValue") ?? "") } } : {}),
        requireApproval: f.get("requireApproval") === "on",
      } });
      form.reset();
      setNotice(type === "mcp" ? "Added. Press “Check connection” to load its tools." : "Added. Press “Send test message” to see it arrive.");
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Integrations" subtitle="Connect outside systems your agents can use: tools from MCP servers, and Slack messages." />
      <ErrorBox error={error} />
      {notice && <Notice text={notice} />}
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Connecting a system does not give every agent access. Tick it on each agent&apos;s settings. By default every call waits in the Control Center until a person approves it. Turn that off only for tools you trust, such as read-only ones.
      </p>

      {items.length === 0 ? <Empty>No integrations yet.</Empty> : (
        <div className="space-y-3">
          {items.map((i) => (
            <div key={i.id} className="card space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Plug size={16} />
                <span className="font-medium">{i.name}</span>
                <span className="badge">{i.type === "mcp" ? "MCP server" : "Slack"}</span>
                {!i.enabled && <span className="badge">switched off</span>}
                <span className="text-xs text-zinc-500">{i.url}</span>
              </div>
              {i.type === "mcp" && (
                <div className="text-sm">
                  {i.lastError ? <p className="text-red-600 dark:text-red-400">Last check failed: {i.lastError}</p>
                    : i.tools.length ? <p><span className="font-medium">Tools:</span> {i.tools.map((t) => t.name).join(", ")} <span className="text-xs text-zinc-500">· checked {timeAgo(i.lastCheckedAt!)}</span></p>
                    : <p className="text-zinc-500">Not checked yet: no tools loaded.</p>}
                </div>
              )}
              {admin && (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={i.requireApproval} disabled={busy === i.id} onChange={(e) => run(i.id, () => api(`/integrations/${i.id}`, { method: "PATCH", json: { requireApproval: e.target.checked } }).then(() => undefined))} /> Every call needs approval</label>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={i.enabled} disabled={busy === i.id} onChange={(e) => run(i.id, () => api(`/integrations/${i.id}`, { method: "PATCH", json: { enabled: e.target.checked } }).then(() => undefined))} /> Switched on</label>
                  {i.type === "mcp" ? (
                    <button className="btn" disabled={busy === i.id} onClick={() => run(i.id, async () => {
                      const r = await api<{ ok: boolean; error?: string; tools?: unknown[] }>(`/integrations/${i.id}/check`, { method: "POST" });
                      setNotice(r.ok ? `Connected. ${r.tools?.length ?? 0} tool(s) found.` : "");
                    })}><RefreshCw size={14} /> Check connection</button>
                  ) : (
                    <button className="btn" disabled={busy === i.id} onClick={() => run(i.id, async () => {
                      const r = await api<{ ok: boolean; error?: string }>(`/integrations/${i.id}/test-message`, { method: "POST" });
                      if (r.ok) setNotice("Test message sent. Look in your Slack channel."); else setError(r.error ?? "Slack did not accept the message");
                    })}>Send test message</button>
                  )}
                  <button className="btn" disabled={busy === i.id} onClick={() => { if (confirm(`Remove “${i.name}”? Agents lose access to it.`)) run(i.id, () => api(`/integrations/${i.id}`, { method: "DELETE" }).then(() => undefined)); }}><Trash2 size={14} /> Remove</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {admin && (
        <form onSubmit={create} className="card space-y-3">
          <h2 className="font-medium">Add an integration</h2>
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-1.5"><input type="radio" checked={type === "mcp"} onChange={() => setType("mcp")} /> MCP server (tools)</label>
            <label className="flex items-center gap-1.5"><input type="radio" checked={type === "slack"} onChange={() => setType("slack")} /> Slack (post messages)</label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="name">Name</label>
              <input className="input" id="name" name="name" required minLength={2} maxLength={40} placeholder={type === "mcp" ? "crm" : "team-chat"} />
              <p className="text-xs text-zinc-500">Short, no spaces. The agent sees this name.</p>
            </div>
            <div>
              <label className="label" htmlFor="url">{type === "mcp" ? "Server address" : "Slack incoming webhook address"}</label>
              <input className="input" id="url" name="url" required type="password" autoComplete="off" placeholder={type === "mcp" ? "https://mcp.example.com/mcp" : "https://hooks.slack.com/services/…"} />
              {type === "slack" && <p className="text-xs text-zinc-500">Stored encrypted. Create one in Slack: Apps → Incoming Webhooks.</p>}
            </div>
          </div>
          {type === "mcp" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label className="label" htmlFor="headerName">Header name (optional)</label><input className="input" id="headerName" name="headerName" placeholder="Authorization" autoComplete="off" /></div>
              <div><label className="label" htmlFor="headerValue">Header value (optional)</label><input className="input" id="headerValue" name="headerValue" type="password" autoComplete="off" placeholder="Bearer …" /><p className="text-xs text-zinc-500">For servers that need a key. Stored encrypted and never shown again.</p></div>
            </div>
          )}
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="requireApproval" defaultChecked /> Every call waits for a person to approve (recommended)</label>
          <button className="btn btn-primary" type="submit">Add</button>
        </form>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Bot, Plus, Users, X } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { AgentConfigFields, readConfig } from "@/components/agent-config-form";
import { AGENT_TEMPLATES, STATUS_STYLE, type Agent, type AiModel, type DataSource, type KnowledgeCollection, type Integration } from "@/lib/types";

export default function AgentsPage() {
  const me = useSession();
  const router = useRouter();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [models, setModels] = useState<AiModel[]>([]);
  const [dataSources, setDataSources] = useState<DataSource[]>([]);
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [creating, setCreating] = useState(false);
  const [template, setTemplate] = useState(-1);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([api<Agent[]>("/agents"), api<AiModel[]>("/models"), api<DataSource[]>("/data-sources"), api<KnowledgeCollection[]>("/knowledge/collections"), api<Integration[]>("/integrations")])
      .then(([a, m, d, k, n]) => { setAgents(a); setModels(m); setDataSources(d); setCollections(k); setIntegrations(n); })
      .catch((e: Error) => setError(e.message));
  }, []);

  const [addingTeam, setAddingTeam] = useState(false);
  const [notice, setNotice] = useState("");

  /** Creates the 13 specialist agents on the best available model: Strong tier first, then Balanced, Fast, any. */
  async function addTeam() {
    const usable = models.filter((m) => m.enabled && m.provider.enabled && m.provider.type !== "mock");
    const ranked = [
      ...usable.filter((m) => m.tier === "strong"), ...usable.filter((m) => m.tier === "balanced"),
      ...usable.filter((m) => m.tier === "fast"), ...usable.filter((m) => !m.tier),
    ];
    if (!ranked.length) { setError("Add an AI provider on the Models page first."); return; }
    setAddingTeam(true); setError(""); setNotice("");
    try {
      const r = await api<{ created: string[]; skipped: number }>("/agents/specialist-team", {
        method: "POST", json: { aiModelId: ranked[0].id, fallbackModelIds: ranked.slice(1, 3).map((m) => m.id) },
      });
      setNotice(r.created.length ? `Added ${r.created.length} specialists on ${ranked[0].displayName}: ${r.created.join(", ")}.` : "The specialist team is already here.");
      setAgents(await api<Agent[]>("/agents"));
    } catch (err) { setError((err as Error).message); }
    finally { setAddingTeam(false); }
  }

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    try {
      const a = await api<Agent>("/agents", { method: "POST", json: readConfig(e) });
      router.push(`/agents/${a.id}`);
    } catch (err) { setError((err as Error).message); }
  }

  const t = AGENT_TEMPLATES[template];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Agents" subtitle="Your AI workforce: each agent has a role, instructions and a model.">
        {canEdit && !creating && (
          <div className="flex gap-2">
            <button className="btn-ghost" disabled={addingTeam} onClick={addTeam}><Users size={16} /> {addingTeam ? "Adding…" : "Add specialist team"}</button>
            <button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> New agent</button>
          </div>
        )}
      </PageHeader>
      <ErrorBox error={error} />
      <Notice text={notice} />

      {creating && (
        <form key={template} onSubmit={create} className="card space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">New agent</h2>
            <button type="button" className="btn-ghost" onClick={() => setCreating(false)} aria-label="Close"><X size={16} /></button>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="self-center text-sm text-zinc-500">Start from a template:</span>
            {AGENT_TEMPLATES.map((tp, i) => (
              <button type="button" key={tp.name} onClick={() => setTemplate(i)}
                className={`badge cursor-pointer px-3 py-1 ${i === template ? "!bg-indigo-600 !text-white" : ""}`}>{tp.name}</button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="name">Name</label><input className="input" id="name" name="name" required minLength={2} defaultValue={t?.name} /></div>
            <div><label className="label" htmlFor="role">Role</label><input className="input" id="role" name="role" required minLength={2} defaultValue={t?.role} placeholder="e.g. a research specialist" /></div>
          </div>
          <div><label className="label" htmlFor="description">Description (optional)</label><input className="input" id="description" name="description" /></div>
          <AgentConfigFields models={models} dataSources={dataSources} collections={collections} integrations={integrations} defaults={{ instructions: t?.instructions, tools: t?.tools }} />
          <div className="flex justify-end"><button className="btn">Create agent (as Draft)</button></div>
        </form>
      )}

      <section className="card">
        {agents === null ? <Empty>Loading…</Empty> : agents.length === 0 ? <Empty>No agents yet. Create your first one from a template.</Empty> : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {agents.map((a) => (
              <li key={a.id}>
                <Link href={`/agents/${a.id}`} className="flex items-center gap-3 py-3 hover:opacity-80">
                  <span className="grid size-9 place-items-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300"><Bot size={18} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{a.name}</p>
                    <p className="truncate text-xs text-zinc-500">{a.role} · v{a.version} · {a.model}</p>
                  </div>
                  <span className={`badge ${STATUS_STYLE[a.status]}`}>{a.status}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

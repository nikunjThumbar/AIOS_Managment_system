"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Bot, Plus, X } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, PageHeader } from "@/components/ui";
import { AgentConfigFields, readConfig } from "@/components/agent-config-form";
import { AGENT_TEMPLATES, STATUS_STYLE, type Agent, type AiModel } from "@/lib/types";

export default function AgentsPage() {
  const me = useSession();
  const router = useRouter();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [models, setModels] = useState<AiModel[]>([]);
  const [creating, setCreating] = useState(false);
  const [template, setTemplate] = useState(-1);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([api<Agent[]>("/agents"), api<AiModel[]>("/models")])
      .then(([a, m]) => { setAgents(a); setModels(m); })
      .catch((e: Error) => setError(e.message));
  }, []);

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
        {canEdit && !creating && <button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> New agent</button>}
      </PageHeader>
      <ErrorBox error={error} />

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
          <AgentConfigFields models={models} defaults={{ instructions: t?.instructions, tools: t?.tools }} />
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

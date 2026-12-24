"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowRight, ArrowUp, Pencil, Play, Plus, Sparkles, Trash2, X } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { STEP_STYLE, timeAgo, type Agent, type Workflow, type WorkflowRun, type WorkflowStep } from "@/lib/types";

const MAX_STEPS = 8;
const blankStep = (agentId = ""): WorkflowStep => ({ agentId, name: "", instruction: "" });

/** Builder for a workflow's steps: pick an agent, name the step, say what it does; reorder and remove. */
function WorkflowEditor({ agents, initial, onSave, onCancel }: {
  agents: Agent[]; initial?: Workflow; onSave: (body: { name: string; description?: string; steps: WorkflowStep[] }) => Promise<void>; onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [steps, setSteps] = useState<WorkflowStep[]>(initial?.steps.map(({ agentId, name, instruction }) => ({ agentId, name, instruction })) ?? [blankStep(agents[0]?.id), blankStep(agents[0]?.id)]);
  const [saving, setSaving] = useState(false);

  const update = (i: number, patch: Partial<WorkflowStep>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setSteps(next);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        name, description: description || undefined,
        steps: steps.map((s) => ({ ...s, name: s.name.trim() || agents.find((a) => a.id === s.agentId)?.name || "Step" })),
      });
    } finally { setSaving(false); }
  }

  return (
    <form onSubmit={submit} className="card space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">{initial ? `Edit "${initial.name}"` : "New workflow"}</h2>
        <button type="button" className="btn-ghost" onClick={onCancel} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label" htmlFor="wf-name">Name</label><input className="input" id="wf-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} /></div>
        <div><label className="label" htmlFor="wf-desc">Description (optional)</label><input className="input" id="wf-desc" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      </div>

      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={i} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-700">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">Step {i + 1}{i === steps.length - 1 ? " · delivers the final result" : ""}</span>
              <div className="flex gap-1">
                <button type="button" className="btn-ghost !px-2" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp size={14} /></button>
                <button type="button" className="btn-ghost !px-2" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown size={14} /></button>
                <button type="button" className="btn-ghost !px-2 text-red-600" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, j) => j !== i))} aria-label="Remove step"><Trash2 size={14} /></button>
              </div>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <select className="input" value={s.agentId} onChange={(e) => update(i, { agentId: e.target.value })} required aria-label={`Step ${i + 1} agent`}>
                <option value="" disabled>Choose an agent</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <input className="input sm:col-span-2" value={s.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Step name, e.g. Review" aria-label={`Step ${i + 1} name`} />
            </div>
            <textarea className="input mt-2 min-h-16" value={s.instruction} onChange={(e) => update(i, { instruction: e.target.value })} required minLength={5}
              placeholder="What this agent should do with the task and the team's work so far" aria-label={`Step ${i + 1} instruction`} />
          </li>
        ))}
      </ol>
      <div className="flex items-center justify-between">
        <button type="button" className="btn-ghost" disabled={steps.length >= MAX_STEPS} onClick={() => setSteps([...steps, blankStep(agents[0]?.id)])}><Plus size={14} /> Add step</button>
        <button className="btn" disabled={saving}>{saving ? "Saving…" : "Save workflow"}</button>
      </div>
    </form>
  );
}

export default function WorkflowsPage() {
  const me = useSession();
  const router = useRouter();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [workflows, setWorkflows] = useState<Workflow[] | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [editing, setEditing] = useState<Workflow | "new" | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(
    () => Promise.all([api<Workflow[]>("/workflows"), api<WorkflowRun[]>("/workflow-runs"), api<Agent[]>("/agents")]).then(([w, r, a]) => {
      setWorkflows(w); setRuns(r); setAgents(a.filter((x) => x.status === "ACTIVE" || x.status === "DRAFT"));
    }),
    [],
  );
  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

  async function act(fn: () => Promise<string | void>) {
    setError(""); setNotice("");
    try { const msg = await fn(); if (msg) setNotice(msg); await load(); } catch (e) { setError((e as Error).message); }
  }

  const save = (body: { name: string; description?: string; steps: WorkflowStep[] }) =>
    act(async () => {
      if (editing === "new") await api("/workflows", { method: "POST", json: body });
      else if (editing) await api(`/workflows/${editing.id}`, { method: "PATCH", json: body });
      setEditing(null);
      return "Workflow saved.";
    });

  async function run(e: FormEvent<HTMLFormElement>, w: Workflow) {
    e.preventDefault();
    const input = String(new FormData(e.currentTarget).get("input") ?? "");
    setError("");
    try {
      const r = await api<WorkflowRun>(`/workflows/${w.id}/run`, { method: "POST", json: { input } });
      router.push(`/workflows/runs/${r.id}`);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Workflows" subtitle="Several agents work on one task in order: each one builds on the team's work so far, and the last step delivers the result.">
        {canEdit && !editing && (
          <div className="flex gap-2">
            <button className="btn-ghost" onClick={() => act(async () => {
              const r = await api<{ created: string[]; missing: string[] }>("/workflows/starters", { method: "POST" });
              return r.created.length ? `Added: ${r.created.join(", ")}.${r.missing.length ? ` Skipped (agents missing): ${r.missing.join("; ")}.` : ""}`
                : r.missing.length ? `No starters added. Missing agents for: ${r.missing.join("; ")}. Add the specialist team on the Agents page.` : "The starter workflows are already here.";
            })}><Sparkles size={16} /> Add starter workflows</button>
            <button className="btn" disabled={!agents.length} onClick={() => setEditing("new")}><Plus size={16} /> New workflow</button>
          </div>
        )}
      </PageHeader>
      <ErrorBox error={error} />
      <Notice text={notice} />

      {editing && <WorkflowEditor agents={agents} initial={editing === "new" ? undefined : editing} onSave={save} onCancel={() => setEditing(null)} />}

      {workflows === null ? <Empty>Loading…</Empty> : workflows.length === 0 ? (
        <div className="card"><Empty>No workflows yet. Add the starter workflows or build your own.</Empty></div>
      ) : (
        <ul className="space-y-3">
          {workflows.map((w) => (
            <li key={w.id} className="card space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-medium">{w.name}</h2>
                  {w.description && <p className="text-sm text-zinc-500">{w.description}</p>}
                </div>
                <div className="flex items-center gap-1">
                  <span className="mr-2 text-xs text-zinc-500">{w._count?.runs ?? 0} runs</span>
                  {canEdit && <button className="btn-ghost" onClick={() => setRunning(running === w.id ? null : w.id)}><Play size={14} /> Run</button>}
                  {canEdit && <button className="btn-ghost" onClick={() => setEditing(w)}><Pencil size={14} /> Edit</button>}
                  {canEdit && <button className="btn-ghost text-red-600" aria-label={`Delete ${w.name}`}
                    onClick={() => { if (confirm(`Delete the "${w.name}" workflow? Past runs are kept.`)) act(() => api(`/workflows/${w.id}`, { method: "DELETE" }).then(() => {})); }}><Trash2 size={14} /></button>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-sm">
                {w.steps.map((s, i) => (
                  <span key={i} className="flex items-center gap-1.5">
                    {i > 0 && <ArrowRight size={14} className="text-zinc-400" />}
                    <span className="rounded-lg bg-indigo-50 px-2 py-1 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                      <b className="font-medium">{s.name}</b> · {s.agentName}
                    </span>
                  </span>
                ))}
              </div>
              {running === w.id && (
                <form onSubmit={(e) => run(e, w)} className="flex flex-col gap-2 border-t border-zinc-100 pt-3 sm:flex-row dark:border-zinc-800">
                  <textarea className="input min-h-16 flex-1" name="input" required minLength={5} placeholder="Describe the task for this team" aria-label="Task for the workflow" />
                  <button className="btn self-end"><Play size={16} /> Start</button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="card">
        <h2 className="mb-2 font-medium">Recent runs</h2>
        {runs.length === 0 ? <Empty>No runs yet.</Empty> : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {runs.map((r) => (
              <li key={r.id}>
                <Link href={`/workflows/runs/${r.id}`} className="flex flex-wrap items-center gap-2 py-2 text-sm hover:opacity-80">
                  <span className={`badge ${STEP_STYLE[r.status]}`}>{r.status.toLowerCase()}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name}: <span className="text-zinc-500">{r.input}</span></span>
                  <span className="flex gap-1" aria-label="Step progress">
                    {r.steps.map((s) => <span key={s.index} title={`${s.name} (${s.agentName}): ${s.status.toLowerCase()}`} className={`size-2.5 rounded-full ${s.status === "DONE" ? "bg-emerald-500" : s.status === "RUNNING" ? "animate-pulse bg-amber-500" : s.status === "FAILED" ? "bg-red-500" : "bg-zinc-300 dark:bg-zinc-600"}`} />)}
                  </span>
                  <span className="w-16 text-right text-xs text-zinc-500">{timeAgo(r.createdAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
